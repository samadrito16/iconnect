import {
  DEFAULT_SETTINGS, presentingCameraCap, screenTargetSize, type CallSettings,
  type PresentingCameraHeight, type ScreenResolution, type VideoCodecPreference,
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

export function codecPreferenceFor(_role: 'camera' | 'screen', codec: VideoCodecPreference) {
  if (codec === 'VP9') return SCREEN_CODECS
  if (codec === 'AV1') return AV1_CODECS
  return CAMERA_CODECS
}

export const screenTargetFps = (settings: CallSettings) => settings.screenFps === 'auto' ? 60 : settings.screenFps

export function orderVideoCodecs(
  codecs: ReadonlyArray<RTCRtpCodec>,
  preference: readonly string[],
  strict = false,
): RTCRtpCodec[] {
  const rank = new Map(preference.map((mime, index) => [mime.toLowerCase(), index]))
  const primary: RTCRtpCodec[] = []
  const helpers: RTCRtpCodec[] = []
  const other: RTCRtpCodec[] = []
  const target = preference[0]?.toLowerCase()
  for (const codec of codecs) {
    const mime = codec.mimeType.toLowerCase()
    if (rank.has(mime)) primary.push(codec)
    else if (HELPER_CODECS.has(mime)) helpers.push(codec)
    else other.push(codec)
  }
  primary.sort((a, b) => rank.get(a.mimeType.toLowerCase())! - rank.get(b.mimeType.toLowerCase())!)
  if (strict && target) {
    const exact = primary.filter(codec => codec.mimeType.toLowerCase() === target)
    if (exact.length) return [...exact, ...helpers]
  }
  return [...primary, ...other, ...helpers]
}

export function preferVideoCodecs(
  transceiver: RTCRtpTransceiver,
  preference: readonly string[],
  capabilities = typeof RTCRtpSender !== 'undefined' ? RTCRtpSender.getCapabilities?.('video')?.codecs : undefined,
  strict = false,
) {
  if (!capabilities?.length || typeof transceiver.setCodecPreferences !== 'function') return false
  const ordered = orderVideoCodecs(capabilities, preference, strict)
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

/** Switch screen share to H.264 after 3 consecutive constrained samples when not already on H.264. */
export function nextScreenFallback(
  previous: ScreenFallbackState,
  cpuLimited: boolean,
  codec?: string,
  allowFallback = true,
  lowFps = false,
): { state: ScreenFallbackState; trigger: boolean } {
  if (!allowFallback || previous.fallenBack) return { state: previous, trigger: false }
  if (codec && /^video\/h264$/i.test(codec)) return { state: initialScreenFallback(), trigger: false }
  if (!cpuLimited && !lowFps) return { state: initialScreenFallback(), trigger: false }
  const cpuConstrained = previous.cpuConstrained + 1
  return { state: { cpuConstrained, fallenBack: false }, trigger: cpuConstrained >= 3 }
}

export type AdaptiveScreenCap = 1080 | 720 | 540
export type AdaptiveScreenState = {
  capHeight: AdaptiveScreenCap
  bitrateRatio: number
  badSamples: number
  goodSamples: number
}
export const initialAdaptiveScreen = (): AdaptiveScreenState => ({
  capHeight: 1080, bitrateRatio: 1, badSamples: 0, goodSamples: 0,
})

export function nextAdaptiveScreenCap(
  previous: AdaptiveScreenState,
  sample: { packetLossPercent?: number; fps?: number; captureFps?: number },
): { state: AdaptiveScreenState; changed: boolean } {
  const highLoss = sample.packetLossPercent !== undefined && sample.packetLossPercent >= 5
  const lowFps = sample.captureFps !== undefined && sample.captureFps >= 15 &&
    sample.fps !== undefined && sample.fps < 18
  if (highLoss || lowFps) {
    const badSamples = previous.badSamples + 1
    if (badSamples < 2) {
      return { state: { ...previous, badSamples, goodSamples: 0 }, changed: false }
    }
    const nextCap: AdaptiveScreenCap = previous.capHeight === 1080 ? 720 : 540
    const nextRatio = nextCap < previous.capHeight
      ? (nextCap === 720 ? 0.75 : 0.5)
      : Math.max(0.4, Number((previous.bitrateRatio * 0.75).toFixed(2)))
    const changed = nextCap !== previous.capHeight || nextRatio !== previous.bitrateRatio
    return {
      state: { capHeight: nextCap, bitrateRatio: nextRatio, badSamples: 0, goodSamples: 0 },
      changed,
    }
  }
  const cleanLoss = sample.packetLossPercent === undefined || sample.packetLossPercent < 2
  const healthyFps = sample.fps === undefined || sample.fps >= 24 ||
    (sample.captureFps !== undefined && sample.captureFps < 15)
  if (cleanLoss && healthyFps && (previous.capHeight < 1080 || previous.bitrateRatio < 1)) {
    const goodSamples = previous.goodSamples + 1
    if (goodSamples < 10) {
      return { state: { ...previous, badSamples: 0, goodSamples }, changed: false }
    }
    const nextCap: AdaptiveScreenCap = previous.capHeight === 540 ? 720 : 1080
    const nextRatio = Math.min(1, Number((previous.bitrateRatio + 0.25).toFixed(2)))
    return {
      state: { capHeight: nextCap, bitrateRatio: nextRatio, badSamples: 0, goodSamples: 0 },
      changed: true,
    }
  }
  if (previous.badSamples !== 0 || previous.goodSamples !== 0) {
    return { state: { ...previous, badSamples: 0, goodSamples: 0 }, changed: false }
  }
  return { state: previous, changed: false }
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

export function screenScale(
  track: MediaStreamTrack | null | undefined,
  resolution: ScreenResolution,
  adaptiveCapHeight?: AdaptiveScreenCap,
) {
  const source = track?.getSettings?.()
  if (!source?.width || !source?.height) return 1
  const fixed = screenTargetSize(resolution)
  const cap = adaptiveCapHeight ?? 1080
  const target = fixed ?? { width: Math.round(cap * 16 / 9), height: cap }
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
  adaptive?: { capHeight?: AdaptiveScreenCap; bitrateRatio?: number },
) {
  const screenFps = screenTargetFps(settings)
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
  const adaptiveRatio = role === 'screen' && settings.screenResolution === 'auto' ? (adaptive?.bitrateRatio ?? 1) : 1
  const maxBitrate = role === 'screen'
    ? Math.max(750_000, Math.round(settings.screenBitrate * adaptiveRatio))
    : throttledCamera && cap
      ? Math.min(settings.cameraBitrate, cap)
      : settings.cameraBitrate
  const scale = role === 'screen'
    ? screenScale(sender.track, settings.screenResolution, settings.screenResolution === 'auto' ? adaptive?.capHeight : undefined)
    : 1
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
    ? 'balanced'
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
