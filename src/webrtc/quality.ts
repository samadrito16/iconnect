import {
  DEFAULT_SETTINGS, presentingCameraCap, screenTargetSize, type CallSettings,
  type PresentingCameraHeight, type ScreenPriority, type ScreenResolution, type VideoCodecPreference,
} from '../settings'

export const MAX_VIDEO_BITRATE = 10_000_000
export const PRESENTING_CAMERA_BITRATE = 1_000_000
export const PRESENTING_CAMERA_FPS = 30
export const PRESENTING_CAMERA_HEIGHT = 480
export const VOICE_AUDIO_BITRATE = 48_000
export const MUSIC_AUDIO_BITRATE = 128_000
export const CAMERA_CODECS = ['video/H264', 'video/VP9', 'video/VP8', 'video/AV1'] as const
export const SCREEN_CODECS = ['video/VP9', 'video/AV1', 'video/H264', 'video/VP8'] as const
export const AV1_CODECS = ['video/AV1', 'video/VP9', 'video/H264', 'video/VP8'] as const
const HELPER_CODECS = new Set(['video/rtx', 'video/red', 'video/ulpfec', 'video/flexfec-03'])

export function codecPreferenceFor(role: 'camera' | 'screen', codec: VideoCodecPreference, priority: ScreenPriority = 'text') {
  if (codec === 'H264') return CAMERA_CODECS
  if (codec === 'VP9') return SCREEN_CODECS
  if (codec === 'AV1') return AV1_CODECS
  if (role === 'camera') return CAMERA_CODECS
  return priority === 'motion' ? CAMERA_CODECS : SCREEN_CODECS
}

export const screenTargetFps = (settings: CallSettings) => settings.screenFps === 'auto' ? 60 : settings.screenFps
export type ScreenRateState = { fps: number; candidate?: number; samples: number }
export const initialScreenRate = (settings: CallSettings): ScreenRateState => ({ fps: screenTargetFps(settings), samples: 0 })

// Only throttle auto-FPS under severe congestion; explicit FPS choices stay untouched.
export function nextScreenRate(
  previous: ScreenRateState, settings: CallSettings, availableMbps?: number, bandwidthLimited = false,
): ScreenRateState {
  if (settings.screenFps !== 'auto' || settings.screenPriority === 'motion') {
    return initialScreenRate(settings)
  }
  const target = screenTargetFps(settings)
  const constrained = bandwidthLimited || previous.fps < target
  let desired: number = target
  if (constrained && availableMbps !== undefined) {
    const ceiling = availableMbps < 0.35 ? 2 : availableMbps < 0.8 ? 5 :
      availableMbps < 1.5 ? 10 : 60
    desired = Math.min(target, ceiling)
  } else if (bandwidthLimited && availableMbps === undefined) {
    return previous
  }
  if (desired === previous.fps) return { fps: previous.fps, samples: 0 }
  const samples = previous.candidate === desired ? previous.samples + 1 : 1
  if (samples >= (desired < previous.fps ? 3 : 5)) return { fps: desired, samples: 0 }
  return { fps: previous.fps, candidate: desired, samples }
}

export function orderVideoCodecs(codecs: ReadonlyArray<RTCRtpCodec>, preference: readonly string[]): RTCRtpCodec[] {
  const rank = new Map(preference.map((mime, index) => [mime.toLowerCase(), index]))
  const primary: RTCRtpCodec[] = []
  const helpers: RTCRtpCodec[] = []
  const other: RTCRtpCodec[] = []
  for (const codec of codecs) {
    const mime = codec.mimeType.toLowerCase()
    if (rank.has(mime)) primary.push(codec)
    else if (HELPER_CODECS.has(mime)) helpers.push(codec)
    else other.push(codec)
  }
  primary.sort((a, b) => rank.get(a.mimeType.toLowerCase())! - rank.get(b.mimeType.toLowerCase())!)
  return [...primary, ...other, ...helpers]
}

export function preferVideoCodecs(
  transceiver: RTCRtpTransceiver,
  preference: readonly string[],
  capabilities = typeof RTCRtpSender !== 'undefined' ? RTCRtpSender.getCapabilities?.('video')?.codecs : undefined,
) {
  if (!capabilities?.length || typeof transceiver.setCodecPreferences !== 'function') return false
  const ordered = orderVideoCodecs(capabilities, preference)
  if (!ordered.length) return false
  try {
    transceiver.setCodecPreferences(ordered)
    return true
  } catch {
    return false
  }
}

export type ScreenFallbackState = { cpuConstrained: number; fallenBack: boolean }
export const initialScreenFallback = (): ScreenFallbackState => ({ cpuConstrained: 0, fallenBack: false })

/** Switch screen share to H.264 after 3 consecutive CPU-limited samples when not already on H.264. */
export function nextScreenFallback(
  previous: ScreenFallbackState,
  cpuLimited: boolean,
  codec?: string,
  allowFallback = true,
): { state: ScreenFallbackState; trigger: boolean } {
  if (!allowFallback || previous.fallenBack) return { state: previous, trigger: false }
  if (codec && /^video\/h264$/i.test(codec)) return { state: initialScreenFallback(), trigger: false }
  if (!cpuLimited) return { state: initialScreenFallback(), trigger: false }
  const cpuConstrained = previous.cpuConstrained + 1
  return { state: { cpuConstrained, fallenBack: false }, trigger: cpuConstrained >= 3 }
}

export function presentingCameraScale(
  track?: MediaStreamTrack | null,
  targetHeight: PresentingCameraHeight = PRESENTING_CAMERA_HEIGHT,
) {
  if (targetHeight === 'full') return 1
  const settings = track?.getSettings?.()
  if (!settings?.width || !settings?.height) return 1
  return Math.max(1, Math.min(settings.width, settings.height) / targetHeight)
}

export function screenScale(track: MediaStreamTrack | null | undefined, resolution: ScreenResolution) {
  const target = screenTargetSize(resolution)
  const source = track?.getSettings?.()
  if (!target || !source?.width || !source?.height) return 1
  const portrait = source.height > source.width
  const width = portrait ? target.height : target.width
  const height = portrait ? target.width : target.height
  return Math.max(1, source.width / width, source.height / height)
}

export async function tuneSender(
  sender: RTCRtpSender,
  role: 'camera' | 'screen' | 'mic',
  presenting = false,
  settings: CallSettings = DEFAULT_SETTINGS,
  screenFps: number = screenTargetFps(settings),
) {
  const parameters = sender.getParameters()
  if (!parameters.encodings?.length) return
  if (role === 'mic') {
    const maxBitrate = settings.audioQuality === 'music' ? MUSIC_AUDIO_BITRATE : VOICE_AUDIO_BITRATE
    for (const encoding of parameters.encodings) encoding.maxBitrate = maxBitrate
    try { await sender.setParameters(parameters) } catch { /* Audio bitrate caps are optional. */ }
    return
  }
  const throttledCamera = role === 'camera' && presenting && settings.presentingCameraHeight !== 'full'
  const cap = presentingCameraCap(settings.presentingCameraHeight)
  const maxBitrate = role === 'screen'
    ? settings.screenBitrate
    : throttledCamera && cap
      ? Math.min(settings.cameraBitrate, cap)
      : settings.cameraBitrate
  const scale = role === 'screen' ? screenScale(sender.track, settings.screenResolution) : 1
  for (const encoding of parameters.encodings) {
    encoding.maxBitrate = maxBitrate
    if (role === 'screen') {
      encoding.maxFramerate = screenFps
      if (scale > 1 || encoding.scaleResolutionDownBy !== undefined) encoding.scaleResolutionDownBy = scale
    } else if (throttledCamera) {
      encoding.maxFramerate = PRESENTING_CAMERA_FPS
      encoding.scaleResolutionDownBy = presentingCameraScale(sender.track, settings.presentingCameraHeight)
    } else {
      delete encoding.maxFramerate
      if (encoding.scaleResolutionDownBy !== undefined) encoding.scaleResolutionDownBy = 1
    }
  }
  parameters.degradationPreference = role === 'screen'
    ? settings.screenPriority === 'motion' ? 'maintain-framerate' : 'maintain-resolution'
    : throttledCamera ? 'maintain-resolution' : 'balanced'
  try { await sender.setParameters(parameters) }
  catch {
    // Retry with the screen frame-rate target before dropping unsupported controls.
    const fallback = sender.getParameters()
    for (const encoding of fallback.encodings ?? []) {
      encoding.maxBitrate = maxBitrate
      if (role === 'screen') {
        encoding.maxFramerate = screenFps
        if (scale > 1 || encoding.scaleResolutionDownBy !== undefined) encoding.scaleResolutionDownBy = scale
      }
    }
    if (!fallback.encodings?.length) return
    try { await sender.setParameters(fallback) }
    catch {
      const bitrateOnly = sender.getParameters()
      for (const encoding of bitrateOnly.encodings ?? []) encoding.maxBitrate = maxBitrate
      if (bitrateOnly.encodings?.length) await sender.setParameters(bitrateOnly).catch(() => {})
    }
  }
}
