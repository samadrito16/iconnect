import { stun } from '../config'
import { newRoom } from '../room'
import { pairSignals, type MediaRole, type Signal, type TrackRoles } from '../firebase/signals'
import type { RoomConnection } from '../firebase/room'
import type { RelayCredentials } from './ice'
import { DEFAULT_SETTINGS, type CallSettings } from '../settings'
import {
  CAMERA_CODECS, codecPreferenceFor, initialScreenFallback, nextScreenFallback,
  preferVideoCodecs, presentingCameraScale, tuneSender,
} from './quality'
import { readStats, type ConnectionStats, type Counter } from './stats'
import { configureScreenAudio, preferScreenAudio } from './screenAudio'

export type PeerStatus = 'Connecting' | 'Connected' | 'Reconnecting' | 'Unavailable'
export type MediaTracks = Partial<Record<MediaRole, MediaStreamTrack>>

export class Peer {
  private pc = new RTCPeerConnection({ iceServers: stun })
  private channel: ReturnType<typeof pairSignals>
  private unsubscribe: () => void
  private polite: boolean
  private closed = false
  private tasks = Promise.resolve()
  private localGeneration?: string
  private remoteGeneration?: string
  private offerGeneration?: string
  private iceGenerations = new Map<string, string>()
  private candidates = new Map<string, RTCIceCandidateInit[]>()
  private ignored = new Set<string>()
  private roles: TrackRoles = {}
  private senders = new Map<MediaRole, RTCRtpTransceiver>()
  private screenFallback = initialScreenFallback()
  private presenting = false
  private pendingCodecRenegotiation = false
  private counters = new Map<string, Counter>()
  private reconnect?: ReturnType<typeof setTimeout>
  private renew?: ReturnType<typeof setInterval>
  private samples: ReturnType<typeof setInterval>
  private attempted = false
  private usingRelay = false
  private relayConfiguration = ''
  private retrying = false
  private stats: ConnectionStats = { video: [] }
  private status: PeerStatus = 'Connecting'

  constructor(
    room: RoomConnection, local: string, remote: string, private relay: RelayCredentials,
    private changed: (view: PeerView) => void, private settings: CallSettings = DEFAULT_SETTINGS,
  ) {
    this.channel = pairSignals(room, local, remote)
    this.polite = local.localeCompare(remote, 'en') > 0
    this.unsubscribe = this.channel.watch(signal => this.queue(() => this.receive(signal)), () => this.setStatus('Unavailable'))
    this.pc.onnegotiationneeded = () => this.queue(async () => {
      if (this.pc.signalingState !== 'stable') return
      const generation = newRoom()
      this.offerGeneration = generation
      await this.describe(generation)
    })
    this.pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return
      this.queue(() => {
        const fragment = candidate.usernameFragment
        const generation = fragment ? this.iceGenerations.get(fragment) : this.localGeneration
        if (generation) this.send({ kind: 'candidate', generation, candidate: candidate.toJSON() })
      })
    }
    this.pc.ontrack = () => this.publish()
    this.pc.onconnectionstatechange = () => this.connectionChanged()
    this.samples = setInterval(() => this.queue(() => this.sample()), 2000)
    this.reconnect = setTimeout(() => this.retry(false), 12_000)
  }

  setTracks(tracks: MediaTracks) {
    this.queue(async () => {
      for (const role of ['camera', 'mic', 'screen', 'screenAudio'] as const) {
        const desired = tracks[role]
        const existing = this.senders.get(role)
        if (desired === existing?.sender.track || (!desired && !existing)) continue
        if (role === 'camera' && desired && 'contentHint' in desired) desired.contentHint = 'motion'
        if (existing) {
          if (desired) {
            try {
              await existing.sender.replaceTrack(desired)
              if (role === 'camera') {
                await tuneSender(existing.sender, 'camera', this.presenting, this.settings)
              } else if (role === 'mic') {
                await tuneSender(existing.sender, 'mic', false, this.settings)
              }
              continue
            } catch {
              // Renegotiate if the new track falls outside the negotiated format.
            }
          }
          this.pc.removeTrack(existing.sender)
          // Keep the receive side alive when a remote track uses this section.
          this.senders.delete(role)
          if (role === 'screen') this.screenFallback = initialScreenFallback()
        }
        if (desired) {
          const transceiver = this.pc.addTransceiver(desired, { direction: 'sendrecv' })
          if (role === 'camera' || role === 'screen') {
            preferVideoCodecs(transceiver, codecPreferenceFor(role, this.settings.videoCodec))
          }
          this.senders.set(role, transceiver)
        }
      }
    })
  }

  // An empty-media participant still needs an offer to receive remote tracks.
  start() {
    if (!this.polite) this.pc.createDataChannel('connection')
  }

  setPresenting(presenting: boolean) {
    if (this.presenting === presenting) return
    this.presenting = presenting
    this.queue(async () => {
      const sender = this.senders.get('camera')?.sender
      if (sender) await tuneSender(sender, 'camera', this.presenting, this.settings)
    })
  }

  updateSettings(settings: CallSettings) {
    const codecChanged = this.settings.videoCodec !== settings.videoCodec
    this.settings = settings
    this.queue(async () => {
      await this.configureSenders()
      if (!codecChanged || this.closed) return
      if (this.pc.signalingState === 'stable') await this.renegotiateCodecs()
      else this.pendingCodecRenegotiation = true
    })
  }

  retry(manual = true) {
    if (this.closed || this.retrying) return
    clearTimeout(this.reconnect)
    if (!manual && this.attempted) {
      this.setStatus('Unavailable')
      return
    }
    this.retrying = true
    this.attempted = true
    this.setStatus('Reconnecting')
    void (async () => {
      let iceServers: RTCIceServer[] = stun
      if (this.relay.available) {
        try {
          iceServers = [...stun, ...await this.relay.get()]
          this.usingRelay = iceServers.length > stun.length
        } catch {
          // A direct restart can still succeed after a network transition.
        }
      }
      this.queue(() => {
        this.retrying = false
        if (this.pc.connectionState === 'connected' && !manual) return
        this.pc.setConfiguration({ iceServers })
        this.relayConfiguration = JSON.stringify(iceServers)
        this.pc.restartIce()
        if (this.usingRelay && !this.renew) {
          this.renew = setInterval(() => this.renewRelay(), 60_000)
        }
        this.reconnect = setTimeout(() => this.retry(false), 12_000)
      })
    })()
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.unsubscribe()
    clearTimeout(this.reconnect)
    clearInterval(this.samples)
    clearInterval(this.renew)
    this.pc.close()
  }

  private queue(work: () => void | Promise<void>) {
    this.tasks = this.tasks.then(async () => {
      if (!this.closed) await work()
    }).catch(() => {
      if (!this.closed && this.status !== 'Connected') this.setStatus('Unavailable')
    })
  }

  private send(signal: Signal) {
    void this.channel.send(signal).catch(() => {
      if (!this.closed && this.status !== 'Connected') this.setStatus('Unavailable')
    })
  }

  private async describe(generation: string) {
    this.localGeneration = generation
    await this.pc.setLocalDescription()
    const description = this.pc.localDescription
    if (!description || this.closed) return
    const roles: TrackRoles = {}
    for (const [role, transceiver] of this.senders) {
      if (transceiver.mid !== null && transceiver.sender.track) roles[transceiver.mid] = role
    }
    for (const [, fragment] of description.sdp.matchAll(/^a=ice-ufrag:([^\r\n]+)$/gm)) {
      this.iceGenerations.set(fragment, generation)
    }
    while (this.iceGenerations.size > 8) this.iceGenerations.delete(this.iceGenerations.keys().next().value!)
    const sdp = preferScreenAudio(description.sdp, this.roles)
    this.send({ kind: 'description', generation, description: { type: description.type, sdp }, roles })
    if (description.type === 'answer') await this.configureSenders()
  }

  private async receive(signal: Signal) {
    const { generation } = signal
    if (this.ignored.has(generation)) return
    if (signal.kind === 'candidate') {
      if (this.remoteGeneration === generation) await this.pc.addIceCandidate(signal.candidate).catch(() => {})
      else {
        if (this.candidates.size >= 8 && !this.candidates.has(generation)) return
        const queued = this.candidates.get(generation) ?? []
        if (queued.length < 64) queued.push(signal.candidate)
        this.candidates.set(generation, queued)
      }
      return
    }

    const offer = signal.description.type === 'offer'
    if (!offer && this.offerGeneration !== generation) return
    if (offer && this.pc.signalingState !== 'stable' && !this.polite) {
      this.ignore(generation)
      return
    }
    if (offer && this.offerGeneration) this.ignore(this.offerGeneration)
    if (this.remoteGeneration && this.remoteGeneration !== generation) this.ignore(this.remoteGeneration)
    await this.pc.setRemoteDescription(signal.description)
    if (this.closed) return
    this.remoteGeneration = generation
    this.offerGeneration = undefined
    this.roles = signal.roles
    this.publish()
    for (const candidate of this.candidates.get(generation) ?? []) await this.pc.addIceCandidate(candidate).catch(() => {})
    this.candidates.delete(generation)
    if (offer) await this.describe(generation)
    else await this.configureSenders()
    if (this.pendingCodecRenegotiation && this.pc.signalingState === 'stable') {
      await this.renegotiateCodecs()
    }
  }

  private ignore(generation: string) {
    this.ignored.add(generation)
    if (this.ignored.size > 32) this.ignored.delete(this.ignored.values().next().value!)
    this.candidates.delete(generation)
  }

  private connectionChanged() {
    if (this.closed) return
    const state = this.pc.connectionState
    if (state === 'connected') {
      clearTimeout(this.reconnect)
      this.attempted = false
      this.setStatus('Connected')
    } else if (state === 'failed') {
      this.retry(false)
    } else if (state === 'disconnected' && this.status !== 'Reconnecting') {
      clearTimeout(this.reconnect)
      this.setStatus('Reconnecting')
      this.reconnect = setTimeout(() => this.retry(false), 3500)
    }
  }

  private configureVideoSenders() {
    return Promise.all((['camera', 'screen', 'mic'] as const).map(role => {
      const sender = this.senders.get(role)?.sender
      return sender ? tuneSender(sender, role, this.presenting, this.settings) : undefined
    }))
  }

  private async configureSenders() {
    const screenAudio = this.senders.get('screenAudio')?.sender
    await Promise.all([this.configureVideoSenders(), screenAudio && configureScreenAudio(screenAudio)])
  }

  private async renegotiateCodecs() {
    this.pendingCodecRenegotiation = false
    this.screenFallback = initialScreenFallback()
    let applied = false
    for (const role of ['camera', 'screen'] as const) {
      const transceiver = this.senders.get(role)
      if (transceiver && preferVideoCodecs(transceiver, codecPreferenceFor(role, this.settings.videoCodec))) {
        applied = true
      }
    }
    if (!applied || this.pc.signalingState !== 'stable' || this.closed) return
    const generation = newRoom()
    this.offerGeneration = generation
    await this.describe(generation)
  }

  private async sample() {
    const next = readStats(await this.pc.getStats(), this.counters)
    if (this.closed) return
    this.stats = next
    this.publish()

    const camera = this.senders.get('camera')
    if (this.presenting && camera?.sender.track?.enabled) {
      const desiredScale = presentingCameraScale(camera.sender.track, this.settings.presentingCameraHeight)
      if (camera.sender.getParameters().encodings?.[0]?.scaleResolutionDownBy !== desiredScale) {
        await tuneSender(camera.sender, 'camera', true, this.settings)
        if (this.closed) return
      }
    }

    const screen = this.senders.get('screen')
    if (!screen?.sender.track?.enabled || screen.mid === null) return
    const report = next.video.find(stat => stat.direction === 'Sent' && stat.mid === screen.mid)
    if (!report) return
    const step = nextScreenFallback(
      this.screenFallback,
      report.limitation === 'cpu',
      report.codec,
      this.settings.videoCodec === 'auto',
    )
    this.screenFallback = step.state
    if (!step.trigger || this.pc.signalingState !== 'stable') return
    this.screenFallback = { cpuConstrained: 0, fallenBack: true }
    if (!preferVideoCodecs(screen, CAMERA_CODECS)) return
    const generation = newRoom()
    this.offerGeneration = generation
    await this.describe(generation)
  }

  private renewRelay() {
    if (this.closed) return
    void this.relay.get().then(servers => this.queue(() => {
      const desired = [...stun, ...servers]
      const signature = JSON.stringify(desired)
      if (signature !== this.relayConfiguration) {
        this.pc.setConfiguration({ iceServers: desired })
        this.relayConfiguration = signature
        this.pc.restartIce()
      }
    })).catch(() => {})
  }

  private setStatus(status: PeerStatus) {
    this.status = status
    this.publish()
  }

  private publish() {
    if (this.closed) return
    const tracks: MediaTracks = {}
    for (const transceiver of this.pc.getTransceivers()) {
      const role = transceiver.mid === null ? undefined : this.roles[transceiver.mid]
      if (role && transceiver.receiver.track.readyState === 'live') tracks[role] = transceiver.receiver.track
    }
    const stats = { ...this.stats, video: this.stats.video.map(video => ({
      ...video,
      role: video.mid && (video.direction === 'Received' ? this.roles[video.mid] :
        [...this.senders].find(([, sender]) => sender.mid === video.mid)?.[0]),
    })) }
    this.changed({ status: this.status, tracks, stats })
  }
}

export type PeerView = {
  status: PeerStatus
  tracks: MediaTracks
  stats: Omit<ConnectionStats, 'video'> & { video: Array<ConnectionStats['video'][number] & { role?: string }> }
}
