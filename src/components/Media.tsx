import { useEffect, useRef, useState, type RefObject } from 'react'
import { MicOff, Pin, PinOff, VideoOff } from 'lucide-react'
import { useSpeaking } from '../media/speaking'
import type { TileColor } from '../media/tileColors'

export function VideoFeed({ track, label, mirror = false, ref, onPlaying }: {
  track: MediaStreamTrack; label: string; mirror?: boolean; ref?: RefObject<HTMLVideoElement | null>; onPlaying?: () => void
}) {
  const localRef = useRef<HTMLVideoElement>(null)
  const videoRef = ref ?? localRef
  const [blocked, setBlocked] = useState(false)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    const element = videoRef.current
    if (!element) return
    let active = true
    setPlaying(false)
    element.srcObject = new MediaStream([track])
    void element.play().then(() => { if (active) setBlocked(false) }).catch(() => { if (active) setBlocked(true) })
    return () => {
      active = false
      element.srcObject = null
    }
  }, [track, videoRef])
  return <>
    <video ref={videoRef} aria-label={label} className={mirror ? 'mirror' : undefined}
      data-playing={playing ? 'true' : 'false'} autoPlay muted playsInline
      onPlaying={() => { setPlaying(true); onPlaying?.() }} />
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

export function Avatar({ name, speaking = false }: { name: string; speaking?: boolean }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase()
  return <span className={speaking ? 'avatar avatar-speaking' : 'avatar'}
    role={speaking ? 'img' : undefined} aria-label={speaking ? 'Speaking' : undefined} aria-hidden={!speaking}>
    {initials || <VideoOff size={25} />}
  </span>
}

function ParticipantAudio({ uid, name, track, mic, getAudioContext, onSpeaking }: {
  uid: string; name: string; track: MediaStreamTrack; mic: boolean
  getAudioContext: () => AudioContext; onSpeaking: (uid: string, speaking: boolean) => void
}) {
  const speaking = useSpeaking(mic ? track : undefined, getAudioContext)
  useEffect(() => { onSpeaking(uid, speaking) }, [uid, speaking, onSpeaking])
  useEffect(() => () => onSpeaking(uid, false), [uid, onSpeaking])
  return <RemoteAudio track={track} label={`${name} audio`} />
}

export function RoomAudio({ tracks, getAudioContext, onSpeaking }: {
  tracks: Array<{ uid: string; name: string; track: MediaStreamTrack; mic: boolean }>
  getAudioContext: () => AudioContext; onSpeaking: (uid: string, speaking: boolean) => void
}) {
  return <div className="room-audio">
    {tracks.map(track => <ParticipantAudio key={track.uid} {...track}
      getAudioContext={getAudioContext} onSpeaking={onSpeaking} />)}
  </div>
}

export function CameraTile({
  name, track, camera, mic, audio, local, status, retry, pinned, onPin, getAudioContext, tileColor = 'sky', viewTransitionName,
  participantUid, remoteSpeaking,
}: {
  name: string; track?: MediaStreamTrack; audio?: MediaStreamTrack; camera: boolean; mic: boolean
  local?: boolean; status?: string; retry?: () => void
  pinned?: boolean; onPin?: () => void
  getAudioContext: () => AudioContext
  tileColor?: TileColor
  viewTransitionName?: string
  participantUid?: string; remoteSpeaking?: boolean
}) {
  const localSpeaking = useSpeaking(local && mic ? audio : undefined, getAudioContext)
  const speaking = local ? localSpeaking : Boolean(remoteSpeaking)
  const PinIcon = pinned ? PinOff : Pin
  const pinLabel = `${pinned ? 'Unpin' : 'Pin'} ${name}`
  return <article className={`camera-tile${pinned ? ' pinned' : ''}${track ? '' : ' tile-card-off'}`}
    data-camera-uid={participantUid}
    data-tile-color={track ? undefined : tileColor}
    style={viewTransitionName ? { viewTransitionName } : undefined}
    aria-label={name}>
    <div className={`tile-frame${track ? '' : ' tile-off'}`}>
      <Avatar name={name} speaking={speaking} />
      {track && <VideoFeed track={track} label={`${name} camera`} mirror={local} />}
      {status && status !== 'Connected' && <div className="tile-status">
        {status === 'Unavailable' && retry ?
          <button onClick={retry}>Retry connection</button> : <span>{status}</span>}
      </div>}
    </div>
    <div className="tile-label">
      <div className="tile-name">
        <span>{name}{local ? ' (you)' : ''}</span>
        {track && <svg className="speaking-bars" width="13" height="13" viewBox="0 0 13 13" fill="currentColor"
          role="img" aria-hidden={!speaking} aria-label={speaking ? 'Speaking' : undefined}>
          <rect x="1" y="4" width="2" height="5" rx="1" />
          <rect x="5.5" y="1.5" width="2" height="10" rx="1" />
          <rect x="10" y="3" width="2" height="7" rx="1" />
        </svg>}
      </div>
      <div className="tile-actions">
        {!mic && <MicOff size={15} role="img" aria-label="Microphone muted" />}
        {!camera && <VideoOff size={15} role="img" aria-label="Camera off" />}
        {onPin && <button type="button" className="tile-pin" aria-label={pinLabel} title={pinLabel} onClick={onPin}>
          <PinIcon size={15} aria-hidden="true" />
        </button>}
      </div>
    </div>
  </article>
}
