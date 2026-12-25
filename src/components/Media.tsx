import { useEffect, useRef, useState, type RefObject } from 'react'
import { MicOff, VideoOff } from 'lucide-react'

export function VideoFeed({ track, label, mirror = false, ref, onPlaying }: {
  track: MediaStreamTrack; label: string; mirror?: boolean; ref?: RefObject<HTMLVideoElement | null>; onPlaying?: () => void
}) {
  const localRef = useRef<HTMLVideoElement>(null)
  const videoRef = ref ?? localRef
  const [blocked, setBlocked] = useState(false)
  useEffect(() => {
    const element = videoRef.current
    if (!element) return
    let active = true
    element.srcObject = new MediaStream([track])
    void element.play().then(() => { if (active) setBlocked(false) }).catch(() => { if (active) setBlocked(true) })
    return () => {
      active = false
      element.srcObject = null
    }
  }, [track, videoRef])
  return <>
    <video ref={videoRef} aria-label={label} className={mirror ? 'mirror' : undefined} autoPlay muted playsInline onPlaying={onPlaying} />
    {blocked && <button className="play-media" onClick={() => void videoRef.current?.play().then(() => setBlocked(false)).catch(() => {})}>Play video</button>}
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
  useEffect(() => {
    if (!blocked) return
    let active = true
    const retry = () => {
      const element = ref.current
      if (!element) return
      void element.play().then(() => { if (active) setBlocked(false) }).catch(() => {})
    }
    window.addEventListener('pointerdown', retry, true)
    window.addEventListener('click', retry, true)
    window.addEventListener('keydown', retry, true)
    return () => {
      active = false
      window.removeEventListener('pointerdown', retry, true)
      window.removeEventListener('click', retry, true)
      window.removeEventListener('keydown', retry, true)
    }
  }, [blocked, track])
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
