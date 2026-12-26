import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ArrowRight } from 'lucide-react'
import { applyTrackConstraints, captureInput, deviceError, microphoneMatchesSettings, restartMicrophone, stopTracks } from '../media/devices'
import type { CallSettings } from '../settings'
import { newRoom, validTeamCode } from '../room'
import { resolveTeamCode } from '../firebase/room'
import { VideoFeed } from '../components/Media'
import { DevicePicker } from '../components/DevicePicker'

type InputKind = 'video' | 'audio'

export function Lobby({ room, error, inviteInput, onInviteChange, settings, join }: {
  room?: string; error?: string; inviteInput: string; onInviteChange: (value: string) => void
  settings: CallSettings; join: (id: string, name: string, stream: MediaStream) => void
}) {
  const [name, setName] = useState('')
  const [stream, setStream] = useState<MediaStream>()
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [selectedVideo, setSelectedVideo] = useState<string>()
  const [selectedAudio, setSelectedAudio] = useState<string>()
  const [inputError, setInputError] = useState('')
  const [busy, setBusy] = useState(false)
  const [microphoneUpdating, setMicrophoneUpdating] = useState(false)
  const [playingVideo, setPlayingVideo] = useState<MediaStreamTrack>()
  const [fadingPreview, setFadingPreview] = useState(false)
  const previewVideo = useRef<HTMLVideoElement>(null)
  const previewStill = useRef<HTMLCanvasElement>(null)
  const capture = useRef<MediaStream | undefined>(undefined)
  const handedOff = useRef(false)
  const closed = useRef(false)
  const microphoneTask = useRef(Promise.resolve())
  const restartingMicrophone = useRef(false)
  const failedMicrophoneUpdate = useRef<{ track: MediaStreamTrack; settings: CallSettings } | undefined>(undefined)
  const supported = Boolean(navigator.mediaDevices?.getUserMedia)
  const inputsBusy = busy || microphoneUpdating
  const video = stream?.getVideoTracks()[0]
  const audio = stream?.getAudioTracks()[0]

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
    void applyTrackConstraints(capture.current, settings, 'camera')
  }, [settings])

  useEffect(() => {
    if (!audio) return
    let cancelled = false
    microphoneTask.current = microphoneTask.current.then(async () => {
      const track = capture.current?.getAudioTracks()[0]
      const isCurrent = () => !closed.current && !handedOff.current && capture.current?.getAudioTracks()[0] === track
      if (cancelled || !track || !isCurrent() || microphoneMatchesSettings(track, settings)) return
      if (failedMicrophoneUpdate.current?.track === track && failedMicrophoneUpdate.current.settings === settings) return
      restartingMicrophone.current = true
      setMicrophoneUpdating(true)
      try {
        const { replacement, applied } = await restartMicrophone(track, settings, isCurrent)
        if (!isCurrent()) {
          replacement?.stop()
          return
        }
        if (replacement) replacement.enabled = track.enabled
        failedMicrophoneUpdate.current = !applied && replacement ? { track: replacement, settings } : undefined
        replaceInput('audio', replacement ? [replacement] : [])
        setInputError(applied ? '' : 'Your microphone could not apply the new audio settings.')
      } finally {
        restartingMicrophone.current = false
        if (!closed.current) setMicrophoneUpdating(false)
      }
    })
    return () => { cancelled = true }
  }, [audio, settings])

  function replaceInput(kind: InputKind, tracks: MediaStreamTrack[] = []) {
    const previous = capture.current?.getTracks() ?? []
    const keep = previous.filter(track => track.kind !== kind && track.readyState === 'live')
    previous.filter(track => !keep.includes(track)).forEach(track => track.stop())
    for (const track of tracks) {
      track.addEventListener('ended', () => {
        if (!closed.current && !handedOff.current && capture.current?.getTracks().includes(track)) replaceInput(kind)
      }, { once: true })
    }
    capture.current = new MediaStream([...keep, ...tracks])
    setStream(capture.current)
  }

  async function preview(kind: InputKind, deviceId?: string) {
    if (busy || restartingMicrophone.current || !supported) return
    setBusy(true)
    setInputError('')
    try {
      const input = await captureInput(kind, deviceId, settings)
      if (closed.current || handedOff.current) {
        stopTracks(input)
        return
      }
      replaceInput(kind, input.getTracks())
      if (kind === 'video') setSelectedVideo(deviceId)
      else setSelectedAudio(deviceId)
      const available = await navigator.mediaDevices.enumerateDevices().catch(() => undefined)
      if (available && !closed.current) setDevices(available)
    } catch (error) {
      if (!closed.current) setInputError(deviceError(error))
    } finally {
      if (!closed.current) setBusy(false)
    }
  }

  function toggleInput(kind: InputKind, track: MediaStreamTrack | undefined, deviceId?: string) {
    if (busy || restartingMicrophone.current) return
    if (track) {
      const video = previewVideo.current
      const canvas = previewStill.current
      if (kind === 'video' && canvas && video?.videoWidth && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
          !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const context = canvas.getContext('2d')
        if (context) {
          canvas.width = video.videoWidth
          canvas.height = video.videoHeight
          context.drawImage(video, 0, 0)
          setFadingPreview(true)
        }
      }
      setInputError('')
      replaceInput(kind)
    } else {
      void preview(kind, deviceId)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || restartingMicrophone.current) return
    let id = room
    const entered = inviteInput.trim()
    if (entered) {
      if (!validTeamCode(entered)) {
        setInputError('Enter a valid 4-digit team code.')
        return
      }
      setBusy(true)
      setInputError('')
      try {
        id = await resolveTeamCode(entered)
      } catch {
        if (!closed.current) {
          setBusy(false)
          setInputError('Could not look up that team code. Check your connection.')
        }
        return
      }
      if (closed.current || handedOff.current) return
      if (!id) {
        setBusy(false)
        setInputError('No active meeting found for that team code.')
        return
      }
    }
    handedOff.current = true
    join(id ?? newRoom(), name.trim() || 'Guest', capture.current ?? new MediaStream())
  }

  return <main className="lobby">
    <div className="lobby-grid">
      <section className="preview-panel" aria-labelledby="preview-title">
        <h2 className="preview-title" id="preview-title">Preview</h2>
        <div className={`preview-frame${video && playingVideo === video ? ' camera-ready' : ''}`}>
          {video && <VideoFeed key={video.id} ref={previewVideo} track={video} label="Your camera preview"
            mirror onPlaying={() => setPlayingVideo(video)} />}
          <div className="preview-idle" aria-hidden="true" />
          <canvas className="preview-still mirror" ref={previewStill} aria-hidden="true" hidden={!fadingPreview}
            onAnimationEnd={event => {
              event.currentTarget.width = 0
              setFadingPreview(false)
            }} />
        </div>
      </section>
      <form className="join-panel" onSubmit={submit}>
        <header className="intro">
          <h1>{room ? 'Join room' : 'Set up your call'}</h1>
          {room && <p>Check your devices before joining.</p>}
        </header>
        <label>Display name<input value={name} onChange={event => setName(event.target.value)} placeholder="Guest" maxLength={40} autoComplete="off" /></label>
        <DevicePicker label="Camera" kind="videoinput" devices={devices} selected={selectedVideo} track={video}
          disabled={!supported} busy={inputsBusy} toggle={() => toggleInput('video', video, selectedVideo)}
          pick={id => video ? void preview('video', id) : setSelectedVideo(id)} />
        <DevicePicker label="Microphone" kind="audioinput" devices={devices} selected={selectedAudio} track={audio}
          disabled={!supported} busy={inputsBusy} toggle={() => toggleInput('audio', audio, selectedAudio)}
          pick={id => audio ? void preview('audio', id) : setSelectedAudio(id)} />
        {!room && <label className="invite-field">
          <span>Team code</span>
          <input value={inviteInput}
            inputMode="numeric"
            maxLength={4}
            onChange={event => { onInviteChange(event.target.value); setInputError('') }}
            placeholder="Enter 4-digit team code" autoComplete="off" />
        </label>}
        {(error || inputError || !supported) && <p className="notice" role="alert">{inputError || error || 'Open the app over HTTPS or localhost to use your devices.'}</p>}
        <button className="button primary join-button" disabled={Boolean(error) || inputsBusy || !supported}>
          {room || inviteInput.trim() ? 'Join room' : 'Create room'} <ArrowRight size={17} aria-hidden="true" />
        </button>
      </form>
    </div>
  </main>
}
