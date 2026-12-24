import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Camera, Link2, Mic, MicOff, VideoOff } from 'lucide-react'
import { cameraConstraints, captureInput, deviceError, micConstraints, stopTracks } from '../media/devices'
import { newRoom, validRoom } from '../room'
import { VideoFeed } from '../components/Media'

export function Lobby({ room, error, join }: {
  room?: string; error?: string; join: (id: string, name: string, stream: MediaStream) => void
}) {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [stream, setStream] = useState<MediaStream>()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [inputError, setInputError] = useState('')
  const [busy, setBusy] = useState(false)
  const capture = useRef<MediaStream | undefined>(undefined)
  const handedOff = useRef(false)
  const closed = useRef(false)
  const supported = Boolean(navigator.mediaDevices?.getUserMedia)

  useEffect(() => {
    closed.current = false
    const refresh = () => { void navigator.mediaDevices?.enumerateDevices().then(list => { if (!closed.current) setDevices(list) }).catch(() => {}) }
    refresh()
    navigator.mediaDevices?.addEventListener('devicechange', refresh)
    return () => {
      closed.current = true
      navigator.mediaDevices?.removeEventListener('devicechange', refresh)
      if (!handedOff.current) stopTracks(capture.current)
    }
  }, [])

  async function preview(kind?: 'video' | 'audio', deviceId?: string) {
    if (busy || !supported) return
    setBusy(true)
    setInputError('')
    // Request both permissions together. Retry separately if one input is absent.
    const kinds: ('video' | 'audio')[] = kind ? [kind] : ['video', 'audio']
    const results = await (async () => {
      if (kind) return Promise.allSettled([captureInput(kind, deviceId)])
      try {
        const both = await navigator.mediaDevices.getUserMedia({
          video: cameraConstraints, audio: micConstraints,
        })
        return [{ status: 'fulfilled' as const, value: both }]
      } catch {
        const separate: PromiseSettledResult<MediaStream>[] = []
        for (const input of kinds) {
          if (closed.current) break
          separate.push(...await Promise.allSettled([captureInput(input)]))
        }
        return separate
      }
    })()
    const acquired = results.flatMap(result => result.status === 'fulfilled' ? result.value.getTracks() : [])
    if (closed.current || handedOff.current) {
      acquired.forEach(track => track.stop())
      return
    }
    const previous = capture.current?.getTracks() ?? []
    const keep = previous.filter(track => !acquired.some(newTrack => newTrack.kind === track.kind))
    previous.filter(track => !keep.includes(track)).forEach(track => track.stop())
    capture.current = new MediaStream([...keep, ...acquired])
    setStream(capture.current)
    const failed = results.find(result => result.status === 'rejected')
    if (failed?.status === 'rejected') setInputError(deviceError(failed.reason))
    setDevices(await navigator.mediaDevices.enumerateDevices().catch(() => []))
    setBusy(false)
  }

  function submit(event: FormEvent) {
    event.preventDefault()
    let id = room
    const entered = url.trim()
    if (entered) {
      try { id = validRoom(entered) ? entered : new URL(entered, location.origin).searchParams.get('room') ?? undefined }
      catch { id = undefined }
      if (!validRoom(id)) {
        setInputError('Enter a valid iConnect invite link.')
        return
      }
    }
    handedOff.current = true
    join(id ?? newRoom(), name.trim() || 'Guest', capture.current ?? new MediaStream())
  }

  const video = stream?.getVideoTracks()[0]
  const audio = stream?.getAudioTracks()[0]
  return <main className="lobby">
    <header className="intro">
      <h1>{room ? 'Join a video room' : 'Start a video call'}</h1>
      <p>{room ? 'You’ve been invited to a private room.' : 'Private video calls for up to four people.'}</p>
    </header>
    <div className="lobby-grid">
      <form className="join-panel" onSubmit={submit}>
        <h2>Before you join</h2>
        <label>Display name<input value={name} onChange={event => setName(event.target.value)} placeholder="Guest" maxLength={40} autoComplete="off" /></label>
        <DevicePicker label="Camera" kind="videoinput" devices={devices} selected={video?.getSettings().deviceId} disabled={!supported || busy} pick={id => void preview('video', id)} />
        <DevicePicker label="Microphone" kind="audioinput" devices={devices} selected={audio?.getSettings().deviceId} disabled={!supported || busy} pick={id => void preview('audio', id)} />
        {!room && <label className="invite-field">
          <span className="field-title">Invite link <span className="optional">Optional</span></span>
          <span className="input-icon"><Link2 size={16} aria-hidden="true" /><input value={url} onChange={event => { setUrl(event.target.value); setInputError('') }} placeholder="Paste a link to join" autoComplete="off" /></span>
        </label>}
        {(error || inputError || !supported) && <p className="notice" role="alert">{inputError || error || 'Open the app over HTTPS or localhost to use your devices.'}</p>}
        <button className="button primary join-button" disabled={Boolean(error) || busy || !supported}>
          {room || url.trim() ? 'Join room' : 'Create room'} <ArrowRight size={17} aria-hidden="true" />
        </button>
      </form>
      <section className="preview-panel" aria-labelledby="preview-title">
        <div className="preview-head"><h2 id="preview-title">Your preview</h2></div>
        <div className="preview-frame">
          {video ? <VideoFeed track={video} label="Your camera preview" mirror /> :
            <div className="preview-empty">
              <VideoOff size={28} strokeWidth={1.4} aria-hidden="true" />
              <span>Camera off</span>
            </div>}
        </div>
        <div className="preview-foot">
          <div className="device-state" aria-live="polite">
            {video && <span><Camera size={15} aria-hidden="true" /> Camera on</span>}
            <span>{audio ? <Mic size={15} aria-hidden="true" /> : <MicOff size={15} aria-hidden="true" />}
              {audio ? 'Mic on' : 'Mic off'}
            </span>
          </div>
          <button type="button" className="button secondary" disabled={!supported || busy} onClick={() => void preview()}>
            {busy ? 'Checking devices…' : stream ? 'Refresh preview' : 'Enable camera and mic'}
          </button>
        </div>
      </section>
    </div>
  </main>
}

function DevicePicker({ kind, label, devices, selected, disabled, pick }: {
  kind: MediaDeviceKind; label: string; devices: MediaDeviceInfo[]; selected?: string
  disabled: boolean; pick: (id?: string) => void
}) {
  const choices = devices.filter(device => device.kind === kind && device.deviceId && device.deviceId !== 'default')
  return <label>{label}<span className="input-icon">
    {kind === 'videoinput' ? <Camera size={16} /> : <Mic size={16} />}
    <select disabled={disabled} value={choices.some(choice => choice.deviceId === selected) ? selected : ''}
      onChange={event => pick(event.target.value || undefined)}>
      <option value="">System default</option>
      {choices.map((device, index) => <option key={device.deviceId} value={device.deviceId}>
        {device.label || `${label} ${index + 1}`}
      </option>)}
    </select>
  </span></label>
}
