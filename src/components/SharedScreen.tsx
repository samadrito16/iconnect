import { useEffect, useRef, useState } from 'react'
import { Maximize2, MonitorUp } from 'lucide-react'
import { RemoteAudio, VideoFeed } from './Media'

export function SharedScreen({ name, videoTrack, audioTrack, reconnecting }: {
  name: string; videoTrack?: MediaStreamTrack; audioTrack?: MediaStreamTrack; reconnecting: boolean
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const fullscreenButton = useRef<HTMLButtonElement>(null)
  const [fullscreenError, setFullscreenError] = useState('')

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const syncControls = () => {
      video.controls = document.fullscreenElement === video
      if (!video.controls) fullscreenButton.current?.focus({ preventScroll: true })
    }
    video.addEventListener('fullscreenchange', syncControls)
    return () => video.removeEventListener('fullscreenchange', syncControls)
  }, [videoTrack])

  async function enterFullscreen() {
    const video = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null
    if (!video) return
    setFullscreenError('')
    try {
      if (document.fullscreenEnabled && video.requestFullscreen) {
        await video.requestFullscreen()
      } else if (video.webkitEnterFullscreen) {
        video.webkitEnterFullscreen()
      } else {
        setFullscreenError('Fullscreen is unavailable in this browser.')
      }
    } catch {
      setFullscreenError('Couldn’t open fullscreen.')
    }
  }

  return <section className="screen-stage" aria-label="Shared screen">
    <div className="screen-head">
      <MonitorUp size={17} /><span>{name} is sharing</span>
      <button ref={fullscreenButton} type="button" className="icon-button" aria-label="Fullscreen shared screen"
        title="Fullscreen" disabled={!videoTrack} onClick={() => void enterFullscreen()}>
        <Maximize2 size={17} />
      </button>
    </div>
    <div className="screen-frame">
      {videoTrack && <VideoFeed ref={videoRef} track={videoTrack} label="Shared screen video" />}
      {reconnecting ? <p className="screen-reconnecting" role="status">Reconnecting to the shared screen…</p> :
        !videoTrack && <p>Connecting to the shared screen…</p>}
      {audioTrack && <RemoteAudio track={audioTrack} label="shared audio" />}
    </div>
    {fullscreenError && <p className="screen-fullscreen-error" role="status">{fullscreenError}</p>}
  </section>
}
