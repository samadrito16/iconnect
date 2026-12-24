import {
  DEFAULT_SETTINGS, presentingCameraCap, screenTargetSize, type AudioQuality, type CallSettings,
  type PresentingCameraHeight, type ScreenResolution, type VideoCodecPreference,
} from '../settings'
import { SCREEN_AUDIO_BITRATE } from './screenAudio'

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

export function audioBitrateCaps(availableMbps?: number, quality: AudioQuality = 'voice') {
  const defaultMic = quality === 'music' ? MUSIC_AUDIO_BITRATE : VOICE_AUDIO_BITRATE
  if (availableMbps === undefined || availableMbps >= 1.5) {
    return { mic: defaultMic, screenAudio: SCREEN_AUDIO_BITRATE }
  }
  if (availableMbps >= 0.8) {
    return { mic: Math.min(defaultMic, 32_000), screenAudio: 64_000 }
  }
  return { mic: Math.min(defaultMic, 24_000), screenAudio: 32_000 }
}

export type AdaptiveScreenCap = 1440 | 1080 | 720 | 540 | 360
export type AdaptiveScreenState = {
  capHeight: AdaptiveScreenCap
  maxBitrate?: number
  maxFps?: number
  badSamples: number
  goodSamples: number
}
export const initialAdaptiveScreen = (): AdaptiveScreenState => ({
  capHeight: 1440, badSamples: 0, goodSamples: 0,
})

function tierForBudget(budgetBps: number, targetFps: number): { capHeight: AdaptiveScreenCap; maxFps: number } {
  if (budgetBps < 280_000) return { capHeight: 360, maxFps: Math.min(targetFps, 15) }
  if (budgetBps < 550_000) return { capHeight: 540, maxFps: Math.min(targetFps, 15) }
  if (budgetBps < 1_500_000) return { capHeight: 720, maxFps: Math.min(targetFps, 30) }
  if (budgetBps < 5_000_000) return { capHeight: 1080, maxFps: targetFps }
  return { capHeight: 1440, maxFps: targetFps }
}

// Compare encoded FPS with what the current cap can actually deliver. A flat
// 15 fps threshold would mark a 12 fps cap as permanently unhealthy and keep
// ratcheting bitrate/resolution down without ever recovering.
function fpsBaseline(currentFps: number) {
  return Math.min(15, currentFps * 0.75)
}

function stepDownCap(cap: AdaptiveScreenCap): AdaptiveScreenCap {
  if (cap === 1440) return 1080
  if (cap === 1080) return 720
  if (cap === 720) return 540
  return 360
}

function stepUpCap(cap: AdaptiveScreenCap): AdaptiveScreenCap {
  if (cap === 360) return 540
  if (cap === 540) return 720
  if (cap === 720) return 1080
  return 1440
}

export function nextAdaptiveScreenCap(
  previous: AdaptiveScreenState,
  sample: {
    configuredBitrate: number
    targetFps: number
    availableMbps?: number
    route?: 'Direct' | 'Relay'
    rtt?: number
    packetLossPercent?: number
    fps?: number
    captureFps?: number
    hasScreenAudio?: boolean
    hasMic?: boolean
  },
): { state: AdaptiveScreenState; changed: boolean } {
  const { configuredBitrate, targetFps, availableMbps, route, rtt, packetLossPercent, fps, captureFps } = sample
  const currentMax = previous.maxBitrate ?? configuredBitrate
  const currentFps = previous.maxFps ?? targetFps
  const fpsFloor = fpsBaseline(currentFps)

  let bweCeiling: number | undefined
  if (availableMbps !== undefined) {
    const audio = audioBitrateCaps(availableMbps)
    const reserve = (sample.hasScreenAudio ? audio.screenAudio : 0) + (sample.hasMic ? audio.mic : 0)
    const conservative = route === 'Relay' || (rtt !== undefined && rtt > 250)
    const headroom = conservative ? 0.65 : 0.85
    bweCeiling = Math.min(configuredBitrate, Math.max(90_000, Math.round(availableMbps * 1_000_000 * headroom - reserve)))
  } else if (route === 'Relay') {
    bweCeiling = Math.min(configuredBitrate, 1_500_000)
  }

  const highLoss = packetLossPercent !== undefined && packetLossPercent >= 5
  const lowFps = captureFps !== undefined && captureFps >= 15 && fps !== undefined && fps < fpsFloor
  const severeBweDrop = bweCeiling !== undefined && bweCeiling < currentMax * 0.5
  const bweTight = bweCeiling !== undefined && bweCeiling < currentMax * 0.8

  if (highLoss || lowFps || severeBweDrop || bweTight) {
    const badSamples = previous.badSamples + 1
    if (!severeBweDrop && badSamples < 2) {
      return { state: { ...previous, badSamples, goodSamples: 0 }, changed: false }
    }
    // Never grow during a bad sample, and do not cut bitrate just because the
    // encoder could not keep up: low FPS is addressed by lowering resolution.
    let nextBitrate = bweCeiling !== undefined ? Math.min(currentMax, bweCeiling) : currentMax
    if (highLoss) {
      nextBitrate = Math.min(nextBitrate, Math.max(90_000, Math.round(currentMax * 0.7)))
    }
    const bweTier = bweCeiling !== undefined ? tierForBudget(nextBitrate, targetFps) : undefined
    const lossCap = (highLoss || lowFps) ? stepDownCap(previous.capHeight) : previous.capHeight
    const nextCap: AdaptiveScreenCap = bweTier && bweTier.capHeight < lossCap ? bweTier.capHeight : lossCap
    const nextFps = bweTier
      ? Math.min(currentFps, bweTier.maxFps)
      : nextCap <= 360 ? Math.min(currentFps, 15) : nextCap <= 720 ? Math.min(currentFps, 30) : currentFps
    const bitrateDelta = Math.abs(nextBitrate - currentMax) / Math.max(1, currentMax)
    const changed = nextCap !== previous.capHeight || nextFps !== currentFps || bitrateDelta >= 0.2
    return {
      state: {
        capHeight: nextCap,
        maxBitrate: changed ? nextBitrate : previous.maxBitrate,
        maxFps: nextFps,
        badSamples: 0,
        goodSamples: 0,
      },
      changed,
    }
  }

  const cleanLoss = packetLossPercent === undefined || packetLossPercent < 2
  const healthyFps = fps === undefined || fps >= fpsFloor || (captureFps !== undefined && captureFps < 15)
  const canGrowBitrate = currentMax < configuredBitrate && (bweCeiling === undefined || bweCeiling > currentMax * 1.3)
  const bweTarget = bweCeiling !== undefined ? tierForBudget(bweCeiling, targetFps) : { capHeight: 1440 as AdaptiveScreenCap, maxFps: targetFps }
  const canGrowTier = previous.capHeight < bweTarget.capHeight || currentFps < bweTarget.maxFps

  if (cleanLoss && healthyFps && (canGrowBitrate || canGrowTier)) {
    const goodSamples = previous.goodSamples + 1
    if (goodSamples < 4) {
      return { state: { ...previous, badSamples: 0, goodSamples }, changed: false }
    }
    const nextCap = previous.capHeight < bweTarget.capHeight ? stepUpCap(previous.capHeight) : previous.capHeight
    const nextFps = Math.min(bweTarget.maxFps, currentFps < 15 ? 15 : currentFps < 30 ? 30 : targetFps)
    // maxBitrate is only a ceiling; WebRTC's congestion control still paces
    // the actual send rate, so restore the ceiling once the path is healthy.
    const grownBitrate = Math.min(configuredBitrate, bweCeiling ?? configuredBitrate)
    const changed = nextCap !== previous.capHeight || nextFps !== currentFps || grownBitrate > currentMax
    return {
      state: {
        capHeight: nextCap,
        maxBitrate: grownBitrate,
        maxFps: nextFps,
        badSamples: 0,
        goodSamples: 0,
      },
      changed,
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
  if (resolution === 'native') return 1
  const source = track?.getSettings?.()
  if (!source?.width || !source?.height) return 1
  const fixed = screenTargetSize(resolution)
  const cap = adaptiveCapHeight ?? 1440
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
  adaptive?: { capHeight?: AdaptiveScreenCap; maxBitrate?: number; maxFps?: number; micBitrate?: number },
) {
  const screenFps = adaptive?.maxFps !== undefined ? Math.min(screenTargetFps(settings), adaptive.maxFps) : screenTargetFps(settings)
  const parameters = sender.getParameters()
  if (!parameters.encodings?.length) return
  if (role === 'mic') {
    const maxBitrate = adaptive?.micBitrate ?? (settings.audioQuality === 'music' ? MUSIC_AUDIO_BITRATE : VOICE_AUDIO_BITRATE)
    for (const encoding of parameters.encodings) encoding.maxBitrate = maxBitrate
    try { await sender.setParameters(parameters) } catch { /* Audio bitrate caps are optional. */ }
    return
  }
  const throttledCamera = role === 'camera' && presenting && settings.presentingCameraHeight !== 'full'
  const cap = presentingCameraCap(settings.presentingCameraHeight)
  const maxBitrate = role === 'screen'
    ? (adaptive?.maxBitrate !== undefined ? Math.max(90_000, Math.min(settings.screenBitrate, adaptive.maxBitrate)) : settings.screenBitrate)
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
  parameters.degradationPreference = role === 'screen' || throttledCamera
    ? 'maintain-resolution'
    : 'balanced'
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
