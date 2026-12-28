import { CAMERA_BACKGROUND_IDS, type CameraBackgroundId } from './media/backgrounds'

export type ScreenResolution = 'auto' | 'native' | '720p' | '1080p' | '1440p' | 'macbook' | '4k'
export type CameraResolution = '480p' | '720p' | '1080p'
export type PresentingCameraHeight = 'auto' | 360 | 480 | 720 | 'full'
export type CameraFps = 30 | 60
export type ScreenFps = 'auto' | CameraFps
export type VideoCodecPreference = 'auto' | 'H264' | 'VP9' | 'AV1'
export type AudioQuality = 'voice' | 'music'
export type ScreenPriority = 'balanced' | 'text' | 'motion'
export type AppTheme = 'ice-blue' | 'warm'

export type CallSettings = {
  theme: AppTheme
  screenResolution: ScreenResolution
  screenFps: ScreenFps
  screenPriority: ScreenPriority
  screenBitrate: 3_500_000 | 6_000_000 | 10_000_000 | 15_000_000 | 20_000_000 | 30_000_000
  cameraResolution: CameraResolution
  cameraFps: CameraFps
  cameraBitrate: 1_000_000 | 2_500_000 | 5_000_000 | 10_000_000
  cameraBackground: CameraBackgroundId
  presentingCameraHeight: PresentingCameraHeight
  videoCodec: VideoCodecPreference
  echoCancellation: boolean
  noiseSuppression: boolean
  autoGainControl: boolean
  audioQuality: AudioQuality
  showStats: boolean
}

export const DEFAULT_SETTINGS: CallSettings = {
  theme: 'ice-blue',
  screenResolution: 'auto',
  screenFps: 'auto',
  screenPriority: 'balanced',
  screenBitrate: 15_000_000,
  cameraResolution: '1080p',
  cameraFps: 30,
  cameraBitrate: 5_000_000,
  cameraBackground: 'none',
  presentingCameraHeight: 'auto',
  videoCodec: 'auto',
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  audioQuality: 'voice',
  showStats: false,
}

export const SETTINGS_STORAGE_KEY = 'iconnect.settings.v2'
const LEGACY_SETTINGS_STORAGE_KEY = 'iconnect.settings.v1'

const screenResolutions: readonly ScreenResolution[] = ['auto', 'native', '720p', '1080p', '1440p', 'macbook', '4k']
const screenSizes = {
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
  '1440p': { width: 2560, height: 1440 },
  macbook: { width: 2560, height: 1600 },
  '4k': { width: 3840, height: 2160 },
} as const

export function screenTargetSize(resolution: ScreenResolution) {
  if (resolution === 'native') return undefined
  return resolution === 'auto' ? screenSizes['1080p'] : screenSizes[resolution]
}
const cameraResolutions: readonly CameraResolution[] = ['480p', '720p', '1080p']
const presentingHeights: readonly PresentingCameraHeight[] = ['auto', 360, 480, 720, 'full']
const cameraFrameRates = [30, 60] as const
const screenFrameRates = ['auto', ...cameraFrameRates] as const
const screenBitrates = [3_500_000, 6_000_000, 10_000_000, 15_000_000, 20_000_000, 30_000_000] as const
const cameraBitrates = [1_000_000, 2_500_000, 5_000_000, 10_000_000] as const
const videoCodecs: readonly VideoCodecPreference[] = ['auto', 'H264', 'VP9', 'AV1']
const audioQualities: readonly AudioQuality[] = ['voice', 'music']
const themes: readonly AppTheme[] = ['ice-blue', 'warm']
const themeMetaColors: Record<AppTheme, string> = {
  'ice-blue': '#dff0fc',
  warm: '#f8e3cf',
}

/** Sync the document theme attribute and browser theme-color metadata. */
export function applyTheme(theme: AppTheme) {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.theme = theme
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeMetaColors[theme])
}

function pick<T>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

export function sanitizeSettings(raw: unknown): CallSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS }
  const input = raw as Record<string, unknown>
  return {
    theme: pick(input.theme, themes, DEFAULT_SETTINGS.theme),
    screenResolution: pick(input.screenResolution, screenResolutions, DEFAULT_SETTINGS.screenResolution),
    screenFps: pick(input.screenFps === 15 ? 30 : input.screenFps, screenFrameRates, DEFAULT_SETTINGS.screenFps),
    screenPriority: pick(input.screenPriority, ['balanced', 'text', 'motion'] as const, DEFAULT_SETTINGS.screenPriority),
    screenBitrate: pick(input.screenBitrate, screenBitrates, DEFAULT_SETTINGS.screenBitrate),
    cameraResolution: pick(input.cameraResolution, cameraResolutions, DEFAULT_SETTINGS.cameraResolution),
    cameraFps: pick(input.cameraFps, cameraFrameRates, DEFAULT_SETTINGS.cameraFps),
    cameraBitrate: pick(input.cameraBitrate, cameraBitrates, DEFAULT_SETTINGS.cameraBitrate),
    cameraBackground: pick(input.cameraBackground, CAMERA_BACKGROUND_IDS, DEFAULT_SETTINGS.cameraBackground),
    presentingCameraHeight: pick(input.presentingCameraHeight, presentingHeights, DEFAULT_SETTINGS.presentingCameraHeight),
    videoCodec: pick(input.videoCodec, videoCodecs, DEFAULT_SETTINGS.videoCodec),
    echoCancellation: bool(input.echoCancellation, DEFAULT_SETTINGS.echoCancellation),
    noiseSuppression: bool(input.noiseSuppression, DEFAULT_SETTINGS.noiseSuppression),
    autoGainControl: bool(input.autoGainControl, DEFAULT_SETTINGS.autoGainControl),
    audioQuality: pick(input.audioQuality, audioQualities, DEFAULT_SETTINGS.audioQuality),
    showStats: bool(input.showStats, DEFAULT_SETTINGS.showStats),
  }
}

export function loadSettings(storage?: Pick<Storage, 'getItem'>): CallSettings {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  if (!target) return { ...DEFAULT_SETTINGS }
  try {
    const saved = target.getItem(SETTINGS_STORAGE_KEY)
    if (saved) return sanitizeSettings(JSON.parse(saved))
    const legacy = target.getItem(LEGACY_SETTINGS_STORAGE_KEY)
    if (!legacy) return { ...DEFAULT_SETTINGS }
    // Preserve camera and audio choices from v1 while adopting v2's smoother screen defaults.
    const migrated = sanitizeSettings(JSON.parse(legacy))
    return {
      ...migrated,
      screenResolution: DEFAULT_SETTINGS.screenResolution,
      screenPriority: DEFAULT_SETTINGS.screenPriority,
      videoCodec: DEFAULT_SETTINGS.videoCodec,
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(settings: CallSettings, storage?: Pick<Storage, 'setItem'>) {
  const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined)
  if (!target) return
  try {
    target.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // Ignore storage quota or private-browsing errors.
  }
}

const presentingBitrateCaps: Record<360 | 480 | 720, number> = {
  360: 700_000,
  480: 1_000_000,
  720: 2_000_000,
}

export function presentingCameraMaxHeight(height: PresentingCameraHeight): 360 | 480 | 720 | undefined {
  if (height === 'full') return undefined
  return height === 'auto' ? 360 : height
}

export function presentingCameraCap(height: PresentingCameraHeight): number | undefined {
  const resolved = presentingCameraMaxHeight(height)
  return resolved === undefined ? undefined : presentingBitrateCaps[resolved]
}
