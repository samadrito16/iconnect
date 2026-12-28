import { useEffect, useId, useRef, useState } from 'react'
import { Ban, Check, Copy, RotateCcw, X } from 'lucide-react'
import { CAMERA_BACKGROUNDS, findCameraBackground } from '../media/backgrounds'
import {
  DEFAULT_SETTINGS, type AppTheme, type AudioQuality, type CallSettings, type CameraFps, type CameraResolution,
  type PresentingCameraHeight, type ScreenFps, type ScreenPriority, type ScreenResolution, type VideoCodecPreference,
} from '../settings'

import { ChoicePicker, type Choice } from './ChoicePicker'

const screenResolutionOptions: Choice<ScreenResolution>[] = [
  { value: 'auto', label: 'Auto (1080p max)' },
  { value: 'native', label: 'Native (source size)' },
  { value: '720p', label: '720p (1280 × 720)' },
  { value: '1080p', label: '1080p (1920 × 1080)' },
  { value: '1440p', label: '1440p (2560 × 1440)' },
  { value: 'macbook', label: '1600p (2560 × 1600)' },
  { value: '4k', label: '4K (3840 × 2160)' },
]

const cameraFpsOptions: Choice<CameraFps>[] = [
  { value: 30, label: '30 fps' },
  { value: 60, label: '60 fps' },
]

const screenFpsOptions: Choice<ScreenFps>[] = [
  { value: 'auto', label: 'Auto (target 60 fps)' },
  ...cameraFpsOptions,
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
  { value: 15_000_000, label: '15 Mbps (Default)' },
  { value: 20_000_000, label: '20 Mbps' },
  { value: 30_000_000, label: '30 Mbps' },
]

const cameraResolutionOptions: Choice<CameraResolution>[] = [
  { value: '1080p', label: '1080p (Full HD)' },
  { value: '720p', label: '720p (HD)' },
  { value: '480p', label: '480p' },
]

const cameraBitrateOptions: Choice<CallSettings['cameraBitrate']>[] = [
  { value: 1_000_000, label: '1 Mbps' },
  { value: 2_500_000, label: '2.5 Mbps' },
  { value: 5_000_000, label: '5 Mbps (Default)' },
  { value: 10_000_000, label: '10 Mbps' },
]

const presentingCameraOptions: Choice<PresentingCameraHeight>[] = [
  { value: 'auto', label: 'Auto (360p, Recommended)' },
  { value: 360, label: '360p' },
  { value: 480, label: '480p' },
  { value: 720, label: '720p' },
  { value: 'full', label: 'Full' },
]

const audioQualityOptions: Choice<AudioQuality>[] = [
  { value: 'voice', label: 'Normal (48 kbps)' },
  { value: 'music', label: 'High (128 kbps)' },
]

const codecOptions: Choice<VideoCodecPreference>[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'H264', label: 'H.264 (Low CPU)' },
  { value: 'VP9', label: 'VP9 (Crisp text)' },
  { value: 'AV1', label: 'AV1 (Max efficiency)' },
]

const themeOptions: Choice<AppTheme>[] = [
  { value: 'ice-blue', label: 'Ice blue' },
  { value: 'warm', label: 'Warm peach (Classic)' },
]

function ToggleRow({ label, checked, onChange }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void
}) {
  return <button type="button" className="setting-toggle" role="switch" aria-checked={checked}
    onClick={() => onChange(!checked)}>
    <span className="setting-label">{label}</span>
    <span className="switch-track" aria-hidden="true" />
  </button>
}

export function SettingsModal({ open = true, settings, inCall = false, teamId, onChange, onClose }: {
  open?: boolean
  settings: CallSettings
  inCall?: boolean
  teamId?: string
  onChange: (next: CallSettings) => void
  onClose: () => void
}) {
  const titleId = useId()
  const bgLabelId = useId()
  const closeButton = useRef<HTMLButtonElement>(null)
  const [copiedTeamId, setCopiedTeamId] = useState(false)
  const activeBackgroundLabel = findCameraBackground(settings.cameraBackground)?.label ?? 'None'

  useEffect(() => {
    if (!open) return
    closeButton.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  const set = <K extends keyof CallSettings>(key: K, value: CallSettings[K]) => {
    onChange({ ...settings, [key]: value })
  }

  return <div className="settings-backdrop" data-open={open} hidden={!open} onMouseDown={event => {
    if (event.target === event.currentTarget) onClose()
  }}>
    <section className="settings-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div className="settings-body" data-picker-boundary>
        <header className="settings-head">
          <h2 id={titleId}>Call &amp; media settings</h2>
          <div className="settings-head-actions">
            <button type="button" className="icon-button" aria-label="Reset to defaults" title="Reset to defaults"
              onClick={() => onChange({ ...DEFAULT_SETTINGS })}>
              <RotateCcw size={18} aria-hidden="true" />
            </button>
            <button ref={closeButton} type="button" className="icon-button" aria-label="Close settings" onClick={onClose}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </header>
        <div className="settings-fields">
          <fieldset className="settings-group">
            <legend>Screen sharing</legend>
            <ChoicePicker className="setting-row" label="Resolution" value={settings.screenResolution} options={screenResolutionOptions}
              onChange={value => set('screenResolution', value)} />
            <ChoicePicker className="setting-row" label="Frame rate" value={settings.screenFps} options={screenFpsOptions}
              onChange={value => set('screenFps', value)} />
            <ChoicePicker className="setting-row" label="Content priority" value={settings.screenPriority} options={screenPriorityOptions}
              onChange={value => set('screenPriority', value)} />
            <ChoicePicker className="setting-row" label="Bitrate" value={settings.screenBitrate} options={screenBitrateOptions}
              onChange={value => set('screenBitrate', value)} />
          </fieldset>

          <fieldset className="settings-group">
            <legend>Camera</legend>
            <ChoicePicker className="setting-row" label="Resolution" value={settings.cameraResolution} options={cameraResolutionOptions}
              onChange={value => set('cameraResolution', value)} />
            <ChoicePicker className="setting-row" label="Frame rate" value={settings.cameraFps} options={cameraFpsOptions}
              onChange={value => set('cameraFps', value)} />
            <ChoicePicker className="setting-row" label="Bitrate" value={settings.cameraBitrate} options={cameraBitrateOptions}
              onChange={value => set('cameraBitrate', value)} />
            <ChoicePicker className="setting-row" label="During screen share" value={settings.presentingCameraHeight} options={presentingCameraOptions}
              onChange={value => set('presentingCameraHeight', value)} />
            <div className="bg-picker">
              <div className="bg-picker-head">
                <span className="setting-label" id={bgLabelId}>Background</span>
                <span className="bg-picker-current">{activeBackgroundLabel}</span>
              </div>
              <div className="bg-grid" role="radiogroup" aria-labelledby={bgLabelId}>
                <button type="button" role="radio"
                  className="bg-option"
                  aria-checked={settings.cameraBackground === 'none'}
                  onClick={() => set('cameraBackground', 'none')}>
                  <span className="bg-thumb bg-thumb-none" aria-hidden="true">
                    <Ban size={18} />
                    {settings.cameraBackground === 'none' && <span className="bg-check"><Check size={12} strokeWidth={2.5} /></span>}
                  </span>
                  <span className="bg-option-label">None</span>
                </button>
                {CAMERA_BACKGROUNDS.map(bg => {
                  const selected = settings.cameraBackground === bg.id
                  return <button key={bg.id} type="button" role="radio"
                    className="bg-option"
                    aria-checked={selected}
                    onClick={() => set('cameraBackground', bg.id)}>
                    <span className="bg-thumb" aria-hidden="true">
                      <img src={bg.thumbSrc} alt="" loading="lazy" decoding="async" />
                      {selected && <span className="bg-check"><Check size={12} strokeWidth={2.5} /></span>}
                    </span>
                    <span className="bg-option-label">{bg.label}</span>
                  </button>
                })}
              </div>
            </div>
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
            <ToggleRow label="Show connection stats" checked={settings.showStats}
              onChange={checked => set('showStats', checked)} />
          </fieldset>

          <fieldset className="settings-group">
            <legend>Appearance</legend>
            <ChoicePicker className="setting-row" label="Theme" value={settings.theme} options={themeOptions}
              onChange={value => set('theme', value)} />
          </fieldset>

          {inCall && <fieldset className="settings-group">
            <legend>Meeting</legend>
            <div className="setting-row">
              <span className="setting-label">Team ID</span>
              <div className="team-id-control">
                <code className="team-id-value" aria-label="Team ID">{teamId ?? '…'}</code>
                {teamId && <button type="button" className="button team-id-copy"
                  aria-label="Copy team ID"
                  onClick={() => {
                    void navigator.clipboard?.writeText(teamId).then(() => {
                      setCopiedTeamId(true)
                      setTimeout(() => setCopiedTeamId(false), 1800)
                    }).catch(() => {})
                  }}>
                  {copiedTeamId ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  <span>{copiedTeamId ? 'Copied' : 'Copy'}</span>
                </button>}
              </div>
            </div>
          </fieldset>}
        </div>
      </div>
    </section>
  </div>
}
