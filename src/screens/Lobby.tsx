import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight, Link2, Mic, MicOff, VideoOff } from 'lucide-react'
import {
  applyTrackConstraints, cameraConstraintsFor, captureInput, deviceError, micConstraintsFor, stopTracks,
} from '../media/devices'
import type { CallSettings } from '../settings'
import { desktopInvite, newRoom, roomFromInvite } from '../room'
import { desktopApp } from '../config'
import { VideoFeed } from '../components/Media'
import { DevicePicker } from '../components/DevicePicker'

export function Lobby({ room, error, settings, join }: {
  room?: string; error?: string; settings: CallSettings; join: (id: string, name: string, stream: MediaStream) => void
}) {
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [stream, setStream] = useState<MediaStream>()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [selectedVideo, setSelectedVideo] = useState<string>()
  const [selectedAudio, setSelectedAudio] = useState<string>()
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

  useEffect(() => {
    applyTrackConstraints(capture.current, settings, 'camera')
    applyTrackConstraints(capture.current, settings, 'mic')
  }, [settings])

  async function preview(kind?: 'video' | 'audio', deviceId?: string) {
    if (busy || !supported) return
    setBusy(true)
    setInputError('')
    // Request both permissions together. Retry separately if one input is absent.
    const kinds: ('video' | 'audio')[] = kind ? [kind] : ['video', 'audio']
    const results = await (async () => {
      if (kind) return Promise.allSettled([captureInput(kind, deviceId, settings)])
      try {
        const both = await navigator.mediaDevices.getUserMedia({
          video: { ...cameraConstraintsFor(settings), ...(selectedVideo ? { deviceId: { exact: selectedVideo } } : {}) },
          audio: { ...micConstraintsFor(settings), ...(selectedAudio ? { deviceId: { exact: selectedAudio } } : {}) },
        })
        return [{ status: 'fulfilled' as const, value: both }]
      } catch {
        const separate: PromiseSettledResult<MediaStream>[] = []
        for (const input of kinds) {
          if (closed.current) break
          separate.push(...await Promise.allSettled([
            captureInput(input, input === 'video' ? selectedVideo : selectedAudio, settings),
          ]))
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
    if (kind === 'video' && acquired.some(track => track.kind === 'video')) setSelectedVideo(deviceId)
    if (kind === 'audio' && acquired.some(track => track.kind === 'audio')) setSelectedAudio(deviceId)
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
      id = roomFromInvite(entered)
      if (!id) {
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
    <div className="lobby-grid">
      <section className="preview-panel" aria-labelledby="preview-title">
        <div className="preview-head"><h2 id="preview-title">Camera preview</h2>
          <span className={video ? 'preview-status active' : 'preview-status'}>{video ? 'Camera on' : 'Camera off'}</span>
        </div>
        <div className="preview-frame">
          {video ? <VideoFeed track={video} label="Your camera preview" mirror /> :
            <div className="preview-empty">
              <span className="preview-glyph"><VideoOff size={25} strokeWidth={1.7} aria-hidden="true" /></span>
              <span>Camera is off</span>
            </div>}
        </div>
        <div className="preview-foot">
          <div className="device-state" aria-live="polite">
            <span>{audio ? <Mic size={15} aria-hidden="true" /> : <MicOff size={15} aria-hidden="true" />}
              {audio ? 'Mic on' : 'Mic off'}
            </span>
          </div>
          <button type="button" className="button secondary" disabled={!supported || busy} onClick={() => void preview()}>
            {busy ? 'Checking devices…' : stream ? 'Refresh preview' : 'Enable camera and mic'}
          </button>
        </div>
      </section>
      <form className="join-panel" onSubmit={submit}>
        <header className="intro">
          <h1>{room ? 'Join room' : 'Set up your call'}</h1>
          <p>{room ? 'Check your devices before joining.' : 'Create a room or join with an invite.'}</p>
        </header>
        <label>Display name<input value={name} onChange={event => setName(event.target.value)} placeholder="Guest" maxLength={40} autoComplete="off" /></label>
        <DevicePicker label="Camera" kind="videoinput" devices={devices} selected={selectedVideo} hasAccess={Boolean(video)} disabled={!supported || busy} pick={id => void preview('video', id)} />
        <DevicePicker label="Microphone" kind="audioinput" devices={devices} selected={selectedAudio} hasAccess={Boolean(audio)} disabled={!supported || busy} pick={id => void preview('audio', id)} />
        {!room && <label className="invite-field">
          <span className="field-title">Invite link <span className="optional">Optional</span></span>
          <span className="input-icon"><Link2 size={16} aria-hidden="true" /><input value={url} onChange={event => { setUrl(event.target.value); setInputError('') }} placeholder="Paste a link to join" autoComplete="off" /></span>
        </label>}
        {(error || inputError || !supported) && <p className="notice" role="alert">{inputError || error || 'Open the app over HTTPS or localhost to use your devices.'}</p>}
        <button className="button primary join-button" disabled={Boolean(error) || busy || !supported}>
          {room || url.trim() ? 'Join room' : 'Create room'} <ArrowRight size={17} aria-hidden="true" />
        </button>
        {room && !desktopApp && <a className="button secondary" href={desktopInvite(room)}>Open in desktop app</a>}
      </form>
    </div>
  </main>
}
