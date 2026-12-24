import { useState } from 'react'
import { Activity, Check, Copy, Maximize2, Mic, MicOff, MonitorUp, PhoneOff, Shrink, Users, Video, VideoOff } from 'lucide-react'
import { CameraTile, RemoteAudio, VideoFeed } from '../components/Media'
import type { CallSession, CallView } from '../call/session'
import { seats } from '../room'

export function CallRoom({ view, session, local, name, leave }: {
  view: CallView; session: CallSession; local: MediaStream; name: string; leave: () => void
}) {
  const [stats, setStats] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle')
  const { roster, peers, uid, stage, notice } = view
  const members = seats.flatMap(seat => roster[seat] ? [roster[seat]!] : [])
  const presenter = view.presenter && roster[view.presenter.seat]?.uid === view.presenter.uid ? view.presenter : null
  const presenterName = members.find(member => member.uid === presenter?.uid)?.name
  const screenVideo = view.screen?.getVideoTracks()[0] ?? (presenter ? peers[presenter.uid]?.tracks.screen : undefined)
  const screenAudio = presenter && presenter.uid !== uid ? peers[presenter.uid]?.tracks.screenAudio : undefined
  const video = local.getVideoTracks().find(track => track.enabled && track.readyState === 'live')
  const audio = local.getAudioTracks().find(track => track.enabled && track.readyState === 'live')
  const canShare = Boolean(navigator.mediaDevices?.getDisplayMedia)
  const ready = stage === 'In call'
  const hasScreen = Boolean(presenter || view.screen)

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(location.href)
      setCopy('copied')
    } catch {
      setCopy('manual')
    }
  }

  return <main className="call">
    <header className="room-heading">
      <div>
        <h1>Call room</h1>
        <div className="room-meta">
          <span className={`connection-label${ready ? ' live' : ''}`}>{ready ? 'Live room' : stage}</span>
          <span className="room-count"><Users size={15} aria-hidden="true" /> {members.length} / 4 participants</span>
        </div>
      </div>
      <button className="button secondary" onClick={() => void copyLink()}>
        {copy === 'copied' ? <Check size={16} /> : <Copy size={16} />} <span>{copy === 'copied' ? 'Link copied' : 'Copy invite'}</span>
      </button>
    </header>
    {notice && <div className="call-notice" role="status">{notice}{stage === 'Disconnected' && <button className="button secondary" onClick={() => session.retry()}>Retry join</button>}</div>}
    {copy === 'manual' && <label className="manual-link">Invite link<input readOnly value={location.href} onFocus={event => event.target.select()} /></label>}
    <nav className="call-controls" aria-label="Call controls">
      <div className="device-controls">
        <button className={`button control${audio ? '' : ' off'}`} aria-label={audio ? 'Mute microphone' : 'Unmute microphone'}
          disabled={!ready} onClick={() => void session.toggle('audio')}>{audio ? <Mic size={18} /> : <MicOff size={18} />} <span>{audio ? 'Mute' : 'Unmute'}</span></button>
        <button className={`button control${video ? '' : ' off'}`} aria-label={video ? 'Turn camera off' : 'Turn camera on'}
          disabled={!ready} onClick={() => void session.toggle('video')}>{video ? <Video size={18} /> : <VideoOff size={18} />} <span>{video ? 'Camera off' : 'Camera on'}</span></button>
        <button className={`button control${view.screen ? ' sharing' : ''}`} disabled={!ready || !canShare || view.sharing || Boolean(presenter && presenter.uid !== uid)}
          onClick={() => view.screen ? void session.stopSharing() : void session.share()}>
          <MonitorUp size={18} /> <span>{view.screen ? 'Stop sharing' : 'Share screen'}</span>
        </button>
      </div>
      <div className="room-controls">
        <button className="button control" aria-pressed={stats} aria-controls={stats ? 'connection-stats' : undefined}
          onClick={() => setStats(!stats)}><Activity size={18} /> <span>Stats</span></button>
        <button className="button danger" onClick={leave}><PhoneOff size={17} /> <span>Leave</span></button>
      </div>
    </nav>
    <div className={`call-stage${hasScreen ? ' presenting' : ''}${hasScreen && expanded ? ' expanded' : ''}`}>
      {hasScreen && <section className="screen-stage" aria-label="Shared screen">
        <div className="screen-head"><MonitorUp size={17} /><span>{presenterName ?? name} is sharing</span>
          <button className="icon-button" aria-label={expanded ? 'Restore layout' : 'Expand shared screen'} onClick={() => setExpanded(!expanded)}>
            {expanded ? <Shrink size={17} /> : <Maximize2 size={17} />}
          </button>
        </div>
        <div className="screen-frame">
          {screenVideo ? <VideoFeed track={screenVideo} label="Shared screen video" /> : <p>Connecting to the shared screen…</p>}
          {screenAudio && <RemoteAudio track={screenAudio} label="shared audio" />}
        </div>
      </section>}
      <section className={`call-grid${members.length <= 1 ? ' solo' : ''}`} aria-label="Participants">
        <CameraTile name={name} track={video} mic={Boolean(audio)} local />
        {members.filter(member => member.uid !== uid).map(member => {
          const peer = peers[member.uid]
          return <CameraTile key={member.uid} name={member.name}
            track={member.camera ? peer?.tracks.camera : undefined}
            audio={peer?.tracks.mic} mic={member.mic} status={peer?.status ?? 'Connecting'}
            retry={() => session.retryPeer(member.uid)} />
        })}
      </section>
    </div>
    {ready && members.length === 1 && <p className="waiting" role="status">Waiting for others to join.</p>}
    {!canShare && <p className="share-note">You can view shared screens here. To present, open the room in a supported desktop browser.</p>}
    {stats && <section id="connection-stats" className="stats-panel" aria-label="Connection statistics">
      <div className="stats-head"><h2>Connection stats</h2><button className="button secondary" onClick={() => setStats(false)}>Close stats</button></div>
      <p>Camera capture {video?.getSettings().width && video?.getSettings().height ?
        `${video.getSettings().width} × ${video.getSettings().height}` : '—'}</p>
      {members.length < 2 && <p>Peer statistics appear after someone joins.</p>}
      {members.filter(member => member.uid !== uid).map(member => {
        const report = peers[member.uid]?.stats
        return <div className="stats-peer" key={member.uid}>
          <h3>{member.name} <span>{report?.route ?? '—'} · RTT {report?.rtt !== undefined ? `${Math.round(report.rtt)} ms` : '—'}</span></h3>
          {report?.video.map((video, index) => <div className="stats-row" key={`${video.mid}-${video.direction}-${index}`}>
            <span>{video.direction} {video.role === 'screen' ? 'screen' : video.role === 'camera' ? 'camera' : 'video'}</span>
            <span>{video.width && video.height ? `${video.width} × ${video.height}` : '—'}</span>
            <span>{video.fps === undefined ? '—' : `${video.fps.toFixed(0)} fps`}</span>
            <span>{video.mbps === undefined ? '—' : `${video.mbps.toFixed(2)} Mbps`}</span>
          </div>)}
        </div>
      })}
    </section>}
  </main>
}
