import { stun } from '../config'
import { newRoom } from '../room'
import { pairSignals, type MediaRole, type Signal, type TrackRoles } from '../firebase/signals'
import type { RoomConnection } from '../firebase/room'
import { withStun, type RelayCredentials } from './ice'
import { DEFAULT_SETTINGS, type CallSettings } from '../settings'
import { applyScreenContentHint } from '../media/devices'
import {
  audioBitrateCaps, CAMERA_CODECS, codecPreferenceFor, initialAdaptiveScreen, initialScreenFallback,
  nextAdaptiveScreenCap, nextScreenFallback, preferVideoCodecs, presentingCameraScale, screenScale,
  screenTargetFps, tuneSender,
} from './quality'
import { readStats, type ConnectionStats, type Counter } from './stats'
import { configureScreenAudio, preferScreenAudio } from './screenAudio'
import { candidateKind, candidateKindFromLine, IceDiagnostics, turnixRegion } from './iceDiagnostics'

export type PeerStatus = 'Connecting' | 'Connected' | 'Reconnecting' | 'Unavailable'
export type MediaTracks = Partial<Record<MediaRole, MediaStreamTrack>>

function errorName(error: unknown) {
  const name = error instanceof Error || error instanceof DOMException ? error.name : ''
  return ['OperationError', 'InvalidStateError', 'TypeError', 'SyntaxError', 'InvalidAccessError'].includes(name) ? name : 'failed'
}

export class Peer {
  private pc: RTCPeerConnection
  private channel: ReturnType<typeof pairSignals>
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
  private screenFallback = initialScreenFallback()
  private adaptiveScreen = initialAdaptiveScreen()
  private strictCodecActive = false
  private lastScreenBytes?: number
  private lastAudioTier?: string
  private presenting = false
  private pendingCodecRenegotiation = false
  private counters = new Map<string, Counter>()
  private reconnect?: ReturnType<typeof setTimeout>
  private renew?: ReturnType<typeof setInterval>
  private samples: ReturnType<typeof setInterval>
  private restartAttempts = 0
  private mutedScreenSince?: number
  private screenStalled = false
  private relayConfiguration = ''
  private relayConfigured = false
  private relayAttempted = false
  private initialDescriptionSent = false
  private retrying = false
  private localCandidates = 0
  private ice = new IceDiagnostics()
  private stats: ConnectionStats = { video: [] }
  private status: PeerStatus = 'Connecting'

  constructor(
    room: RoomConnection, local: string, remote: string, private relay: RelayCredentials,
    private changed: (view: PeerView) => void, private settings: CallSettings = DEFAULT_SETTINGS,
    private replaceStalled?: () => void, private initialRetryDelay = 5_000, relayFirst = false,
  ) {
    const initialIce = stun
    this.relayConfiguration = JSON.stringify(initialIce)
    this.pc = new RTCPeerConnection({
      iceServers: initialIce,
      ...(initialIce.length ? { iceCandidatePoolSize: 2 } : {}),
    })
    this.channel = pairSignals(room, local, remote)
    this.polite = local.localeCompare(remote, 'en') > 0
    this.unsubscribe = this.channel.watch(signal => this.queue(() => this.receive(signal)), () => {
      this.ice.error('Signaling watch failed')
      this.connectionError()
    })
    this.pc.onnegotiationneeded = () => this.queue(async () => {
      if (this.pc.signalingState !== 'stable') return
      const generation = newRoom()
      this.offerGeneration = generation
      await this.describe(generation)
    })
    this.pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return
      this.localCandidates += 1
      const kind = candidateKind(candidate.type) === 'unknown'
        ? candidateKindFromLine(candidate.candidate) : candidateKind(candidate.type)
      this.ice.record('gathered', kind)
      this.queue(() => {
        const fragment = candidate.usernameFragment
        const generation = fragment ? this.iceGenerations.get(fragment) : this.localGeneration
        if (generation) this.send({ kind: 'candidate', generation, candidate: candidate.toJSON() })
        else this.ice.record('unrouted', kind)
      })
    }
    this.pc.onicecandidateerror = event => {
      const scheme = /^(stuns?|turns?):/i.exec(event.url ?? '')?.[1]?.toUpperCase() ?? 'ICE'
      this.ice.error(`${scheme} ${event.errorCode}`)
    }
    this.pc.ontrack = () => this.publish()
    this.pc.onconnectionstatechange = () => this.connectionChanged()
    this.pc.oniceconnectionstatechange = () => this.connectionChanged()
    this.samples = setInterval(() => this.queue(() => this.sample()), 2000)
    if (relay.available) {
      // Warm credentials while ICE checks direct paths. Only install TURN
      // immediately for a replacement connection whose gathering stalled.
      const prepare = relay.get().then(servers => {
        if (this.closed || !relayFirst) return
        this.relayAttempted = true
        const iceServers = withStun(servers)
        this.pc.setConfiguration({ ...this.pc.getConfiguration(), iceServers })
        this.relayConfiguration = JSON.stringify(iceServers)
        this.relayConfigured = true
        this.renew = setInterval(() => this.renewRelay(), 60_000)
      }).catch(() => { this.ice.error('TURN configuration unavailable') })
      if (relayFirst) this.tasks = prepare
    }
    // Start with direct candidates and add TURN if the direct attempt times out.
    void this.tasks.then(() => {
      if (!this.closed && !this.isHealthy() && this.reconnect === undefined) this.scheduleRetry(this.initialRetryDelay)
    })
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
              } else if (role === 'screen') {
                await tuneSender(existing.sender, 'screen', this.presenting, this.settings, this.adaptiveScreen)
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
          if (role === 'screen') {
            this.screenFallback = initialScreenFallback()
            this.adaptiveScreen = initialAdaptiveScreen()
            this.lastAudioTier = undefined
          }
        }
        if (desired) {
          const transceiver = this.pc.addTransceiver(desired, { direction: 'sendrecv' })
          if (role === 'camera' || role === 'screen') {
            const strict = role === 'screen' && this.settings.videoCodec !== 'auto'
            if (preferVideoCodecs(transceiver, codecPreferenceFor(role, this.settings.videoCodec), undefined, strict) && strict) {
              this.strictCodecActive = true
            }
          }
          this.senders.set(role, transceiver)
          if (role === 'screen') {
            await tuneSender(transceiver.sender, 'screen', this.presenting, this.settings, this.adaptiveScreen)
          } else if (role === 'screenAudio') {
            const caps = audioBitrateCaps(this.stats.availableMbps, this.settings.audioQuality)
            await configureScreenAudio(transceiver.sender, caps.screenAudio)
          }
        }
      }
    })
  }

  // An empty-media participant still needs an offer to receive remote tracks.
  start() {
    this.queue(() => {
      if (!this.polite) this.pc.createDataChannel('connection')
    })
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
    const previous = this.settings
    const codecChanged = this.settings.videoCodec !== settings.videoCodec
    const rateChanged = previous.screenFps !== settings.screenFps || previous.screenResolution !== settings.screenResolution
    const senderChanged = previous.cameraBitrate !== settings.cameraBitrate ||
      previous.screenBitrate !== settings.screenBitrate || rateChanged ||
      previous.presentingCameraHeight !== settings.presentingCameraHeight || previous.audioQuality !== settings.audioQuality
    this.settings = settings
    if (previous.screenResolution !== settings.screenResolution || previous.screenBitrate !== settings.screenBitrate ||
        previous.screenFps !== settings.screenFps || codecChanged) {
      this.adaptiveScreen = initialAdaptiveScreen()
    }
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
        this.pc.iceGatheringState === 'gathering' && this.pc.iceConnectionState === 'new' &&
        (!this.relay.available || this.relayConfigured || this.restartAttempts > 0)) {
      this.replaceStalled()
      return
    }
    this.setStatus('Reconnecting')
    if (!navigator.onLine) return
    this.retrying = true
    const attempt = this.restartAttempts++
    void (async () => {
      let iceServers = this.pc.getConfiguration().iceServers ?? stun
      if (this.relay.available) {
        this.relayAttempted = true
        try {
          iceServers = withStun(await this.relay.get())
        } catch {
          // Retry with the configured servers if fresh TURN credentials are unavailable.
          this.ice.error('TURN credentials unavailable')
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
              this.relayConfigured = iceServers.some(server =>
                (Array.isArray(server.urls) ? server.urls : [server.urls]).some(url => /^turns?:/i.test(url)))
            } catch {
              // Continue with ICE restart if dynamic configuration update is rejected.
              this.ice.error('TURN configuration rejected')
            }
          }
          this.ice.restart()
          this.pc.restartIce()
          if (this.relayConfigured && !this.renew) {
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
    this.relay.close()
    this.pc.close()
  }

  private queue(work: () => void | Promise<void>) {
    this.tasks = this.tasks.then(async () => {
      if (!this.closed) await work()
    }).catch(() => this.connectionError())
  }

  private send(signal: Signal) {
    const kind = signal.kind === 'candidate' ? candidateKindFromLine(signal.candidate.candidate) : undefined
    void this.channel.send(signal).then(() => {
      if (kind) this.ice.record('signaled', kind)
    }).catch(() => {
      if (kind) this.ice.record('sendFailed', kind)
      this.ice.error('Signaling send failed')
      this.connectionError()
    })
  }

  private async addRemoteCandidate(candidate: RTCIceCandidateInit) {
    const kind = candidateKindFromLine(candidate.candidate)
    try {
      await this.pc.addIceCandidate(candidate)
      this.ice.record('applied', kind)
    } catch (error) {
      this.ice.record('rejected', kind)
      this.ice.error(`Add candidate ${errorName(error)}`)
    }
  }

  private async describe(generation: string) {
    this.localGeneration = generation
    const audioRoles: TrackRoles = { ...this.roles }
    for (const [role, transceiver] of this.senders) {
      if (transceiver.mid !== null && transceiver.sender.track) audioRoles[transceiver.mid] = role
    }
    if (Object.values(audioRoles).includes('screenAudio')) {
      const local = this.pc.signalingState === 'have-remote-offer' ? await this.pc.createAnswer() : await this.pc.createOffer()
      if (this.closed) return
      const sdp = local.sdp && preferScreenAudio(local.sdp, audioRoles)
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
    if (!this.initialDescriptionSent) {
      this.initialDescriptionSent = true
      if (!this.isHealthy() && this.restartAttempts === 0) this.scheduleRetry(this.initialRetryDelay)
    }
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
      const kind = candidateKindFromLine(signal.candidate.candidate)
      this.ice.record('received', kind)
      const matchingUfrag = Boolean(
        this.pc.remoteDescription &&
        signal.candidate.usernameFragment &&
        this.remoteUfrags.has(signal.candidate.usernameFragment),
      )
      if (this.remoteGeneration === generation || matchingUfrag) {
        await this.addRemoteCandidate(signal.candidate)
        return
      }
      if (this.ignored.has(generation) || (this.candidates.size >= 8 && !this.candidates.has(generation))) {
        this.ice.record('ignored', kind)
        return
      }
      const queued = this.candidates.get(generation) ?? []
      if (queued.length < 64) queued.push(signal.candidate)
      else this.ice.record('ignored', kind)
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
    try {
      await this.pc.setRemoteDescription(signal.description)
      this.strictCodecActive = false
    } catch (error) {
      if (!offer && this.strictCodecActive) {
        this.strictCodecActive = false
        const screen = this.senders.get('screen')
        if (screen && this.pc.signalingState === 'stable') {
          preferVideoCodecs(screen, codecPreferenceFor('screen', this.settings.videoCodec), undefined, false)
          const fallbackGen = newRoom()
          this.offerGeneration = fallbackGen
          await this.describe(fallbackGen)
          return
        }
      }
      this.ice.error(`Remote description ${errorName(error)}`)
      throw error
    }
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
          await this.addRemoteCandidate(candidate)
        } else this.ice.record('ignored', candidateKindFromLine(candidate.candidate))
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
    for (const candidate of this.candidates.get(generation) ?? []) this.ice.record('ignored', candidateKindFromLine(candidate.candidate))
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

  private configureVideoSenders() {
    const caps = audioBitrateCaps(this.stats.availableMbps, this.settings.audioQuality)
    return Promise.all((['camera', 'screen', 'mic'] as const).map(role => {
      const sender = this.senders.get(role)?.sender
      if (!sender) return undefined
      if (role === 'screen') return tuneSender(sender, role, this.presenting, this.settings, this.adaptiveScreen)
      if (role === 'mic') return tuneSender(sender, role, false, this.settings, { micBitrate: caps.mic })
      return tuneSender(sender, role, this.presenting, this.settings)
    }))
  }

  private async configureSenders() {
    const screenAudio = this.senders.get('screenAudio')?.sender
    const caps = audioBitrateCaps(this.stats.availableMbps, this.settings.audioQuality)
    await Promise.all([this.configureVideoSenders(), screenAudio && configureScreenAudio(screenAudio, caps.screenAudio)])
  }

  private async renegotiateCodecs() {
    this.pendingCodecRenegotiation = false
    this.screenFallback = initialScreenFallback()
    let applied = false
    for (const role of ['camera', 'screen'] as const) {
      const transceiver = this.senders.get(role)
      const strict = role === 'screen' && this.settings.videoCodec !== 'auto'
      if (transceiver && preferVideoCodecs(transceiver, codecPreferenceFor(role, this.settings.videoCodec), undefined, strict)) {
        applied = true
        if (strict) this.strictCodecActive = true
      }
    }
    if (!applied || this.pc.signalingState !== 'stable' || this.closed) return
    const generation = newRoom()
    this.offerGeneration = generation
    await this.describe(generation)
  }

  private async sample() {
    const statsReport = await this.pc.getStats()
    const next = readStats(statsReport, this.counters)
    next.ice = this.ice.snapshot(this.pc, statsReport)
    next.ice.turn = this.relayConfigured ? 'enabled' : !this.relay.available ? 'not configured' :
      this.relayAttempted ? 'unavailable' : 'waiting for direct connection'
    if (this.relayConfigured) next.ice.turnRegion = turnixRegion(this.pc.getConfiguration().iceServers ?? [])
    next.ice.turnRouting = this.relay.routing
    if (this.closed) return
    this.stats = next
    const receivedTransceiver = this.pc.getTransceivers().find(transceiver =>
      transceiver.mid !== null && this.roles[transceiver.mid] === 'screen',
    )
    const receivedScreen = receivedTransceiver?.receiver.track
    const inboundScreen = receivedTransceiver?.mid
      ? next.video.find(stat => stat.direction === 'Received' && stat.mid === receivedTransceiver.mid)
      : undefined
    const screenBytes = inboundScreen?.bytesReceived
    const bytesProgressed = screenBytes !== undefined && this.lastScreenBytes !== undefined &&
      screenBytes > this.lastScreenBytes
    this.lastScreenBytes = screenBytes
    // Only treat the stream as stalled if muted persists while inbound bytes stop arriving.
    if (receivedScreen?.readyState === 'live' && receivedScreen.muted && !bytesProgressed) {
      this.mutedScreenSince ??= Date.now()
    } else {
      this.mutedScreenSince = undefined
    }
    const stalled = this.mutedScreenSince !== undefined && Date.now() - this.mutedScreenSince >= 10_000
    if (stalled !== this.screenStalled) {
      this.screenStalled = stalled
      this.connectionChanged()
    }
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
    const audioCaps = audioBitrateCaps(next.availableMbps, this.settings.audioQuality)
    const audioTier = `${audioCaps.mic}:${audioCaps.screenAudio}`
    if (audioTier !== this.lastAudioTier) {
      this.lastAudioTier = audioTier
      const micSender = this.senders.get('mic')?.sender
      const screenAudioSender = this.senders.get('screenAudio')?.sender
      if (micSender?.track?.enabled) await tuneSender(micSender, 'mic', false, this.settings, { micBitrate: audioCaps.mic })
      if (screenAudioSender?.track?.enabled) await configureScreenAudio(screenAudioSender, audioCaps.screenAudio)
      if (this.closed) return
    }

    const constrained = next.route === 'Relay' ||
      (next.availableMbps !== undefined && next.availableMbps < 2) ||
      (next.rtt !== undefined && next.rtt > 200) ||
      (report?.packetLossPercent !== undefined && report.packetLossPercent >= 5)
    const desiredHint: '' | 'text' = constrained ? 'text' : ''
    if (screen.sender.track.contentHint !== desiredHint) {
      applyScreenContentHint(screen.sender.track, desiredHint)
    }

    let adaptiveChanged = false
    if (report) {
      const adapted = nextAdaptiveScreenCap(this.adaptiveScreen, {
        configuredBitrate: this.settings.screenBitrate,
        targetFps: screenTargetFps(this.settings),
        availableMbps: next.availableMbps,
        route: next.route,
        rtt: next.rtt,
        packetLossPercent: report.packetLossPercent,
        fps: report.fps,
        captureFps: report.capture?.fps,
        hasScreenAudio: Boolean(this.senders.get('screenAudio')?.sender.track?.enabled),
        hasMic: Boolean(this.senders.get('mic')?.sender.track?.enabled),
      })
      this.adaptiveScreen = adapted.state
      adaptiveChanged = adapted.changed
    }
    const scale = screenScale(
      screen.sender.track,
      this.settings.screenResolution,
      this.settings.screenResolution === 'auto' ? this.adaptiveScreen.capHeight : undefined,
    )
    const encoding = screen.sender.getParameters().encodings?.[0]
    if (adaptiveChanged || (encoding && Math.abs((encoding.scaleResolutionDownBy ?? 1) - scale) > 0.01)) {
      await tuneSender(screen.sender, 'screen', this.presenting, this.settings, this.adaptiveScreen)
      if (this.closed) return
    }
    if (!report) return
    const lowFps = Boolean(report.capture?.fps && report.capture.fps >= 15 && report.fps !== undefined && report.fps < 10)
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
        if (!this.isHealthy() || this.stats.route === 'Relay') {
          this.ice.restart()
          this.pc.restartIce()
        }
      }
    })).catch(() => { this.ice.error('TURN renewal unavailable') })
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
      const sender = outgoing?.[1].sender
      const track = role === 'screen' ? sender?.track?.getSettings() : undefined
      const parameters = role === 'screen' ? sender?.getParameters() : undefined
      const encoding = parameters?.encodings?.[0]
      return { ...video, role, ...(track && parameters ? { sendSettings: {
        width: track.width, height: track.height, fps: track.frameRate,
        maxFps: encoding?.maxFramerate, maxMbps: encoding?.maxBitrate === undefined ? undefined : encoding.maxBitrate / 1_000_000,
        scale: encoding?.scaleResolutionDownBy,
        degradationPreference: parameters.degradationPreference,
      } } : {}) }
    }) }
    this.changed({ status: this.status, tracks, stats })
  }
}

export type PeerView = {
  status: PeerStatus
  tracks: MediaTracks
  stats: Omit<ConnectionStats, 'video'> & { video: Array<ConnectionStats['video'][number] & { role?: string }> }
}
