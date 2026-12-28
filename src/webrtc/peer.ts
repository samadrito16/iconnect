import { stun } from '../config'
import { CHAT_CHANNEL_LABEL, MEDIA_CHANNEL_LABEL } from '../call/chat'
import { newRoom } from '../room'
import { pairSignals, type MediaRole, type Signal, type TrackRoles } from '../firebase/signals'
import type { RoomConnection } from '../firebase/room'
import { withStun, type RelayCredentials } from './ice'
import { DEFAULT_SETTINGS, presentingCameraMaxHeight, type CallSettings } from '../settings'
import {
  CAMERA_CODECS, codecPreferenceFor, initialScreenFallback, nextScreenFallback,
  initialScreenRate, nextScreenRate, nextScreenStall, preferVideoCodecs, presentingCameraScale,
  screenScale, type ScreenStallState, tuneSender, videoBitrates,
} from './quality'
import { readStats, type ConnectionStats, type Counter } from './stats'
import { configureScreenAudio, preferScreenAudio } from './screenAudio'

export type PeerStatus = 'Connecting' | 'Connected' | 'Reconnecting' | 'Unavailable'
export type MediaTracks = Partial<Record<MediaRole, MediaStreamTrack>>

export class Peer {
  private pc: RTCPeerConnection
  private channel: ReturnType<typeof pairSignals>
  private chatChannel?: RTCDataChannel
  private mediaChannel?: RTCDataChannel
  private unsubscribe: () => void
  private polite: boolean
  private closed = false
  private tasks = Promise.resolve()
  private localGeneration?: string
  private remoteGeneration?: string
  private offerGeneration?: string
  private iceGenerations = new Map<string, string>()
  private remoteUfrags = new Set<string>()
  private candidates = new Map<string, RTCIceCandidateInit[]>()
  private ignored = new Set<string>()
  private roles: TrackRoles = {}
  private senders = new Map<MediaRole, RTCRtpTransceiver>()
  private cameraStream = new MediaStream()
  private screenStream = new MediaStream()
  private screenFallback = initialScreenFallback()
  private screenRate = initialScreenRate(DEFAULT_SETTINGS)
  private presenting = false
  private viewerCount = 1
  private pendingCodecRenegotiation = false
  private counters = new Map<string, Counter>()
  private reconnect?: ReturnType<typeof setTimeout>
  private renew?: ReturnType<typeof setInterval>
  private samples: ReturnType<typeof setInterval>
  private restartAttempts = 0
  private mutedScreen: ScreenStallState = {}
  private screenStalled = false
  private lastScreenTuningAttempt = 0
  private relayConfiguration = ''
  private retrying = false
  private localCandidates = 0
  private stats: ConnectionStats = { video: [] }
  private status: PeerStatus = 'Connecting'

  constructor(
    room: RoomConnection, local: string, remote: string, private relay: RelayCredentials,
    private changed: (view: PeerView) => void, private settings: CallSettings = DEFAULT_SETTINGS,
    private replaceStalled?: () => void, private initialRetryDelay = 5_000,
    private onChat?: (raw: string) => void,
    private onMedia?: (data: string | ArrayBuffer) => void,
    private sharedRelay = false,
  ) {
    this.screenRate = initialScreenRate(settings)
    const initialIce = stun
    this.relayConfiguration = JSON.stringify(initialIce)
    this.pc = new RTCPeerConnection({
      iceServers: initialIce,
      bundlePolicy: 'max-bundle',
      ...(initialIce.length ? { iceCandidatePoolSize: 2 } : {}),
    })
    this.channel = pairSignals(room, local, remote)
    this.polite = local.localeCompare(remote, 'en') > 0
    this.pc.ondatachannel = ({ channel }) => {
      if (channel.label === CHAT_CHANNEL_LABEL) this.attachChat(channel)
      else if (channel.label === MEDIA_CHANNEL_LABEL) this.attachMedia(channel)
    }
    this.unsubscribe = this.channel.watch(signal => this.queue(() => this.receive(signal)), () => this.connectionError())
    this.pc.onnegotiationneeded = () => this.queue(async () => {
      if (this.pc.signalingState !== 'stable') return
      // The polite side waits for the initial offer. An empty data-only
      // connection cannot generate a bundled offer before channels arrive.
      if (this.polite && !this.pc.remoteDescription) return
      const generation = newRoom()
      this.offerGeneration = generation
      await this.describe(generation)
    })
    this.pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return
      this.localCandidates += 1
      this.queue(() => {
        const fragment = candidate.usernameFragment
        const generation = fragment ? this.iceGenerations.get(fragment) : this.localGeneration
        if (generation) this.send({ kind: 'candidate', generation, candidate: candidate.toJSON() })
      })
    }
    this.pc.ontrack = () => this.publish()
    this.pc.onconnectionstatechange = () => this.connectionChanged()
    this.pc.oniceconnectionstatechange = () => this.connectionChanged()
    this.samples = setInterval(() => this.queue(() => this.sample()), 2000)
    if (relay.available) {
      this.tasks = relay.get().then(servers => {
        if (this.closed) return
        const iceServers = withStun(servers)
        this.pc.setConfiguration({ ...this.pc.getConfiguration(), iceServers })
        this.relayConfiguration = JSON.stringify(iceServers)
      }).catch(() => {})
      this.renew = setInterval(() => this.renewRelay(), 60_000)
    }
    // Allow credential retrieval to finish before timing the initial ICE attempt.
    void this.tasks.then(() => {
      if (!this.closed && !this.isHealthy() && this.reconnect === undefined) this.scheduleRetry(this.initialRetryDelay)
    })
  }

  setTracks(tracks: MediaTracks) {
    this.queue(async () => {
      const bitrates = videoBitrates(this.settings, this.viewerCount, this.presenting)
      let videoChanged = false
      for (const role of ['camera', 'mic', 'screen', 'screenAudio'] as const) {
        const desired = tracks[role]
        const existing = this.senders.get(role)
        if (desired === existing?.sender.track || (!desired && !existing)) continue
        const video = role === 'camera' || role === 'screen'
        if (video) videoChanged = true
        if (role === 'screen') this.screenRate = initialScreenRate(this.settings)
        if (role === 'camera' && desired && 'contentHint' in desired) desired.contentHint = 'motion'
        if (existing) {
          if (desired) {
            try {
              await existing.sender.replaceTrack(desired)
              if (role === 'mic') {
                await tuneSender(existing.sender, 'mic', false, this.settings)
              } else if (role === 'screenAudio') {
                await configureScreenAudio(existing.sender)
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
          const transceiver = this.pc.addTransceiver(desired, {
            direction: 'sendrecv',
            streams: [this.streamFor(role)],
            ...(video ? { sendEncodings: [{ maxBitrate: bitrates[role] }] } : {}),
          })
          if (video) {
            preferVideoCodecs(
              transceiver,
              codecPreferenceFor(this.settings.videoCodec, role as 'camera' | 'screen', this.settings.screenPriority),
            )
          }
          this.senders.set(role, transceiver)
          if (role === 'screenAudio') await configureScreenAudio(transceiver.sender)
        }
      }
      if (videoChanged) await this.configureVideoSenders()
    })
  }

  // An empty-media participant still needs an offer to receive remote tracks.
  start() {
    this.queue(() => {
      if (this.polite) return
      this.pc.createDataChannel('connection')
      this.attachChat(this.pc.createDataChannel(CHAT_CHANNEL_LABEL, { ordered: true }))
      this.attachMedia(this.pc.createDataChannel(MEDIA_CHANNEL_LABEL, { ordered: true }))
    })
  }

  sendChat(raw: string): boolean {
    if (this.closed || this.chatChannel?.readyState !== 'open') return false
    try {
      this.chatChannel.send(raw)
      return true
    } catch {
      return false
    }
  }

  private attachChat(channel: RTCDataChannel) {
    if (this.closed || this.chatChannel) {
      channel.close()
      return
    }
    this.chatChannel = channel
    channel.onmessage = ({ data }) => {
      if (this.chatChannel === channel && typeof data === 'string') this.onChat?.(data)
    }
    channel.onclose = () => {
      if (this.chatChannel === channel) this.chatChannel = undefined
    }
  }

  async sendMedia(data: string | ArrayBuffer): Promise<boolean> {
    const channel = this.mediaChannel
    if (this.closed || !channel || channel.readyState !== 'open') return false
    if (channel.bufferedAmount > 1024 * 1024) {
      await new Promise<void>(resolve => {
        const done = () => {
          channel.removeEventListener('bufferedamountlow', done)
          channel.removeEventListener('close', done)
          resolve()
        }
        channel.addEventListener('bufferedamountlow', done, { once: true })
        channel.addEventListener('close', done, { once: true })
      })
      if (this.closed || this.mediaChannel !== channel || channel.readyState !== 'open') return false
    }
    try {
      channel.send(data as string)
      return true
    } catch {
      return false
    }
  }

  private attachMedia(channel: RTCDataChannel) {
    if (this.closed || this.mediaChannel) {
      channel.close()
      return
    }
    this.mediaChannel = channel
    channel.binaryType = 'arraybuffer'
    channel.bufferedAmountLowThreshold = 256 * 1024
    channel.onmessage = ({ data }) => {
      if (this.mediaChannel !== channel) return
      if (typeof data === 'string' || data instanceof ArrayBuffer) this.onMedia?.(data)
    }
    channel.onclose = () => {
      if (this.mediaChannel === channel) this.mediaChannel = undefined
    }
  }

  setPresenting(presenting: boolean) {
    if (this.presenting === presenting) return
    this.presenting = presenting
    this.queue(() => this.configureVideoSenders())
  }

  setViewerCount(viewerCount: number) {
    if (this.viewerCount === viewerCount) return
    this.viewerCount = viewerCount
    this.queue(() => this.configureVideoSenders())
  }

  updateSettings(settings: CallSettings) {
    const previous = this.settings
    const screenCodecChanged = settings.videoCodec === 'auto' &&
      (previous.screenPriority === 'text') !== (settings.screenPriority === 'text')
    const codecChanged = this.settings.videoCodec !== settings.videoCodec || screenCodecChanged
    const rateChanged = previous.screenFps !== settings.screenFps || previous.screenPriority !== settings.screenPriority
    if (rateChanged) this.screenRate = initialScreenRate(settings)
    const senderChanged = previous.cameraBitrate !== settings.cameraBitrate ||
      previous.screenBitrate !== settings.screenBitrate ||
      previous.screenResolution !== settings.screenResolution || rateChanged ||
      previous.presentingCameraHeight !== settings.presentingCameraHeight || previous.audioQuality !== settings.audioQuality
    this.settings = settings
    if (!codecChanged && !senderChanged) return
    this.queue(async () => {
      if (senderChanged) await this.configureSenders()
      if (!codecChanged || this.closed) return
      if (this.pc.signalingState === 'stable') await this.renegotiateCodecs()
      else this.pendingCodecRenegotiation = true
    })
  }

  retry(manual = true) {
    if (this.closed || this.retrying) return
    this.cancelRetry()
    if (!manual && this.isHealthy()) {
      this.connectionChanged()
      return
    }
    // Chromium can leave gathering stuck without producing any candidates.
    // Restarting ICE on that same connection may leave gathering stuck too.
    if (navigator.onLine && this.replaceStalled && this.localCandidates === 0 &&
        this.pc.iceGatheringState === 'gathering' && this.pc.iceConnectionState === 'new') {
      this.replaceStalled()
      return
    }
    this.setStatus('Reconnecting')
    if (!navigator.onLine) return
    if (this.polite && !this.pc.remoteDescription) {
      this.scheduleRetry(Math.min(30_000, 8_000 * 2 ** Math.min(this.restartAttempts++, 2)))
      return
    }
    this.retrying = true
    const attempt = this.restartAttempts++
    void (async () => {
      let iceServers = this.pc.getConfiguration().iceServers ?? stun
      if (this.relay.available) {
        try {
          iceServers = withStun(await this.relay.get())
        } catch {
          // Retry with the configured servers if fresh TURN credentials are unavailable.
        }
      }
      this.queue(async () => {
        try {
          if ((!manual && this.isHealthy()) || !navigator.onLine) return
          // An unanswered offer can prevent negotiationneeded from running again.
          if (this.pc.signalingState === 'have-local-offer') {
            await this.pc.setLocalDescription({ type: 'rollback' })
            if (this.closed) return
            if (this.offerGeneration) this.ignore(this.offerGeneration)
            this.offerGeneration = undefined
          }
          const signature = JSON.stringify(iceServers)
          if (signature !== this.relayConfiguration) {
            try {
              this.pc.setConfiguration({ ...this.pc.getConfiguration(), iceServers })
              this.relayConfiguration = signature
            } catch {
              // Continue with ICE restart if dynamic configuration update is rejected.
            }
          }
          this.pc.restartIce()
          if (iceServers.length > stun.length && !this.renew) {
            this.renew = setInterval(() => this.renewRelay(), 60_000)
          }
        } finally {
          this.retrying = false
          if (!this.closed && this.isHealthy()) this.connectionChanged()
          else if (!this.closed && navigator.onLine) this.scheduleRetry(Math.min(30_000, 8_000 * 2 ** Math.min(attempt, 2)))
        }
      })
    })()
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.unsubscribe()
    this.cancelRetry()
    clearInterval(this.samples)
    clearInterval(this.renew)
    if (!this.sharedRelay) this.relay.close()
    this.chatChannel = undefined
    this.mediaChannel = undefined
    this.pc.close()
  }

  private streamFor(role: MediaRole) {
    return role === 'screen' || role === 'screenAudio' ? this.screenStream : this.cameraStream
  }

  private queue(work: () => void | Promise<void>) {
    this.tasks = this.tasks.then(async () => {
      if (!this.closed) await work()
    }).catch(() => this.connectionError())
  }

  private send(signal: Signal) {
    void this.channel.send(signal).catch(() => this.connectionError())
  }

  private async describe(generation: string) {
    this.localGeneration = generation
    if (Object.values(this.roles).includes('screenAudio')) {
      const local = this.pc.signalingState === 'have-remote-offer' ? await this.pc.createAnswer() : await this.pc.createOffer()
      if (this.closed) return
      const sdp = local.sdp && preferScreenAudio(local.sdp, this.roles)
      // The decoder uses the local description to determine whether to play Opus in stereo.
      try {
        await this.pc.setLocalDescription({ type: local.type, sdp })
      } catch (error) {
        if (this.closed || sdp === local.sdp) throw error
        await this.pc.setLocalDescription(local)
      }
    } else {
      await this.pc.setLocalDescription()
    }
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
    if (description.type === 'answer') await this.configureSenders()
  }

  private async receive(signal: Signal) {
    const { generation } = signal
    if (signal.kind === 'candidate') {
      const matchingUfrag = Boolean(
        this.pc.remoteDescription &&
        signal.candidate.usernameFragment &&
        this.remoteUfrags.has(signal.candidate.usernameFragment),
      )
      if (this.remoteGeneration === generation || matchingUfrag) {
        await this.pc.addIceCandidate(signal.candidate).catch(() => {})
        return
      }
      if (this.ignored.has(generation)) return
      if (this.candidates.size >= 8 && !this.candidates.has(generation)) return
      const queued = this.candidates.get(generation) ?? []
      if (queued.length < 64) queued.push(signal.candidate)
      this.candidates.set(generation, queued)
      return
    }
    if (this.ignored.has(generation)) return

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
    const ufrags = new Set(
      Array.from((signal.description.sdp ?? '').matchAll(/^a=ice-ufrag:([^\r\n]+)$/gm), ([, ufrag]) => ufrag),
    )
    if (ufrags.size) this.remoteUfrags = ufrags
    this.remoteGeneration = generation
    this.offerGeneration = undefined
    this.roles = signal.roles
    this.publish()
    for (const [gen, queued] of this.candidates) {
      const relevant = gen === generation ||
        queued.some(candidate => candidate.usernameFragment && this.remoteUfrags.has(candidate.usernameFragment))
      if (!relevant) continue
      for (const candidate of queued) {
        if (gen === generation || (candidate.usernameFragment && this.remoteUfrags.has(candidate.usernameFragment))) {
          await this.pc.addIceCandidate(candidate).catch(() => {})
        }
      }
      this.candidates.delete(gen)
    }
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

  private isHealthy() {
    return this.pc.connectionState === 'connected' && this.pc.iceConnectionState !== 'disconnected' &&
      this.pc.iceConnectionState !== 'failed' && !this.screenStalled
  }

  private cancelRetry() {
    clearTimeout(this.reconnect)
    this.reconnect = undefined
  }

  private scheduleRetry(delay: number) {
    this.cancelRetry()
    this.reconnect = setTimeout(() => {
      this.reconnect = undefined
      this.retry(false)
    }, delay)
  }

  private connectionError() {
    if (!this.closed && this.status === 'Connecting') this.setStatus('Unavailable')
  }

  private connectionChanged() {
    if (this.closed) return
    const state = this.pc.connectionState
    const ice = this.pc.iceConnectionState
    if (this.isHealthy()) {
      this.cancelRetry()
      this.restartAttempts = 0
      this.setStatus('Connected')
    } else if (this.screenStalled || state === 'failed' || ice === 'failed' || state === 'disconnected' || ice === 'disconnected') {
      this.setStatus('Reconnecting')
      if (!this.retrying && this.restartAttempts === 0) {
        if (this.screenStalled || state === 'failed' || ice === 'failed') this.retry(false)
        else if (this.reconnect === undefined) this.scheduleRetry(3500)
      }
    }
  }

  private async configureVideoSenders(roles: ReadonlyArray<'camera' | 'screen'> = ['camera', 'screen']) {
    const bitrates = videoBitrates(this.settings, this.viewerCount, this.presenting)
    await Promise.all(roles.map(role => {
      const sender = this.senders.get(role)?.sender
      if (!sender) return undefined
      const effectiveMaxHeight = this.presenting
        ? Math.min(720, presentingCameraMaxHeight(this.settings.presentingCameraHeight) ?? 720)
        : 720
      const unpinnedCameraScale = role === 'camera' &&
        Number.parseInt(this.settings.cameraResolution, 10) > effectiveMaxHeight
        ? presentingCameraScale(sender.track, effectiveMaxHeight)
        : undefined
      return tuneSender(sender, role, this.presenting, this.settings, this.screenRate.fps, bitrates[role], unpinnedCameraScale)
    }))
  }

  private async configureSenders() {
    const mic = this.senders.get('mic')?.sender
    const screenAudio = this.senders.get('screenAudio')?.sender
    await Promise.all([
      this.configureVideoSenders(),
      mic && tuneSender(mic, 'mic', false, this.settings),
      screenAudio && configureScreenAudio(screenAudio),
    ])
  }

  private async renegotiateCodecs() {
    this.pendingCodecRenegotiation = false
    this.screenFallback = initialScreenFallback()
    let applied = false
    for (const role of ['camera', 'screen'] as const) {
      const transceiver = this.senders.get(role)
      if (transceiver && preferVideoCodecs(
        transceiver,
        codecPreferenceFor(this.settings.videoCodec, role, this.settings.screenPriority),
      )) {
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
    const screenTransceiver = this.pc.getTransceivers().find(transceiver =>
      transceiver.mid !== null && this.roles[transceiver.mid] === 'screen',
    )
    const receivedScreen = screenTransceiver?.receiver.track
    const receivedReport = screenTransceiver?.mid !== null && screenTransceiver?.mid !== undefined
      ? next.video.find(stat => stat.direction === 'Received' && stat.mid === screenTransceiver.mid)
      : undefined
    // A motionless slide can mark muted or decode no new frames while packets still arrive.
    const stall = nextScreenStall(
      this.mutedScreen,
      receivedScreen?.readyState === 'live' && receivedScreen.muted,
      receivedReport?.bytesReceived,
      Date.now(),
    )
    this.mutedScreen = stall.state
    if (stall.stalled !== this.screenStalled) {
      this.screenStalled = stall.stalled
      this.connectionChanged()
    }
    this.publish()

    const camera = this.senders.get('camera')
    if (this.presenting && camera?.sender.track?.enabled) {
      const desiredScale = presentingCameraScale(camera.sender.track, this.settings.presentingCameraHeight)
      if (camera.sender.getParameters().encodings?.[0]?.scaleResolutionDownBy !== desiredScale) {
        await this.configureVideoSenders(['camera'])
        if (this.closed) return
      }
    }

    const screen = this.senders.get('screen')
    if (!screen?.sender.track?.enabled || screen.mid === null) return
    const report = next.video.find(stat => stat.direction === 'Sent' && stat.mid === screen.mid)
    const previousRate = this.screenRate
    this.screenRate = nextScreenRate(previousRate, this.settings, next.availableMbps, report?.limitation === 'bandwidth')
    const targetFps = this.screenRate.fps
    const scale = screenScale(screen.sender.track, this.settings.screenResolution, this.settings.screenPriority)
    const screenEncoding = screen.sender.getParameters().encodings?.[0]
    const scaleChanged = Boolean(screenEncoding && Math.abs((screenEncoding.scaleResolutionDownBy ?? 1) - scale) > 0.01)
    const fpsChanged = Boolean(screenEncoding && screenEncoding.maxFramerate !== targetFps &&
      (previousRate.fps !== targetFps || Date.now() - this.lastScreenTuningAttempt > 30_000))
    if (this.pc.signalingState === 'stable' && (scaleChanged || fpsChanged)) {
      this.lastScreenTuningAttempt = Date.now()
      await this.configureVideoSenders(['screen'])
      if (this.closed) return
    }
    if (!report) return
    const lowFps = (report.capture?.fps ?? 0) >= 15 && report.fps !== undefined && report.fps < 15
    const step = nextScreenFallback(
      this.screenFallback,
      report.limitation === 'cpu',
      report.codec,
      this.settings.videoCodec === 'auto',
      lowFps,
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
      const desired = withStun(servers)
      const signature = JSON.stringify(desired)
      if (signature !== this.relayConfiguration) {
        this.pc.setConfiguration({ ...this.pc.getConfiguration(), iceServers: desired })
        this.relayConfiguration = signature
        if (!this.isHealthy() || this.stats.route === 'Relay') this.pc.restartIce()
      }
    })).catch(() => {})
  }

  private setStatus(status: PeerStatus) {
    if (status === this.status) return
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
    const stats = { ...this.stats, video: this.stats.video.map(video => {
      const outgoing = video.direction === 'Sent' && video.mid !== undefined
        ? [...this.senders].find(([, sender]) => sender.mid === video.mid) : undefined
      const role = video.mid && (video.direction === 'Received' ? this.roles[video.mid] : outgoing?.[0])
      const encoding = role === 'screen' ? outgoing?.[1].sender.getParameters().encodings?.[0] : undefined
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
    const screenFpsCap = this.senders.get('screen')?.sender.track &&
      this.screenRate.fps < (this.settings.screenFps === 'auto' ? 60 : this.settings.screenFps)
      ? this.screenRate.fps : undefined
    this.changed({ status: this.status, tracks, stats, screenFpsCap })
  }
}

export type PeerView = {
  status: PeerStatus
  transport?: 'sfu'
  tracks: MediaTracks
  screenFpsCap?: number
  stats: Omit<ConnectionStats, 'video'> & { video: Array<ConnectionStats['video'][number] & { role?: string }> }
}
