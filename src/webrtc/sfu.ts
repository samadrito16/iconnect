import { stun, turnEndpoint } from '../config'
import type { RoomConnection } from '../firebase/room'
import { newRoom, validRoom } from '../room'
import type { CallSettings } from '../settings'
import { withStun, type RelayCredentials } from './ice'
import type { MediaTracks, PeerView } from './peer'
import { cameraEncodings, codecPreferenceFor, initialScreenRate, preferVideoCodecs, tuneSfuCamera, tuneSender, videoBitrates } from './quality'
import { configureScreenAudio, preferScreenAudio } from './screenAudio'
import { cameraDemandRank, cameraRids, publicationRoles, publicationsChanged, rolesForChannel, type CameraLayout, type CameraRid, type Publication, type PublicationRole, type SfuChannel, type SfuRequest, type Subscription } from './sfuProtocol'
import { encodeTargetedChunk, type DeliveryFrameType } from './deliveryProtocol'
import { readStats, type ConnectionStats, type Counter } from './stats'

type Incoming = Subscription & { mid: string }
type Link = { id: string; pc: RTCPeerConnection; counters: Map<string, Counter>; disconnectedAt?: number; dispose: () => void }
type Sender = Link & { senders: Map<PublicationRole, RTCRtpTransceiver> }
type Receiver = Link & { tracks: Incoming[] }
type PublishChannel = keyof typeof rolesForChannel

const disconnectGraceMs = 5_000

function jitter(delay: number) {
  return Math.round(delay * (0.8 + Math.random() * 0.4))
}

function parsePublications(value: unknown): Publication[] | undefined {
  if (!Array.isArray(value) || value.length > 26) return
  if (value.every(p => p && validRoom(p.id) && typeof p.uid === 'string' && publicationRoles.includes(p.role) &&
      (p.rids === undefined || (Array.isArray(p.rids) && p.rids.length <= cameraRids.length &&
        p.rids.every((rid: CameraRid) => cameraRids.includes(rid)))))) return value
}

class StalePublications extends Error {}
class SfuRequestFailed extends Error {
  constructor(readonly status: number) { super(`Cloudflare media request failed (${status}).`) }
}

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
  private cameraLayout?: CameraLayout
  private pinnedUids: string[] = []
  private singleCameraEncoding = false
  private senders: Partial<Record<PublishChannel, Sender>> = {}
  private receiver?: Receiver
  private presenting = false
  private iceSignature?: string
  private checkIceAt = 0
  private endpoint: string
  private publications?: Publication[]
  private snapshotVersion = 0
  private nextListAt = 0
  private socket?: WebSocket
  private deliveryReady = false
  private connectingSocket = false
  private socketRetries = 0
  private socketTimer?: ReturnType<typeof setTimeout>
  private authTimer?: ReturnType<typeof setInterval>
  private statsTimer?: ReturnType<typeof setInterval>
  private demandedRid: CameraRid = 'a'
  private demandedPinned = false
  private pendingDowngrade?: { rid: CameraRid; pinned: boolean }
  private downgradeTimer?: ReturnType<typeof setTimeout>


  constructor(
    private room: RoomConnection, private relay: RelayCredentials, private settings: CallSettings,
    private change: (views: Record<string, PeerView>, retrying: boolean, localStats: ConnectionStats) => void,
    private onChat?: (fromUid: string, raw: string, receipt: boolean) => void,
    private onMedia?: (fromUid: string, data: string | ArrayBuffer, receipt: boolean) => void,
    private onReceipt?: (fromUid: string, id: string) => void,
    private onDeliveryReady?: () => void,
  ) {
    if (!turnEndpoint) throw new Error('This room requires a configured Cloudflare Worker.')
    this.endpoint = new URL('/sfu', turnEndpoint).href
  }

  setRoster(roster: string[]) {
    if (this.roster.join() === roster.join()) return
    this.roster = roster
    this.wake()
  }

  setCameraLayout(layout: CameraLayout, pinnedUids: readonly string[] = []) {
    const previous = this.cameraLayout
    const sameLayout = Boolean(previous) && Object.keys(previous!).length === Object.keys(layout).length &&
        Object.entries(layout).every(([uid, tier]) => previous![uid] === tier)
    const samePinned = pinnedUids.length === this.pinnedUids.length &&
      pinnedUids.every((uid, index) => this.pinnedUids[index] === uid)
    if (sameLayout && samePinned) return
    this.cameraLayout = layout
    this.pinnedUids = [...pinnedUids]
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
    if (previous.videoCodec !== settings.videoCodec) this.singleCameraEncoding = false
    if (previous.videoCodec !== settings.videoCodec || previous.screenPriority !== settings.screenPriority) this.reset = true
    this.wake()
  }

  retry() {
    this.reset = true
    this.retries = 0
    this.wake()
  }

  private onOnline = () => {
    this.nextListAt = 0
    this.scheduleSocketRetry()
    this.wake(jitter(1_000))
  }

  start() {
    window.addEventListener('online', this.onOnline)
    this.openSocket()
    this.statsTimer = setInterval(() => {
      if (!this.closed && !this.busy) void this.publishViews().catch(() => {})
    }, 2_000)
    this.wake()
  }

  close() {
    if (this.closed) return
    this.closed = true
    window.removeEventListener('online', this.onOnline)
    clearTimeout(this.timer)
    clearTimeout(this.socketTimer)
    clearTimeout(this.downgradeTimer)
    this.downgradeTimer = undefined
    this.pendingDowngrade = undefined
    this.demandedRid = 'a'
    this.demandedPinned = false
    if (this.authTimer) clearInterval(this.authTimer)
    if (this.statsTimer) clearInterval(this.statsTimer)
    this.socket?.close()
    this.socket = undefined
    this.controller.abort()
    for (const sender of Object.values(this.senders)) sender.dispose()
    this.receiver?.dispose()
    void this.request({ action: 'leave' }, true).catch(() => {})
  }

  sendDelivery(type: DeliveryFrameType, payload: string, recipients: readonly string[]) {
    const socket = this.socket
    if (this.closed || !this.deliveryReady || socket?.readyState !== WebSocket.OPEN || !recipients.length) return false
    try {
      socket.send(JSON.stringify({ type, payload, to: recipients }))
      return true
    } catch { return false }
  }

  async sendMedia(data: string | ArrayBuffer, recipients: readonly string[], signal: AbortSignal) {
    const socket = this.socket
    if (!socket || !this.deliveryReady || this.closed || signal.aborted || socket.readyState !== WebSocket.OPEN) return false
    const deadline = Date.now() + 3_000
    while (socket.bufferedAmount > 32 * 1024) {
      await new Promise(resolve => setTimeout(resolve, 20))
      if (signal.aborted || this.closed || this.socket !== socket ||
          socket.readyState !== WebSocket.OPEN || Date.now() >= deadline) return false
    }
    try {
      if (typeof data === 'string') return this.sendDelivery('media-control', data, recipients)
      socket.send(encodeTargetedChunk(data, recipients))
      return true
    } catch { return false }
  }

  private wake(delay = 0) {
    if (this.closed) return
    if (this.busy) {
      this.wakeAgain = true
      return
    }
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { void this.tick() }, delay)
  }

  private async tick() {
    if (this.closed || this.busy) return
    this.busy = true
    try {
      if (!this.publications || Date.now() >= this.nextListAt) {
        const version = this.snapshotVersion
        const { publications } = await this.request<{ publications: Publication[] }>({ action: 'list' })
        if (version === this.snapshotVersion) this.publications = publications
        this.nextListAt = Date.now() + jitter(this.socket?.readyState === WebSocket.OPEN ? 40_000 : 8_000)
      }
      const wanted = selectSubscriptions(this.publications!, this.roster, this.cameraLayout, this.pinnedUids)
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
        const pendingDisconnects = [...Object.values(this.senders), this.receiver]
          .flatMap(link => link?.disconnectedAt === undefined ? [] : [link.disconnectedAt + disconnectGraceMs])
        const checkAt = Math.min(this.nextListAt, ...pendingDisconnects)
        const delay = this.retries
          ? jitter(Math.min(30_000, 2_000 * 2 ** Math.min(this.retries, 4)))
          : this.wakeAgain ? 0 : Math.max(0, checkAt - Date.now())
        this.wakeAgain = false
        this.timer = setTimeout(() => { void this.tick() }, delay)
      }
    }
  }

  private scheduleSocketRetry() {
    if (this.closed || this.socketTimer !== undefined) return
    const delay = jitter(Math.min(30_000, 2_000 * 2 ** Math.min(this.socketRetries++, 4)))
    this.socketTimer = setTimeout(() => {
      this.socketTimer = undefined
      this.openSocket()
    }, delay)
  }

  private openSocket() {
    if (this.closed || this.connectingSocket || this.socketTimer !== undefined ||
        this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return
    this.connectingSocket = true
    let pendingToken: Promise<string>
    try {
      pendingToken = this.room.getToken()
    } catch {
      this.connectingSocket = false
      this.scheduleSocketRetry()
      return
    }
    void pendingToken.then(token => {
      if (this.closed || !this.room.seat) return
      const url = new URL(this.endpoint)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      url.searchParams.set('room', this.room.roomId)
      url.searchParams.set('seat', this.room.seat)
      url.searchParams.set('client', this.client)
      const socket = new WebSocket(url, [token])
      socket.binaryType = 'arraybuffer'
      this.socket = socket
      this.deliveryReady = false
      socket.onopen = () => {
        if (this.closed || this.socket !== socket) return
        this.socketRetries = 0
      }
      socket.onmessage = event => {
        if (this.closed || this.socket !== socket) return
        if (event.data instanceof ArrayBuffer) {
          const bytes = new Uint8Array(event.data)
          if (bytes.byteLength < 2) return
          const uidLen = bytes[0]
          if (uidLen === 0 || 1 + uidLen >= bytes.byteLength) return
          const fromUid = new TextDecoder().decode(bytes.subarray(1, 1 + uidLen))
          this.onMedia?.(fromUid, bytes.slice(1 + uidLen).buffer, false)
          return
        }
        if (typeof event.data !== 'string') return
        try {
          const frame = JSON.parse(event.data) as {
            type?: unknown; from?: unknown; payload?: unknown; publications?: unknown
            receipt?: unknown; delivery?: unknown; cameraDemand?: unknown; cameraPinned?: unknown
            rid?: unknown; pinned?: unknown
          }
          if (frame.type === 'publications') {
            const publications = parsePublications(frame.publications)
            if (!publications) return
            const wasReady = this.deliveryReady
            this.deliveryReady = frame.delivery === true
            if (this.deliveryReady && !wasReady) this.onDeliveryReady?.()
            const initial = !this.publications
            this.snapshotVersion++
            this.publications = publications
            if (cameraRids.includes(frame.cameraDemand as CameraRid)) {
              this.applyCameraDemand(frame.cameraDemand as CameraRid, frame.cameraPinned === true)
            }
            if (initial) this.nextListAt = Date.now() + jitter(35_000)
            if (!this.retries) this.wake()
          } else if (frame.type === 'camera-demand' && cameraRids.includes(frame.rid as CameraRid)) {
            this.applyCameraDemand(frame.rid as CameraRid, frame.pinned === true)
          } else if (frame.type === 'chat' && typeof frame.from === 'string' && typeof frame.payload === 'string') {
            this.onChat?.(frame.from, frame.payload, frame.receipt === true)
          } else if (frame.type === 'receipt' && typeof frame.from === 'string' && typeof frame.payload === 'string') {
            this.onReceipt?.(frame.from, frame.payload)
          } else if (frame.type === 'media-control' && typeof frame.from === 'string' && typeof frame.payload === 'string') {
            this.onMedia?.(frame.from, frame.payload, frame.receipt === true)
          }
        } catch {
          // Ignore malformed non-control frames.
        }
      }
      socket.onclose = () => {
        if (this.closed || this.socket !== socket) return
        this.socket = undefined
        this.deliveryReady = false
        this.nextListAt = 0
        this.scheduleSocketRetry()
        this.wake(jitter(2_000))
      }
      socket.onerror = () => socket.close()
      if (!this.authTimer) {
        this.authTimer = setInterval(() => {
          if (this.closed) return
          const socket = this.socket
          this.socket = undefined
          socket?.close()
          this.openSocket()
        }, 45 * 60 * 1000)
      }
    }).catch(() => this.scheduleSocketRetry()).finally(() => { this.connectingSocket = false })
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
    if (link && recovering(link) && roles.length) return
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

    try {
      await this.publish(channel, roles, ice, roles.includes('camera') && !this.singleCameraEncoding)
    } catch (error) {
      if (!(error instanceof SimulcastUnavailable) || this.closed) throw error
      await this.publish(channel, roles, ice, false)
      this.singleCameraEncoding = true
    }
  }

  private async publish(channel: PublishChannel, roles: readonly PublicationRole[], ice: RTCIceServer[], simulcast: boolean) {
    const next: Sender = Object.assign(this.createLink(ice), { senders: new Map<PublicationRole, RTCRtpTransceiver>() })
    this.senders[channel] = next
    let negotiated = false
    let awaitingProvider = false
    try {
      const bitrates = videoBitrates(this.settings, 1, this.presenting)
      for (const role of roles) {
        const track = this.tracks[role]
        if (!track || track.readyState !== 'live') throw new Error('Capture changed.')
        const video = role === 'camera' || role === 'screen'
        const encodings = role === 'camera' ? cameraEncodings(this.settings, this.presenting, track, simulcast, this.demandedRid, this.demandedPinned)
          : role === 'screen' ? [{ maxBitrate: bitrates.screen }] : undefined
        const transceiver = next.pc.addTransceiver(track, {
          direction: 'sendonly',
          ...(encodings && { sendEncodings: encodings }),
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
      awaitingProvider = true
      const { description, cameraLayers } = await this.request<{ description: RTCSessionDescriptionInit; cameraLayers?: CameraRid[] }>({
        action: 'publish', channel, connection: next.id, sdp, tracks,
      })
      awaitingProvider = false
      await next.pc.setRemoteDescription(description)
      const camera = next.senders.get('camera')?.sender
      if (simulcast && ((cameraLayers?.length ?? 0) < 2 || (camera?.getParameters().encodings?.length ?? 0) < 2)) {
        throw new SimulcastUnavailable()
      }
      if (simulcast && camera) await tuneSfuCamera(camera, this.settings, this.presenting, this.demandedRid, this.demandedPinned)
      negotiated = true
      await this.tune(next)
      await connected(next.pc, this.controller.signal)
      await this.request({ action: 'ready', channel, connection: next.id })
    } catch (error) {
      await this.drop(channel)
      if (simulcast && !negotiated && !this.closed &&
          (!awaitingProvider || (error instanceof SfuRequestFailed && error.status === 502))) {
        throw new SimulcastUnavailable()
      }
      throw error
    }
  }

  private async syncReceiver(wanted: Subscription[], ice: RTCIceServer[]) {
    const previous = this.receiver
    if (previous && recovering(previous) && wanted.length) return
    const same = previous?.tracks.length === wanted.length &&
      wanted.every(({ id, preferredRid, pinned }) =>
        previous.tracks.some(track => track.id === id && track.preferredRid === preferredRid && Boolean(track.pinned) === Boolean(pinned)))
    if (previous && same && healthy(previous.pc)) return
    if (!wanted.length || this.closed) {
      if (previous) await this.drop('receive')
      return
    }
    if (previous && !healthy(previous.pc)) await this.drop('receive')

    const reusing = Boolean(this.receiver && healthy(this.receiver.pc))
    const next: Receiver = this.receiver && reusing ? this.receiver : Object.assign(this.createLink(ice), { tracks: [] as Incoming[] })
    this.receiver = next
    try {
      const layers = Object.fromEntries(wanted.flatMap(({ id, preferredRid }) => preferredRid ? [[id, preferredRid]] : []))
      const pinned = wanted.flatMap(({ id, pinned }) => pinned ? [id] : [])
      const { tracks, description } = await this.request<{ tracks: Incoming[]; description?: RTCSessionDescriptionInit }>({
        action: 'subscribe', connection: next.id, ids: wanted.map(({ id }) => id),
        ...(Object.keys(layers).length && { layers }),
        ...(pinned.length && { pinned }),
      })
      next.tracks = tracks
      if (!description) return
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
      if (error instanceof StalePublications) {
        this.nextListAt = 0
        if (!reusing) {
          this.receiver = undefined
          next.dispose()
        }
      } else {
        await this.drop('receive')
      }
      throw error
    }
  }

  private createLink(iceServers: RTCIceServer[]): Link {
    const pc = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' })
    const stateChanged = () => {
      if (pc.connectionState === 'disconnected' || pc.iceConnectionState === 'disconnected') {
        link.disconnectedAt ??= Date.now()
        this.wake()
      } else if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed' || link.disconnectedAt !== undefined) {
        link.disconnectedAt = undefined
        this.wake(jitter(500))
      }
    }
    const link: Link = {
      id: newRoom(), pc, counters: new Map(),
      dispose: () => {
        pc.removeEventListener('connectionstatechange', stateChanged)
        pc.removeEventListener('iceconnectionstatechange', stateChanged)
        pc.close()
      },
    }
    pc.addEventListener('connectionstatechange', stateChanged)
    pc.addEventListener('iceconnectionstatechange', stateChanged)
    return link
  }

  private async tune({ senders }: Sender) {
    const bitrates = videoBitrates(this.settings, 1, this.presenting)
    const rate = initialScreenRate(this.settings)
    await Promise.all([...senders].map(([role, { sender }]) => {
      if (role === 'screenAudio') return configureScreenAudio(sender)
      if (role === 'camera') {
        return tuneSfuCamera(sender, this.settings, this.presenting, this.demandedRid, this.demandedPinned).catch(() => {})
      }
      return tuneSender(sender, role, this.presenting, this.settings, rate.fps,
        role === 'screen' ? bitrates[role] : undefined)
    }))
  }

  private stats(link?: Link): Promise<ConnectionStats> {
    return link ? link.pc.getStats().then(report => readStats(report, link.counters)) : Promise.resolve({ video: [] })
  }

  private async publishViews(reconnecting = false) {
    const receiver = this.receiver
    const [received, ...sent] = await Promise.all([this.stats(receiver), ...Object.values(this.senders).map(async sender => {
      const stats = await this.stats(sender)
      return { ...stats, video: stats.video.map(video => {
        const match = [...sender.senders].find(([, track]) => track.mid === video.mid)
        const role = match?.[0]
        const encoding = role === 'screen' ? match?.[1].sender.getParameters().encodings?.[0] : undefined
        return {
          ...video,
          role,
          ...(encoding ? { sendSettings: {
            maxFps: encoding.maxFramerate,
            maxMbps: encoding.maxBitrate === undefined ? undefined : encoding.maxBitrate / 1_000_000,
            scale: encoding.scaleResolutionDownBy,
          } } : {}),
        }
      }) }
    })])
    if (this.closed) return
    const tracks = receiver?.pc.getTransceivers() ?? []
    const views = Object.fromEntries(this.roster.map((uid): [string, PeerView] => {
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
          video,
        },
      }]
    }))
    const localStats: ConnectionStats = {
      route: sent.find(stats => stats.route)?.route,
      relayTransport: sent.find(stats => stats.relayTransport)?.relayTransport,
      rtt: sent.find(stats => stats.rtt !== undefined)?.rtt,
      availableMbps: sent.find(stats => stats.availableMbps !== undefined)?.availableMbps,
      video: sent.flatMap(stats => stats.video),
    }
    this.change(views, this.retries >= 2, localStats)
  }

  private applyCameraDemand(rid: CameraRid, pinned = false) {
    const effectivePinned = pinned && rid === 'a'
    const nextRank = cameraDemandRank(rid, effectivePinned)
    const currentRank = cameraDemandRank(this.demandedRid, this.demandedPinned)
    if (nextRank <= currentRank) {
      clearTimeout(this.downgradeTimer)
      this.downgradeTimer = undefined
      this.pendingDowngrade = undefined
      if (rid === this.demandedRid && effectivePinned === this.demandedPinned) return
      this.demandedRid = rid
      this.demandedPinned = effectivePinned
      const camera = this.senders.inputs?.senders.get('camera')?.sender
      if (camera) void tuneSfuCamera(camera, this.settings, this.presenting, this.demandedRid, this.demandedPinned).catch(() => {})
      return
    }
    if (this.pendingDowngrade?.rid === rid && this.pendingDowngrade.pinned === effectivePinned &&
        this.downgradeTimer !== undefined) return
    clearTimeout(this.downgradeTimer)
    this.pendingDowngrade = { rid, pinned: effectivePinned }
    this.downgradeTimer = setTimeout(() => {
      this.downgradeTimer = undefined
      this.pendingDowngrade = undefined
      if (this.closed || (this.demandedRid === rid && this.demandedPinned === effectivePinned)) return
      this.demandedRid = rid
      this.demandedPinned = effectivePinned
      const camera = this.senders.inputs?.senders.get('camera')?.sender
      if (camera) void tuneSfuCamera(camera, this.settings, this.presenting, this.demandedRid, this.demandedPinned).catch(() => {})
    }, 3_000)
  }

  private dropAll() { return Promise.all((['inputs', 'screen', 'receive'] as const).map(channel => this.drop(channel))) }

  private async drop(channel: SfuChannel) {
    const link = channel === 'receive' ? this.receiver : this.senders[channel]
    if (!link) return
    if (channel === 'receive') this.receiver = undefined
    else delete this.senders[channel]
    link.dispose()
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
    if (!response.ok) {
      if (response.status === 409 && payload.action === 'subscribe') {
        const body = await response.json().catch(() => undefined) as { error?: string } | undefined
        if (body?.error === publicationsChanged) throw new StalePublications(publicationsChanged)
      }
      throw new SfuRequestFailed(response.status)
    }
    return await response.json() as T
  }
}

class SimulcastUnavailable extends Error {}

export function selectSubscriptions(
  publications: readonly Publication[],
  roster: readonly string[],
  layout?: CameraLayout,
  pinnedUids?: readonly string[],
): Subscription[] {
  return publications.flatMap(publication => {
    if (!roster.includes(publication.uid)) return []
    if (publication.role !== 'camera') return [publication]
    const desired = layout ? (Object.hasOwn(layout, publication.uid) ? layout[publication.uid] : undefined) : 'a'
    if (!desired) return []
    const pinned = Boolean(pinnedUids?.includes(publication.uid) && desired === 'a')
    const { rids } = publication
    if (!rids?.length) return [{ ...publication, ...(pinned && { pinned: true }) }]
    const preferredRid = cameraRids.slice(cameraRids.indexOf(desired)).find(rid => rids.includes(rid)) ?? rids.at(-1)
    return [{ ...publication, preferredRid, ...(pinned && { pinned: true }) }]
  })
}

function recovering(link: Link) {
  return link.disconnectedAt !== undefined && Date.now() - link.disconnectedAt < disconnectGraceMs &&
    link.pc.connectionState !== 'failed' && link.pc.iceConnectionState !== 'failed'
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
