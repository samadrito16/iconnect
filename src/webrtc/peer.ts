import { stun } from '../config'
import { newRoom } from '../room'
import { pairSignals, type MediaRole, type Signal, type TrackRoles } from '../firebase/signals'
import type { RoomConnection } from '../firebase/room'
import type { RelayCredentials } from './ice'
import { initialQuality, nextQuality, tuneSender, type Quality } from './quality'
import { readStats, type ConnectionStats, type Counter } from './stats'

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
  private qualities = new Map<MediaRole, Quality>()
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
    private changed: (view: PeerView) => void,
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
        if (existing) {
          if (desired) {
            try {
              await existing.sender.replaceTrack(desired)
              continue
            } catch {
              // Renegotiate if the new track falls outside the negotiated format.
            }
          }
          this.pc.removeTrack(existing.sender)
          // Keep the receive side alive when a remote track uses this section.
          this.senders.delete(role)
          this.qualities.delete(role)
        }
        if (desired) this.senders.set(role, this.pc.addTransceiver(desired, { direction: 'sendrecv' }))
      }
    })
  }

  // An empty-media participant still needs an offer to receive remote tracks.
  start() {
    if (!this.polite) this.pc.createDataChannel('connection')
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
    this.send({ kind: 'description', generation, description: description.toJSON(), roles })
    if (description.type === 'answer') await this.applyQuality()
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
    else await this.applyQuality()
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

  private applyQuality() {
    return Promise.all((['camera', 'screen'] as const).map(role => {
      const sender = this.senders.get(role)?.sender
      return sender ? tuneSender(sender, this.qualities.get(role)?.level ?? 0, role === 'screen') : undefined
    }))
  }

  private async sample() {
    const next = readStats(await this.pc.getStats(), this.counters)
    const rttRising = (next.rtt ?? 0) > 250 && (next.rtt ?? 0) > (this.stats.rtt ?? 0) * 1.25
    this.stats = next
    for (const role of ['camera', 'screen'] as const) {
      const sender = this.senders.get(role)
      if (!sender?.sender.track?.enabled || sender.mid === null) continue
      const report = this.stats.video.find(stat => stat.direction === 'Sent' && stat.mid === sender.mid)
      if (!report) continue
      const previous = this.qualities.get(role) ?? initialQuality()
      const quality = nextQuality(previous, report.limited || rttRising)
      this.qualities.set(role, quality)
      if (quality.level !== previous.level) await tuneSender(sender.sender, quality.level, role === 'screen')
    }
    this.publish()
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
