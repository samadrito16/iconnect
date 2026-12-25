import { useEffect, useId, useRef } from 'react'
import { RotateCcw, X } from 'lucide-react'
import {
  DEFAULT_SETTINGS, type AppTheme, type AudioQuality, type CallSettings, type CameraResolution,
  type FpsLimit, type PresentingCameraHeight, type ScreenPriority, type ScreenResolution, type VideoCodecPreference,
} from '../settings'

import { ChoicePicker, type Choice } from './ChoicePicker'

const screenResolutionOptions: Choice<ScreenResolution>[] = [
  { value: 'auto', label: 'Auto (1080p max)' },
  { value: 'native', label: 'Native (source size)' },
  { value: '720p', label: '720p (1280 × 720)' },
  { value: '1080p', label: '1080p (1920 × 1080)' },
  { value: '1440p', label: '1440p (2560 × 1440)' },
  { value: 'macbook', label: 'MacBook (2560 × 1600)' },
  { value: '4k', label: '4K (3840 × 2160)' },
]

const fpsOptions: Choice<FpsLimit>[] = [
  { value: 'auto', label: 'Auto (30–60 fps)' },
  { value: 15, label: '15 fps' },
  { value: 30, label: '30 fps' },
  { value: 60, label: '60 fps' },
]

const screenFpsOptions: Choice<FpsLimit>[] = [
  { value: 'auto', label: 'Auto (target 60 fps)' },
  ...fpsOptions.filter(option => option.value !== 'auto'),
]

const screenPriorityOptions: Choice<ScreenPriority>[] = [
  { value: 'balanced', label: 'Balanced (Recommended)' },
  { value: 'text', label: 'Text clarity (Prioritize sharpness)' },
  { value: 'motion', label: 'Motion (Higher frame rate)' },
]

const screenBitrateOptions: Choice<CallSettings['screenBitrate']>[] = [
  { value: 3_500_000, label: '3.5 Mbps' },
  { value: 6_000_000, label: '6 Mbps' },
  { value: 10_000_000, label: '10 Mbps' },
  { value: 15_000_000, label: '15 Mbps' },
  { value: 20_000_000, label: '20 Mbps (Default)' },
  { value: 30_000_000, label: '30 Mbps' },
]

const cameraResolutionOptions: Choice<CameraResolution>[] = [
  { value: '1080p', label: '1080p (Full HD)' },
  { value: '720p', label: '720p (HD)' },
  { value: '480p', label: '480p (Low bandwidth)' },
]

const cameraBitrateOptions: Choice<CallSettings['cameraBitrate']>[] = [
  { value: 1_000_000, label: '1 Mbps' },
  { value: 2_500_000, label: '2.5 Mbps' },
  { value: 5_000_000, label: '5 Mbps (Default)' },
  { value: 10_000_000, label: '10 Mbps' },
]

const presentingCameraOptions: Choice<PresentingCameraHeight>[] = [
  { value: 480, label: '480p (Default)' },
  { value: 360, label: '360p (Extra light)' },
  { value: 720, label: '720p' },
  { value: 'full', label: 'Full (No limit)' },
]

const audioQualityOptions: Choice<AudioQuality>[] = [
  { value: 'voice', label: 'Voice (48 kbps)' },
  { value: 'music', label: 'High / Music (128 kbps)' },
]

const codecOptions: Choice<VideoCodecPreference>[] = [
  { value: 'auto', label: 'Auto (H.264 hardware first)' },
  { value: 'H264', label: 'H.264 (Low CPU)' },
  { value: 'VP9', label: 'VP9 (Crisp text)' },
  { value: 'AV1', label: 'AV1 (Max efficiency)' },
]

const themeOptions: Choice<AppTheme>[] = [
  { value: 'ice-blue', label: 'Ice blue (Default)' },
  { value: 'warm', label: 'Warm peach (Classic)' },
]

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
      <div className="settings-body" data-picker-boundary>
        <fieldset className="settings-group">
          <legend>Screen sharing</legend>
          <ChoicePicker className="setting-row" label="Resolution" value={settings.screenResolution} options={screenResolutionOptions}
            onChange={value => set('screenResolution', value)} />
          <ChoicePicker className="setting-row" label="Frame rate" value={settings.screenFps} options={screenFpsOptions}
            onChange={value => set('screenFps', value)} />
          <ChoicePicker className="setting-row" label="Content priority" value={settings.screenPriority} options={screenPriorityOptions}
            onChange={value => set('screenPriority', value)} />
          <ChoicePicker className="setting-row" label="Total video bitrate while sharing" value={settings.screenBitrate} options={screenBitrateOptions}
            onChange={value => set('screenBitrate', value)} />
        </fieldset>

        <fieldset className="settings-group">
          <legend>Camera</legend>
          <ChoicePicker className="setting-row" label="Resolution" value={settings.cameraResolution} options={cameraResolutionOptions}
            onChange={value => set('cameraResolution', value)} />
          <ChoicePicker className="setting-row" label="Frame rate" value={settings.cameraFps} options={fpsOptions}
            onChange={value => set('cameraFps', value)} />
          <ChoicePicker className="setting-row" label="Total camera bitrate" value={settings.cameraBitrate} options={cameraBitrateOptions}
            onChange={value => set('cameraBitrate', value)} />
          <ChoicePicker className="setting-row" label="During screen share" value={settings.presentingCameraHeight} options={presentingCameraOptions}
            onChange={value => set('presentingCameraHeight', value)} />
        </fieldset>

        <fieldset className="settings-group">
          <legend>Audio</legend>
          <ChoicePicker className="setting-row" label="Audio quality" value={settings.audioQuality} options={audioQualityOptions}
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
          <ChoicePicker className="setting-row" label="Video codec" value={settings.videoCodec} options={codecOptions}
            onChange={value => set('videoCodec', value)} />
          <ToggleRow label="Show connection stats" hint="Display live resolution, FPS, bitrate, and codec in calls"
            checked={settings.showStats} onChange={checked => set('showStats', checked)} />
        </fieldset>

        <fieldset className="settings-group">
          <legend>Appearance</legend>
          <ChoicePicker className="setting-row" label="Theme" value={settings.theme} options={themeOptions}
            onChange={value => set('theme', value)} />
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
