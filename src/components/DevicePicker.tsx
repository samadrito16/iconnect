import { Mic, Video } from 'lucide-react'
import { ChoicePicker } from './ChoicePicker'

export function DevicePicker({ kind, label, devices, selected, track, disabled, pick }: {
  kind: 'videoinput' | 'audioinput'; label: string; devices: MediaDeviceInfo[]; selected?: string
  track?: MediaStreamTrack; disabled: boolean; pick: (id?: string) => void
}) {
  const options = [
    { value: '', label: 'System default' },
    ...devices.filter(device => device.kind === kind && device.deviceId && device.deviceId !== 'default')
      .map((device, index) => ({ value: device.deviceId, label: device.label || `${label} ${index + 1}` })),
  ]
  const capturedId = track?.getSettings().deviceId
  const captured = options.find(option => option.value && option.value === capturedId) ??
    options.find(option => option.value && option.label === track?.label)
  const displayLabel = track ? captured?.label || track.label || undefined : selected ? undefined : 'No source'
  const Icon = kind === 'videoinput' ? Video : Mic
  const hint = kind === 'videoinput' ? 'Turn on the camera to see available devices.' : 'Turn on the mic to see available devices.'

  return <ChoicePicker label={label} className="device-picker" value={captured?.value ?? selected ?? ''} options={options}
    displayLabel={displayLabel}
    onChange={value => pick(value || undefined)} icon={<Icon size={17} strokeWidth={1.8} aria-hidden="true" />}
    hint={options.length === 1 && !track ? hint : undefined} disabled={disabled} />
}
