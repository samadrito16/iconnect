import { cameraRids, type CameraRid } from './sfuProtocol'
import {
  DEFAULT_SETTINGS, presentingCameraCap, presentingCameraMaxHeight, screenTargetSize, type CallSettings,
  type PresentingCameraHeight, type ScreenPriority, type ScreenResolution, type VideoCodecPreference,
} from '../settings'

export const PRESENTING_CAMERA_BITRATE = 700_000
export const PRESENTING_CAMERA_FPS = 30
export const PRESENTING_CAMERA_HEIGHT = 360
export const VOICE_AUDIO_BITRATE = 48_000
export const MUSIC_AUDIO_BITRATE = 128_000
export const CAMERA_CODECS = ['video/H264', 'video/VP9', 'video/VP8', 'video/AV1'] as const
export const SCREEN_CODECS = ['video/VP9', 'video/AV1', 'video/H264', 'video/VP8'] as const
export const AV1_CODECS = ['video/AV1', 'video/VP9', 'video/H264', 'video/VP8'] as const
const HELPER_CODECS = new Set(['video/rtx', 'video/red', 'video/ulpfec', 'video/flexfec-03'])

export function codecPreferenceFor(
  codec: VideoCodecPreference,
  role: 'camera' | 'screen' = 'camera',
  priority: ScreenPriority = 'balanced',
) {
  if (codec === 'VP9') return SCREEN_CODECS
  if (codec === 'AV1') return AV1_CODECS
  if (codec === 'auto' && role === 'screen' && priority === 'text') return SCREEN_CODECS
  return CAMERA_CODECS
}

export const screenTargetFps = (settings: CallSettings) =>
  settings.screenFps === 'auto' ? (settings.screenPriority === 'text' ? 30 : 60) : settings.screenFps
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

/** Switch screen share to H.264 after 3 consecutive CPU-limited or low-FPS samples when not on H.264. */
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

export type ScreenStallState = { since?: number; bytes?: number }

/** Flag a stalled screen receiver only after 10s of mute with no inbound byte progress. */
export function nextScreenStall(
  previous: ScreenStallState,
  muted: boolean,
  bytesReceived: number | undefined,
  now: number,
): { state: ScreenStallState; stalled: boolean } {
  if (!muted) return { state: {}, stalled: false }
  if (previous.since === undefined) {
    return { state: { since: now, bytes: bytesReceived }, stalled: false }
  }
  if (bytesReceived !== undefined) {
    if (previous.bytes === undefined) {
      if (bytesReceived > 0) return { state: { since: now, bytes: bytesReceived }, stalled: false }
      return { state: { since: previous.since, bytes: 0 }, stalled: now - previous.since >= 10_000 }
    }
    if (bytesReceived > previous.bytes) {
      return { state: { since: now, bytes: bytesReceived }, stalled: false }
    }
  }
  return { state: previous, stalled: now - previous.since >= 10_000 }
}

export function presentingCameraScale(
  track?: MediaStreamTrack | null,
  targetHeight: PresentingCameraHeight | number = PRESENTING_CAMERA_HEIGHT,
) {
  const resolved = typeof targetHeight === 'number' ? targetHeight : presentingCameraMaxHeight(targetHeight)
  if (resolved === undefined) return 1
  const settings = track?.getSettings?.()
  if (!settings?.width || !settings?.height) return 1
  return Math.max(1, Math.min(settings.width, settings.height) / resolved)
}

export function screenScale(
  track: MediaStreamTrack | null | undefined,
  resolution: ScreenResolution,
  priority: ScreenPriority = 'balanced',
) {
  const effective = resolution === 'auto' && priority === 'text' ? '1440p' : resolution
  const target = screenTargetSize(effective)
  const source = track?.getSettings?.()
  if (!target || !source?.width || !source?.height) return 1
  const portrait = source.height > source.width
  const width = portrait ? target.height : target.width
  const height = portrait ? target.width : target.height
  return Math.max(1, source.width / width, source.height / height)
}

function cameraBitrateCap(settings: CallSettings, presenting: boolean) {
  const presentingCap = presenting ? presentingCameraCap(settings.presentingCameraHeight) : undefined
  return Math.min(settings.cameraBitrate, presentingCap ?? settings.cameraBitrate)
}

export function videoBitrates(settings: CallSettings, viewerCount: number, presenting: boolean) {
  const viewers = Math.max(1, viewerCount)
  return {
    camera: Math.floor(cameraBitrateCap(settings, presenting) / viewers),
    screen: Math.floor(settings.screenBitrate / viewers),
  }
}

export function cameraEncodings(
  settings: CallSettings,
  presenting: boolean,
  track: MediaStreamTrack | null,
  simulcast: boolean,
  demandedRid: CameraRid = 'a',
  pinned = false,
): RTCRtpEncodingParameters[] {
  const budget = cameraBitrateCap(settings, presenting)
  const presentingHeight = presenting ? presentingCameraMaxHeight(settings.presentingCameraHeight) : undefined
  const configuredHeight = Number.parseInt(settings.cameraResolution, 10)
  // Stream 1080p only when a viewer explicitly pins this camera; cap unpinned streams at 720p max.
  const maxHeight = pinned ? configuredHeight : Math.min(configuredHeight, 720)
  const topHeight = Math.min(maxHeight, presentingHeight ?? Infinity)
  const mediumHeight = topHeight > 480 ? 480 : topHeight > 360 ? 360 : 240
  const lowHeight = topHeight > 360 ? 360 : 240
  const heights = [topHeight, mediumHeight, lowHeight]
  const medium = Math.min(900_000, Math.round(budget * 0.22))
  const low = Math.min(350_000, Math.round(budget * 0.09))
  const rates = simulcast ? [budget - medium - low, medium, low] : [budget]
  const demandedIndex = cameraRids.indexOf(demandedRid)
  return rates.map((maxBitrate, index) => ({
    ...(simulcast ? { rid: cameraRids[index], active: index >= demandedIndex } : {}),
    maxBitrate,
    scaleResolutionDownBy: presentingCameraScale(track, heights[index]),
    maxFramerate: index === 0 ? settings.cameraFps : index === 1 ? Math.min(settings.cameraFps, 30) : Math.min(settings.cameraFps, 24),
  }))
}

export async function tuneSfuCamera(
  sender: RTCRtpSender,
  settings: CallSettings,
  presenting: boolean,
  demandedRid: CameraRid = 'a',
  pinned = false,
) {
  const parameters = sender.getParameters()
  if (!parameters.encodings?.length) return
  const hasSimulcast = parameters.encodings.some(encoding => encoding.rid)
  const layers = cameraEncodings(settings, presenting, sender.track, hasSimulcast, demandedRid, pinned)
  for (const encoding of parameters.encodings) {
    const layer = layers.find(candidate => candidate.rid === encoding.rid) ?? layers[0]
    encoding.maxBitrate = layer.maxBitrate
    encoding.scaleResolutionDownBy = layer.scaleResolutionDownBy
    encoding.maxFramerate = layer.maxFramerate
    if (hasSimulcast) encoding.active = layer.active ?? true
    encoding.priority = encoding.rid === 'a' && demandedRid === 'a' ? (pinned ? 'high' : 'medium') : 'low'
  }
  parameters.degradationPreference = 'balanced'
  await sender.setParameters(parameters)
}

export async function tuneSender(
  sender: RTCRtpSender,
  role: 'camera' | 'screen' | 'mic',
  presenting = false,
  settings: CallSettings = DEFAULT_SETTINGS,
  screenFps: number = screenTargetFps(settings),
  videoBitrate?: number,
  videoScale?: number,
) {
  const parameters = sender.getParameters()
  if (!parameters.encodings?.length) return
  if (role === 'mic') {
    const maxBitrate = settings.audioQuality === 'music' ? MUSIC_AUDIO_BITRATE : VOICE_AUDIO_BITRATE
    for (const encoding of parameters.encodings) {
      encoding.maxBitrate = maxBitrate
      encoding.priority = 'high'
    }
    try { await sender.setParameters(parameters) } catch { /* Audio bitrate/priority caps are optional. */ }
    return
  }
  const resolvedPresentingHeight = presenting ? presentingCameraMaxHeight(settings.presentingCameraHeight) : undefined
  const throttledCamera = role === 'camera' && resolvedPresentingHeight !== undefined
  const maxBitrate = videoBitrate ?? (role === 'screen' ? settings.screenBitrate : cameraBitrateCap(settings, presenting))
  const scale = role === 'screen' ? screenScale(sender.track, settings.screenResolution, settings.screenPriority) : (videoScale ?? 1)
  for (const encoding of parameters.encodings) {
    encoding.maxBitrate = maxBitrate
    encoding.priority = role === 'screen' ? 'high' : 'low'
    if (role === 'screen') {
      encoding.maxFramerate = screenFps
      if (scale > 1 || encoding.scaleResolutionDownBy !== undefined) encoding.scaleResolutionDownBy = scale
    } else if (throttledCamera || (videoScale !== undefined && videoScale > 1)) {
      encoding.maxFramerate = PRESENTING_CAMERA_FPS
      encoding.scaleResolutionDownBy = videoScale ?? presentingCameraScale(sender.track, resolvedPresentingHeight)
    } else {
      delete encoding.maxFramerate
      if (encoding.scaleResolutionDownBy !== undefined) encoding.scaleResolutionDownBy = 1
    }
  }
  parameters.degradationPreference = role === 'screen'
    ? settings.screenPriority === 'balanced'
      ? 'balanced'
      : settings.screenPriority === 'motion' ? 'maintain-framerate' : 'maintain-resolution'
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
