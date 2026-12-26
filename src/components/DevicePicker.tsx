import { Mic, MicOff, Video, VideoOff } from 'lucide-react'
import { ChoicePicker } from './ChoicePicker'

export function DevicePicker({ kind, label, devices, selected, track, disabled, busy, pick, toggle }: {
  kind: 'videoinput' | 'audioinput'; label: string; devices: MediaDeviceInfo[]; selected?: string
  track?: MediaStreamTrack; disabled: boolean; busy: boolean; pick: (id?: string) => void; toggle: () => void
}) {
  const options = [
    { value: '', label: 'System default' },
    ...devices.filter(device => device.kind === kind && device.deviceId && device.deviceId !== 'default')
      .map((device, index) => ({ value: device.deviceId, label: device.label || `${label} ${index + 1}` })),
  ]
  const capturedId = track?.getSettings().deviceId
  const captured = options.find(option => option.value && option.value === capturedId) ??
    options.find(option => option.value && option.label === track?.label)
  const noSource = !track && !selected
  const displayLabel = noSource ? 'No source' : captured?.label || track?.label || undefined
  const active = Boolean(track)
  const Icon = kind === 'videoinput' ? (active ? Video : VideoOff) : (active ? Mic : MicOff)
  const hint = kind === 'videoinput' ? 'Turn on the camera to see available devices.' : 'Turn on the mic to see available devices.'

  return <ChoicePicker label={label} className="device-picker" value={captured?.value ?? selected ?? ''} options={options}
    displayLabel={displayLabel} onChange={value => pick(value || undefined)}
    leadingAction={<button type="button" className="device-icon" role="switch"
      aria-label={kind === 'videoinput' ? 'Camera' : 'Mic'} aria-checked={active}
      title={`${active ? 'Turn off' : 'Turn on'} ${kind === 'videoinput' ? 'camera' : 'mic'}`}
      disabled={disabled} aria-disabled={busy || undefined} onClick={() => { if (!busy) toggle() }}>
      <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
    </button>}
    hint={options.length === 1 && !track ? hint : undefined} disabled={disabled || busy} />
}
