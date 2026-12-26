import { stun, turnEndpoint } from '../config'
import type { RoomConnection } from '../firebase/room'
import { newRoom } from '../room'
import type { CallSettings } from '../settings'
import { withStun, type RelayCredentials } from './ice'
import type { MediaTracks, PeerView } from './peer'
import { codecPreferenceFor, initialScreenRate, preferVideoCodecs, tuneSender, videoBitrates } from './quality'
import { configureScreenAudio, preferScreenAudio } from './screenAudio'
import { rolesForChannel, type Publication, type PublicationRole, type SfuChannel, type SfuRequest } from './sfuProtocol'
import { readStats, type ConnectionStats, type Counter } from './stats'

type Incoming = Publication & { mid: string }
type Link = { id: string; pc: RTCPeerConnection; counters: Map<string, Counter> }
type Sender = Link & { senders: Map<PublicationRole, RTCRtpTransceiver> }
type Receiver = Link & { tracks: Incoming[] }
type PublishChannel = keyof typeof rolesForChannel

export class SfuMedia {
  private client = newRoom()
  private controller = new AbortController()
  private timer?: ReturnType<typeof setTimeout>
  private closed = false
  private busy = false
  private wakeAgain = false
  private retries = 0
  private reset = false
  private tracks: MediaTracks = {}
  private roster: string[] = []
  private senders: Partial<Record<PublishChannel, Sender>> = {}
  private receiver?: Receiver
  private presenting = false
  private iceSignature?: string
  private checkIceAt = 0
  private endpoint: string

  constructor(
    private room: RoomConnection, private relay: RelayCredentials, private settings: CallSettings,
    private change: (views: Record<string, PeerView>, retrying: boolean) => void,
  ) {
    if (!turnEndpoint) throw new Error('This room requires a configured Cloudflare Worker.')
    this.endpoint = new URL('/sfu', turnEndpoint).href
  }

  setRoster(roster: string[]) {
    if (this.roster.join() === roster.join()) return
    this.roster = roster
    this.wake()
  }

  setTracks(tracks: MediaTracks) {
    const changed = Object.keys(tracks).some(role => tracks[role as PublicationRole] !== this.tracks[role as PublicationRole])
    this.tracks = tracks
    if (changed) this.wake()
  }

  setSettings(settings: CallSettings, presenting: boolean) {
    const previous = this.settings
    if (previous === settings && this.presenting === presenting) return
    this.settings = settings
    this.presenting = presenting
    if (previous.videoCodec !== settings.videoCodec || previous.screenPriority !== settings.screenPriority) this.reset = true
    this.wake()
  }

  retry() {
    this.reset = true
    this.retries = 0
    this.wake()
  }

  start() { this.wake() }

  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.timer)
    this.controller.abort()
    for (const sender of Object.values(this.senders)) sender.pc.close()
    this.receiver?.pc.close()
    void this.request({ action: 'leave' }, true).catch(() => {})
  }

  private wake() {
    if (this.closed) return
    if (this.busy) {
      this.wakeAgain = true
      return
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.tick() }, 0)
  }

  private async tick() {
    if (this.closed || this.busy) return
    this.busy = true
    try {
      const { publications } = await this.request<{ publications: Publication[] }>({ action: 'list' })
      const wanted = publications.filter(({ uid }) => this.roster.includes(uid))
      const reset = this.reset
      this.reset = false
      if (reset) await this.dropAll()
      const ice = await this.iceServers()
      if (this.closed) return
      const results = await Promise.allSettled([
        this.syncSender('inputs', ice),
        this.syncSender('screen', ice),
        this.syncReceiver(wanted, ice),
      ])
      if (results.some(result => result.status === 'rejected')) throw new Error('Media negotiation failed.')
      this.retries = 0
      await this.publishViews()
    } catch {
      if (!this.closed) {
        this.retries++
        await this.publishViews(true).catch(() => {})
      }
    } finally {
      this.busy = false
      if (!this.closed) {
        const delay = this.wakeAgain && !this.retries ? 0 : Math.min(15_000, 3000 * Math.max(1, this.retries))
        this.wakeAgain = false
        this.timer = setTimeout(() => { void this.tick() }, delay)
      }
    }
  }

  private async iceServers() {
    const ice = withStun(await this.relay.get().catch(() => []))
    const signature = JSON.stringify(ice)
    if (signature !== this.iceSignature) {
      const previous = this.iceSignature
      this.iceSignature = signature
      if (previous && ice.length > stun.length && Date.now() >= this.checkIceAt) {
        const links = { ...this.senders, receive: this.receiver }
        await Promise.all(Object.entries(links).map(async ([channel, link]) => {
          if (link && (await this.stats(link)).route === 'Relay') await this.drop(channel as SfuChannel)
        }))
        this.checkIceAt = Date.now() + 60_000
      }
    }
    return ice
  }

  private async syncSender(channel: PublishChannel, ice: RTCIceServer[]) {
    const roles = rolesForChannel[channel].filter(role => this.tracks[role]?.readyState === 'live')
    let link = this.senders[channel]
    if (link && (!healthy(link.pc) || roles.length !== link.senders.size || roles.some(role => !link?.senders.has(role)))) {
      await this.drop(channel)
      link = undefined
    }
    if (!roles.length || this.closed) return
    if (link) {
      try {
        for (const [role, transceiver] of link.senders) {
          const desired = this.tracks[role]
          if (desired && desired !== transceiver.sender.track) await transceiver.sender.replaceTrack(desired)
        }
        await this.tune(link)
        return
      } catch {
        await this.drop(channel)
      }
    }

    const next: Sender = { ...this.createLink(ice), senders: new Map() }
    this.senders[channel] = next
    try {
      const bitrates = videoBitrates(this.settings, 1, this.presenting)
      for (const role of roles) {
        const track = this.tracks[role]
        if (!track || track.readyState !== 'live') throw new Error('Capture changed.')
        const video = role === 'camera' || role === 'screen'
        const transceiver = next.pc.addTransceiver(track, {
          direction: 'sendonly',
          ...(video ? { sendEncodings: [{ maxBitrate: bitrates[role] }] } : {}),
        })
        if (video) preferVideoCodecs(transceiver, codecPreferenceFor(this.settings.videoCodec, role, this.settings.screenPriority))
        next.senders.set(role, transceiver)
      }
      await next.pc.setLocalDescription(await next.pc.createOffer())
      const sdp = await gather(next.pc, this.controller.signal)
      const tracks = [...next.senders].map(([role, media]) => {
        if (media.mid === null) throw new Error('Missing media mid.')
        return { mid: media.mid, role }
      })
      const { description } = await this.request<{ description: RTCSessionDescriptionInit }>({
        action: 'publish', channel, connection: next.id, sdp, tracks,
      })
      await next.pc.setRemoteDescription(description)
      await this.tune(next)
      await connected(next.pc, this.controller.signal)
      await this.request({ action: 'ready', channel, connection: next.id })
    } catch (error) {
      await this.drop(channel)
      throw error
    }
  }

  private async syncReceiver(wanted: Publication[], ice: RTCIceServer[]) {
    const previous = this.receiver
    const same = previous?.tracks.length === wanted.length &&
      wanted.every(({ id }) => previous.tracks.some(track => track.id === id))
    if (previous && same && healthy(previous.pc)) return
    if (previous) await this.drop('receive')
    if (!wanted.length || this.closed) return

    const next: Receiver = { ...this.createLink(ice), tracks: [] }
    this.receiver = next
    try {
      const { tracks, description } = await this.request<{ tracks: Incoming[]; description: RTCSessionDescriptionInit }>({
        action: 'subscribe', connection: next.id, ids: wanted.map(({ id }) => id),
      })
      next.tracks = tracks
      await next.pc.setRemoteDescription(description)
      const answer = await next.pc.createAnswer()
      const roles = Object.fromEntries(tracks.map(({ mid, role }) => [mid, role]))
      const enhanced = answer.sdp && preferScreenAudio(answer.sdp, roles)
      try {
        await next.pc.setLocalDescription({ type: 'answer', sdp: enhanced })
      } catch (error) {
        if (!enhanced || enhanced === answer.sdp) throw error
        await next.pc.setLocalDescription(answer)
      }
      const sdp = await gather(next.pc, this.controller.signal)
      await this.request({ action: 'answer', connection: next.id, sdp })
      await connected(next.pc, this.controller.signal)
    } catch (error) {
      await this.drop('receive')
      throw error
    }
  }

  private createLink(iceServers: RTCIceServer[]): Link {
    return {
      id: newRoom(),
      pc: new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' }),
      counters: new Map(),
    }
  }

  private async tune({ senders }: Sender) {
    const bitrates = videoBitrates(this.settings, 1, this.presenting)
    const rate = initialScreenRate(this.settings)
    await Promise.all([...senders].map(([role, { sender }]) => role === 'screenAudio'
      ? configureScreenAudio(sender)
      : tuneSender(sender, role, this.presenting, this.settings, rate.fps,
        role === 'camera' || role === 'screen' ? bitrates[role] : undefined)))
  }

  private stats(link?: Link): Promise<ConnectionStats> {
    return link ? link.pc.getStats().then(report => readStats(report, link.counters)) : Promise.resolve({ video: [] })
  }

  private async publishViews(reconnecting = false) {
    const receiver = this.receiver
    const [received, ...sent] = await Promise.all([this.stats(receiver), ...Object.values(this.senders).map(async sender => {
      const stats = await this.stats(sender)
      return { ...stats, video: stats.video.map(video => ({
        ...video, role: [...sender.senders].find(([, track]) => track.mid === video.mid)?.[0],
      })) }
    })])
    if (this.closed) return
    const tracks = receiver?.pc.getTransceivers() ?? []
    const views = Object.fromEntries(this.roster.map((uid, index): [string, PeerView] => {
      const subscribed = receiver?.tracks.filter(track => track.uid === uid) ?? []
      const video = received.video.flatMap(stat => {
        const track = subscribed.find(item => item.mid === stat.mid)
        return track ? [{ ...stat, role: track.role }] : []
      })
      const route = received.route ?? sent.find(stats => stats.route)?.route
      return [uid, {
        transport: 'sfu',
        status: reconnecting && (!receiver || !healthy(receiver.pc)) ? 'Reconnecting' :
          receiver && !healthy(receiver.pc) ? 'Connecting' : 'Connected',
        tracks: Object.fromEntries(subscribed.flatMap(({ mid, role }) => {
          const track = tracks.find(item => item.mid === mid)?.receiver.track
          return track?.readyState === 'live' ? [[role, track]] : []
        })),
        stats: {
          ...received, route,
          relayTransport: received.relayTransport ?? sent.find(stats => stats.relayTransport)?.relayTransport,
          availableMbps: sent.find(stats => stats.availableMbps !== undefined)?.availableMbps,
          video: [...video, ...(index === 0 ? sent.flatMap(stats => stats.video) : [])],
        },
      }]
    }))
    this.change(views, this.retries >= 2)
  }

  private dropAll() { return Promise.all((['inputs', 'screen', 'receive'] as const).map(channel => this.drop(channel))) }

  private async drop(channel: SfuChannel) {
    const link = channel === 'receive' ? this.receiver : this.senders[channel]
    if (!link) return
    if (channel === 'receive') this.receiver = undefined
    else delete this.senders[channel]
    link.pc.close()
    await this.request({ action: 'close', channel, connection: link.id }).catch(() => {})
  }

  private async request<T = unknown>(payload: SfuRequest, leaving = false): Promise<T> {
    const response = await fetch(this.endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await this.room.getToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, room: this.room.roomId, seat: this.room.seat, client: this.client }),
      keepalive: leaving,
      signal: leaving ? AbortSignal.timeout(5000) : AbortSignal.any([this.controller.signal, AbortSignal.timeout(25_000)]),
    })
    if (!response.ok) throw new Error(`Cloudflare media request failed (${response.status}).`)
    return await response.json() as T
  }
}

function healthy(pc: RTCPeerConnection) {
  return pc.connectionState === 'connected' && pc.iceConnectionState !== 'failed' && pc.iceConnectionState !== 'disconnected'
}

async function gather(pc: RTCPeerConnection, signal: AbortSignal) {
  await waitForState(pc, 'icegatheringstatechange', () => pc.iceGatheringState === 'complete', signal, 6500)
  const sdp = pc.localDescription?.sdp
  if (!sdp) throw new Error('Missing media description.')
  return sdp
}

async function connected(pc: RTCPeerConnection, signal: AbortSignal) {
  await waitForState(pc, 'connectionstatechange', () => healthy(pc) || ['failed', 'closed'].includes(pc.connectionState), signal, 12_000)
  if (!healthy(pc)) throw new Error('Cloudflare media could not connect.')
}

function waitForState(
  pc: RTCPeerConnection, event: 'icegatheringstatechange' | 'connectionstatechange',
  ready: () => boolean, signal: AbortSignal, timeout: number,
) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      pc.removeEventListener(event, check)
      signal.removeEventListener('abort', abort)
      clearTimeout(timer)
    }
    const check = () => { if (ready()) { finish(); resolve() } }
    const abort = () => { finish(); reject(signal.reason) }
    const timer = setTimeout(() => { finish(); resolve() }, timeout)
    pc.addEventListener(event, check)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) abort()
    else check()
  })
}
