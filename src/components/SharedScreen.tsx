import { useEffect, useRef, useState } from 'react'
import { Maximize2, MonitorUp, ZoomIn } from 'lucide-react'
import { RemoteAudio, VideoFeed } from './Media'

export function SharedScreen({ name, videoTrack, audioTrack, reconnecting }: {
  name: string; videoTrack?: MediaStreamTrack; audioTrack?: MediaStreamTrack; reconnecting: boolean
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  const fullscreenButton = useRef<HTMLButtonElement>(null)
  const [fullscreenError, setFullscreenError] = useState('')
  const [zoom, setZoom] = useState(1)

  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    frame.scrollLeft = (frame.scrollWidth - frame.clientWidth) / 2
    frame.scrollTop = (frame.scrollHeight - frame.clientHeight) / 2
  }, [zoom])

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
      <button type="button" className="screen-zoom-button" disabled={!videoTrack}
        aria-label={`Change shared screen zoom (currently ${zoom}×)`} title="Cycle zoom and scroll to pan"
        onClick={() => setZoom(value => value === 3 ? 1 : value + 1)}>
        <ZoomIn size={16} /> {zoom}×
      </button>
      <button ref={fullscreenButton} type="button" className="icon-button" aria-label="Fullscreen shared screen"
        title="Fullscreen" disabled={!videoTrack} onClick={() => void enterFullscreen()}>
        <Maximize2 size={17} />
      </button>
    </div>
    <div ref={frameRef} className="screen-frame" tabIndex={zoom > 1 ? 0 : undefined}
      aria-label={zoom > 1 ? 'Zoomed shared screen, scroll to pan' : undefined}>
      <div className="screen-canvas" style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}>
        {videoTrack && <VideoFeed ref={videoRef} track={videoTrack} label="Shared screen video" />}
      </div>
      {reconnecting ? <p className="screen-reconnecting" role="status">Reconnecting to the shared screen…</p> :
        !videoTrack && <p>Connecting to the shared screen…</p>}
      {audioTrack && <RemoteAudio track={audioTrack} label="shared audio" />}
    </div>
    {fullscreenError && <p className="screen-fullscreen-error" role="status">{fullscreenError}</p>}
  </section>
}
