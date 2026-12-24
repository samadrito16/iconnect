import { DEFAULT_SETTINGS, screenTargetSize, type CallSettings, type CameraResolution, type FpsLimit, type ScreenResolution } from '../settings'

const cameraSizes: Record<CameraResolution, { width: number; height: number }> = {
  '480p': { width: 854, height: 480 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
}

function fpsConstraint(fps: FpsLimit) {
  return fps === 'auto' ? { ideal: 30, max: 60 } : { ideal: fps, max: fps }
}

export function cameraConstraintsFor(settings: CallSettings = DEFAULT_SETTINGS): MediaTrackConstraints {
  const { width, height } = cameraSizes[settings.cameraResolution]
  return { width: { ideal: width }, height: { ideal: height }, frameRate: fpsConstraint(settings.cameraFps) }
}

export function micConstraintsFor(settings: CallSettings = DEFAULT_SETTINGS): MediaTrackConstraints {
  return {
    echoCancellation: settings.echoCancellation,
    noiseSuppression: settings.noiseSuppression,
    autoGainControl: settings.autoGainControl,
  }
}

export const cameraConstraints: MediaTrackConstraints = cameraConstraintsFor(DEFAULT_SETTINGS)
export const micConstraints: MediaTrackConstraints = micConstraintsFor(DEFAULT_SETTINGS)

export function captureInput(kind: 'video' | 'audio', deviceId?: string, settings: CallSettings = DEFAULT_SETTINGS) {
  const options = kind === 'video' ? cameraConstraintsFor(settings) : micConstraintsFor(settings)
  return navigator.mediaDevices.getUserMedia({
    [kind]: { ...options, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
  })
}

export function applyScreenContentHint(track: MediaStreamTrack) {
  if (!('contentHint' in track)) return
  try { track.contentHint = '' } catch { /* Optional hint. */ }
}

export type ScreenEnvironment = {
  platform?: string
  userAgent?: string
  userAgentPlatform?: string
  width?: number
  height?: number
}

function even(value: number) {
  return Math.max(2, Math.round(value / 2) * 2)
}

export function screenTargetDimensions(
  env?: ScreenEnvironment,
  resolution: ScreenResolution = DEFAULT_SETTINGS.screenResolution,
) {
  const fixed = screenTargetSize(resolution)
  if (fixed) return fixed
  const width = env?.width ?? (typeof window !== 'undefined' ? window.screen?.width : undefined)
  const height = env?.height ?? (typeof window !== 'undefined' ? window.screen?.height : undefined)
  if (!width || !height || width <= 0 || height <= 0) return { width: 1920, height: 1080 }
  if (height > width) {
    const aspect = height / width
    return { width: 1080, height: Math.min(1920, even(1080 * aspect)) }
  }
  const aspect = width / height
  if (aspect > 16 / 9) {
    return { width: 1920, height: even(1920 / aspect) }
  }
  return { width: even(1080 * aspect), height: 1080 }
}

/** Bound screen capture to at most 1080p (or 720p) so mobile links are not flooded with 2K/4K frames. */
export function screenConstraints(env?: ScreenEnvironment, settings: CallSettings = DEFAULT_SETTINGS): MediaTrackConstraints {
  const frameRate = settings.screenFps === 'auto' ? { ideal: 60, max: 60 } : fpsConstraint(settings.screenFps)
  const { width, height } = screenTargetDimensions(env, settings.screenResolution)
  return { width: { ideal: width, max: width }, height: { ideal: height, max: height }, frameRate }
}

export async function captureScreen(settings: CallSettings = DEFAULT_SETTINGS) {
  const options: DisplayMediaStreamOptions & { systemAudio: 'include' } = {
    video: screenConstraints(undefined, settings),
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
    systemAudio: 'include',
  }
  const stream = await navigator.mediaDevices.getDisplayMedia(options)
  const [video] = stream.getVideoTracks()
  if (video) applyScreenContentHint(video)
  const [audio] = stream.getAudioTracks()
  if (audio && 'contentHint' in audio) audio.contentHint = 'music'
  return stream
}

export function applyTrackConstraints(
  stream: MediaStream | undefined,
  settings: CallSettings,
  kind: 'camera' | 'mic' | 'screen',
) {
  if (!stream) return Promise.resolve(true)
  const tracks = kind === 'mic' ? stream.getAudioTracks() : stream.getVideoTracks()
  const constraints = kind === 'mic'
    ? micConstraintsFor(settings)
    : kind === 'camera'
      ? cameraConstraintsFor(settings)
      : screenConstraints(undefined, settings)
  return Promise.all(tracks.filter(track => track.readyState === 'live').map(async track => {
    if (kind === 'screen') applyScreenContentHint(track)
    if (typeof track.applyConstraints !== 'function') return false
    try { await track.applyConstraints(constraints); return true } catch { return false }
  })).then(results => results.every(Boolean))
}

export const stopTracks = (stream?: MediaStream) => stream?.getTracks().forEach(track => track.stop())

export function deviceError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return 'Access was declined. Check your browser permissions and try again.'
    if (error.name === 'NotFoundError') return 'The selected device is unavailable.'
    if (error.name === 'NotReadableError') return 'The device may be in use by another app.'
  }
  return 'The browser couldn’t start capture. Check your device and try again.'
}
