import { useEffect, useRef, useState } from 'react'
import { MicOff, VideoOff } from 'lucide-react'

export function VideoFeed({ track, label, mirror = false }: { track: MediaStreamTrack; label: string; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  const [blocked, setBlocked] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let active = true
    element.srcObject = new MediaStream([track])
    void element.play().then(() => { if (active) setBlocked(false) }).catch(() => { if (active) setBlocked(true) })
    return () => {
      active = false
      element.srcObject = null
    }
  }, [track])
  return <>
    <video ref={ref} aria-label={label} className={mirror ? 'mirror' : undefined} autoPlay muted playsInline />
    {blocked && <button className="play-media" onClick={() => void ref.current?.play().then(() => setBlocked(false)).catch(() => {})}>Play video</button>}
  </>
}

export function RemoteAudio({ track, label }: { track: MediaStreamTrack; label: string }) {
  const ref = useRef<HTMLAudioElement>(null)
  const [blocked, setBlocked] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (!element) return
    let active = true
    element.srcObject = new MediaStream([track])
    void element.play().then(() => { if (active) setBlocked(false) }).catch(() => { if (active) setBlocked(true) })
    return () => {
      active = false
      element.srcObject = null
    }
  }, [track])
  return <>
    <audio ref={ref} autoPlay />
    {blocked && <button className="play-media" onClick={() => void ref.current?.play().then(() => setBlocked(false)).catch(() => {})}>
      Play {label}
    </button>}
  </>
}

export function Avatar({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()
  return <span className="avatar" aria-hidden="true">{initials || <VideoOff size={25} />}</span>
}

export function CameraTile({
  name, track, mic, audio, local, status, retry,
}: {
  name: string; track?: MediaStreamTrack; audio?: MediaStreamTrack; mic?: boolean
  local?: boolean; status?: string; retry?: () => void
}) {
  return <article className="camera-tile" aria-label={name}>
    <div className="tile-frame">
      {track ? <VideoFeed track={track} label={`${name} camera`} mirror={local} /> : <Avatar name={name} />}
      {audio && <RemoteAudio track={audio} label={`${name} audio`} />}
      {status && status !== 'Connected' && <div className="tile-status">
        {status === 'Unavailable' && retry ?
          <button onClick={retry}>Retry connection</button> : <span>{status}</span>}
      </div>}
    </div>
    <div className="tile-label">
      <span>{name}{local ? ' (you)' : ''}</span>
      {!mic && <MicOff size={15} aria-label="Microphone muted" />}
    </div>
  </article>
}
