import { DEFAULT_SETTINGS, type CallSettings, type CameraResolution, type FpsLimit, type ScreenResolution } from '../settings'

const cameraSizes: Record<CameraResolution, { width: number; height: number }> = {
  '480p': { width: 854, height: 480 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
}

const screenSizes: Record<Exclude<ScreenResolution, 'auto' | 'native'>, { width: number; height: number }> = {
  '1080p': { width: 1920, height: 1080 },
  '1440p': { width: 2560, height: 1440 },
  macbook: { width: 2560, height: 1600 },
  '4k': { width: 3840, height: 2160 },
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

export const standardScreenConstraints: MediaTrackConstraints = {
  width: { ideal: 2560 }, height: { ideal: 1440 }, frameRate: { ideal: 60, max: 60 },
}
export const macbookScreenConstraints: MediaTrackConstraints = {
  width: { ideal: 2560 }, height: { ideal: 1600 }, frameRate: { ideal: 60, max: 60 },
}

export function screenContentHint(settings: CallSettings): 'motion' | 'text' {
  return settings.screenPriority === 'motion' ? 'motion' : 'text'
}

export function applyScreenContentHint(track: MediaStreamTrack, settings: CallSettings) {
  if (!('contentHint' in track)) return
  try { track.contentHint = screenContentHint(settings) }
  catch {
    try { track.contentHint = settings.screenPriority === 'text' ? 'detail' : 'motion' } catch { /* Optional hint. */ }
  }
}

export type ScreenEnvironment = {
  platform?: string
  userAgent?: string
  userAgentPlatform?: string
  width?: number
  height?: number
}

function isMacOS(env: ScreenEnvironment) {
  if (env.userAgentPlatform) return /mac/i.test(env.userAgentPlatform)
  if (env.platform) return /^mac/i.test(env.platform)
  return Boolean(env.userAgent && /macintosh|mac os x/i.test(env.userAgent) && !/iphone|ipad|ipod/i.test(env.userAgent))
}

/** Pick 16:10 MacBook capture bounds on macOS non-16:9 displays, or 2K QHD otherwise. */
export function screenConstraints(env?: ScreenEnvironment, settings: CallSettings = DEFAULT_SETTINGS): MediaTrackConstraints {
  const frameRate = settings.screenFps === 'auto' ? { ideal: 60, max: 60 } : fpsConstraint(settings.screenFps)
  if (settings.screenResolution === 'native') {
    return { frameRate, resizeMode: { ideal: 'none' } } as MediaTrackConstraints & { resizeMode: { ideal: 'none' } }
  }
  if (settings.screenResolution !== 'auto') {
    const { width, height } = screenSizes[settings.screenResolution]
    return { width: { ideal: width }, height: { ideal: height }, frameRate }
  }
  const current: ScreenEnvironment = env ?? {
    platform: typeof navigator !== 'undefined' ? navigator.platform : undefined,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
    userAgentPlatform: typeof navigator !== 'undefined'
      ? (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform
      : undefined,
    width: typeof window !== 'undefined' ? window.screen?.width : undefined,
    height: typeof window !== 'undefined' ? window.screen?.height : undefined,
  }
  const { width, height } = current
  const aspect = width && height ? Math.max(width, height) / Math.min(width, height) : undefined
  const macbook = isMacOS(current) && aspect !== undefined && aspect <= 1.65
  const base = macbook ? macbookScreenConstraints : standardScreenConstraints
  return settings.screenFps === 'auto' ? base : { ...base, frameRate }
}

export async function captureScreen(settings: CallSettings = DEFAULT_SETTINGS) {
  const options: DisplayMediaStreamOptions & { systemAudio: 'include' } = {
    video: screenConstraints(undefined, settings),
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
    systemAudio: 'include',
  }
  const stream = await navigator.mediaDevices.getDisplayMedia(options)
  const [video] = stream.getVideoTracks()
  if (video) applyScreenContentHint(video, settings)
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
    if (kind === 'screen') applyScreenContentHint(track, settings)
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
