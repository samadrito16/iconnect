import { useEffect, useId, useRef } from 'react'
import { RotateCcw, X } from 'lucide-react'
import {
  DEFAULT_SETTINGS, type AudioQuality, type CallSettings, type CameraResolution,
  type FpsLimit, type PresentingCameraHeight, type ScreenPriority, type ScreenResolution, type VideoCodecPreference,
} from '../settings'

type Option<T extends string | number> = { value: T; label: string }

const screenResolutionOptions: Option<ScreenResolution>[] = [
  { value: 'auto', label: 'Auto (1080p max)' },
  { value: 'native', label: 'Native (source size)' },
  { value: '720p', label: '720p (1280 × 720)' },
  { value: '1080p', label: '1080p (1920 × 1080)' },
  { value: '1440p', label: '1440p (2560 × 1440)' },
  { value: 'macbook', label: 'MacBook (2560 × 1600)' },
  { value: '4k', label: '4K (3840 × 2160)' },
]

const fpsOptions: Option<FpsLimit>[] = [
  { value: 'auto', label: 'Auto (30–60 fps)' },
  { value: 15, label: '15 fps' },
  { value: 30, label: '30 fps' },
  { value: 60, label: '60 fps' },
]

const screenFpsOptions: Option<FpsLimit>[] = [
  { value: 'auto', label: 'Auto (target 60 fps)' },
  ...fpsOptions.filter(option => option.value !== 'auto'),
]

const screenPriorityOptions: Option<ScreenPriority>[] = [
  { value: 'balanced', label: 'Balanced (Recommended)' },
  { value: 'text', label: 'Text clarity (Prioritize sharpness)' },
  { value: 'motion', label: 'Motion (Higher frame rate)' },
]

const screenBitrateOptions: Option<CallSettings['screenBitrate']>[] = [
  { value: 3_500_000, label: '3.5 Mbps' },
  { value: 6_000_000, label: '6 Mbps' },
  { value: 10_000_000, label: '10 Mbps' },
  { value: 15_000_000, label: '15 Mbps' },
  { value: 20_000_000, label: '20 Mbps (Default)' },
  { value: 30_000_000, label: '30 Mbps' },
]

const cameraResolutionOptions: Option<CameraResolution>[] = [
  { value: '1080p', label: '1080p (Full HD)' },
  { value: '720p', label: '720p (HD)' },
  { value: '480p', label: '480p (Low bandwidth)' },
]

const cameraBitrateOptions: Option<CallSettings['cameraBitrate']>[] = [
  { value: 1_000_000, label: '1 Mbps' },
  { value: 2_500_000, label: '2.5 Mbps' },
  { value: 5_000_000, label: '5 Mbps (Default)' },
  { value: 10_000_000, label: '10 Mbps' },
]

const presentingCameraOptions: Option<PresentingCameraHeight>[] = [
  { value: 480, label: '480p (Default)' },
  { value: 360, label: '360p (Extra light)' },
  { value: 720, label: '720p' },
  { value: 'full', label: 'Full (No limit)' },
]

const audioQualityOptions: Option<AudioQuality>[] = [
  { value: 'voice', label: 'Voice (48 kbps)' },
  { value: 'music', label: 'High / Music (128 kbps)' },
]

const codecOptions: Option<VideoCodecPreference>[] = [
  { value: 'auto', label: 'Auto (H.264 hardware first)' },
  { value: 'H264', label: 'H.264 (Low CPU)' },
  { value: 'VP9', label: 'VP9 (Crisp text)' },
  { value: 'AV1', label: 'AV1 (Max efficiency)' },
]

function SelectRow<T extends string | number>({
  label, value, options, numeric = false, onChange,
}: {
  label: string; value: T; options: Option<T>[]; numeric?: boolean; onChange: (value: T) => void
}) {
  return <label className="setting-row">
    <span className="setting-label">{label}</span>
    <select className="setting-select" aria-label={label} value={String(value)} onChange={event => {
      const raw = event.target.value
      const parsed = numeric && raw !== 'auto' && raw !== 'full' ? Number(raw) : raw
      onChange(parsed as T)
    }}>
      {options.map(option => <option key={String(option.value)} value={String(option.value)}>{option.label}</option>)}
    </select>
  </label>
}

function ToggleRow({ label, hint, checked, onChange }: {
  label: string; hint?: string; checked: boolean; onChange: (checked: boolean) => void
}) {
  return <label className="setting-toggle">
    <span className="setting-toggle-copy">
      <span className="setting-label">{label}</span>
      {hint && <span className="setting-hint">{hint}</span>}
    </span>
    <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
  </label>
}

export function SettingsModal({ settings, onChange, onClose }: {
  settings: CallSettings
  onChange: (next: CallSettings) => void
  onClose: () => void
}) {
  const titleId = useId()
  const closeButton = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    closeButton.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const set = <K extends keyof CallSettings>(key: K, value: CallSettings[K]) => {
    onChange({ ...settings, [key]: value })
  }

  return <div className="settings-backdrop" onMouseDown={event => {
    if (event.target === event.currentTarget) onClose()
  }}>
    <section className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <header className="settings-head">
        <div>
          <h2 id={titleId}>Call & media settings</h2>
          <p>Changes apply immediately to active previews and calls.</p>
        </div>
        <button ref={closeButton} type="button" className="icon-button" aria-label="Close settings" onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="settings-body">
        <fieldset className="settings-group">
          <legend>Screen sharing</legend>
          <SelectRow label="Resolution" value={settings.screenResolution} options={screenResolutionOptions}
            onChange={value => set('screenResolution', value)} />
          <SelectRow label="Frame rate" value={settings.screenFps} options={screenFpsOptions} numeric
            onChange={value => set('screenFps', value)} />
          <SelectRow label="Content priority" value={settings.screenPriority} options={screenPriorityOptions}
            onChange={value => set('screenPriority', value)} />
          <SelectRow label="Total video bitrate while sharing" value={settings.screenBitrate} options={screenBitrateOptions} numeric
            onChange={value => set('screenBitrate', value)} />
        </fieldset>

        <fieldset className="settings-group">
          <legend>Camera</legend>
          <SelectRow label="Resolution" value={settings.cameraResolution} options={cameraResolutionOptions}
            onChange={value => set('cameraResolution', value)} />
          <SelectRow label="Frame rate" value={settings.cameraFps} options={fpsOptions} numeric
            onChange={value => set('cameraFps', value)} />
          <SelectRow label="Total camera bitrate" value={settings.cameraBitrate} options={cameraBitrateOptions} numeric
            onChange={value => set('cameraBitrate', value)} />
          <SelectRow label="During screen share" value={settings.presentingCameraHeight} options={presentingCameraOptions} numeric
            onChange={value => set('presentingCameraHeight', value)} />
        </fieldset>

        <fieldset className="settings-group">
          <legend>Audio</legend>
          <SelectRow label="Audio quality" value={settings.audioQuality} options={audioQualityOptions}
            onChange={value => set('audioQuality', value)} />
          <ToggleRow label="Echo cancellation" checked={settings.echoCancellation}
            onChange={checked => set('echoCancellation', checked)} />
          <ToggleRow label="Noise suppression" checked={settings.noiseSuppression}
            onChange={checked => set('noiseSuppression', checked)} />
          <ToggleRow label="Auto gain control" checked={settings.autoGainControl}
            onChange={checked => set('autoGainControl', checked)} />
        </fieldset>

        <fieldset className="settings-group">
          <legend>Codec & diagnostics</legend>
          <SelectRow label="Video codec" value={settings.videoCodec} options={codecOptions}
            onChange={value => set('videoCodec', value)} />
          <ToggleRow label="Show connection stats" hint="Display live resolution, FPS, bitrate, and codec in calls"
            checked={settings.showStats} onChange={checked => set('showStats', checked)} />
        </fieldset>
      </div>
      <footer className="settings-foot">
        <button type="button" className="button secondary" onClick={() => onChange({ ...DEFAULT_SETTINGS })}>
          <RotateCcw size={15} aria-hidden="true" /> <span>Reset to defaults</span>
        </button>
        <button type="button" className="button primary" onClick={onClose}>Done</button>
      </footer>
    </section>
  </div>
}
