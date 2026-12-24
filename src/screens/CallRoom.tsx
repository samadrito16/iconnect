import { useState } from 'react'
import { Check, Copy, Maximize2, MonitorUp, Shrink, Users } from 'lucide-react'
import { CameraTile, RemoteAudio, VideoFeed } from '../components/Media'
import { CallIcon, type CallIconName } from '../components/CallIcon'
import type { CallSession, CallView } from '../call/session'
import { desktopInvite, seats, validRoom } from '../room'
import { desktopApp, desktopWebInvite } from '../config'

export function CallRoom({ view, session, local, name, leave }: {
  view: CallView; session: CallSession; local: MediaStream; name: string; leave: () => void
}) {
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
  const roomId = new URLSearchParams(location.search).get('room')
  const webInvite = desktopWebInvite ? new URL(desktopWebInvite) : undefined
  if (webInvite && validRoom(roomId)) webInvite.searchParams.set('room', roomId)
  const invite = desktopApp && validRoom(roomId)
    ? webInvite?.href ?? desktopInvite(roomId)
    : location.href

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(invite)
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
    {copy === 'manual' && <label className="manual-link">Invite link<input readOnly value={invite} onFocus={event => event.target.select()} /></label>}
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
    <nav className="call-controls" aria-label="Call controls">
      <CallControl icon={audio ? 'mic' : 'mic-off'} label={audio ? 'Mute' : 'Unmute'}
        accessibleLabel={audio ? 'Mute microphone' : 'Unmute microphone'} tone={audio ? 'neutral' : 'off'}
        disabled={!ready} onClick={() => void session.toggle('audio')} />
      <CallControl icon={video ? 'camera' : 'camera-off'} label={video ? 'Camera off' : 'Camera on'}
        accessibleLabel={video ? 'Turn camera off' : 'Turn camera on'} tone={video ? 'neutral' : 'off'}
        disabled={!ready} onClick={() => void session.toggle('video')} />
      <CallControl icon={view.screen ? 'stop-share' : 'share'} label={view.screen ? 'Stop sharing' : 'Share screen'}
        tone={view.screen ? 'sharing' : 'neutral'} disabled={!ready || !canShare || view.sharing || Boolean(presenter && presenter.uid !== uid)}
        onClick={() => view.screen ? void session.stopSharing() : void session.share()} />
      <CallControl icon="leave" label="Leave" tone="leave" onClick={leave} />
    </nav>
  </main>
}

function CallControl({ icon, label, accessibleLabel, tone, disabled, onClick }: {
  icon: CallIconName; label: string; accessibleLabel?: string
  tone: 'neutral' | 'off' | 'sharing' | 'leave'; disabled?: boolean; onClick: () => void
}) {
  return <button type="button" className={`call-control ${tone}`} aria-label={accessibleLabel} disabled={disabled} onClick={onClick}>
    <span className="control-icon"><CallIcon name={icon} /></span>
    <span className="control-label">{label}</span>
  </button>
}
