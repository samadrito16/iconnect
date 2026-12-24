import { useState } from 'react'
import { Activity, Check, Copy, Users } from 'lucide-react'
import { CameraTile } from '../components/Media'
import { CallIcon, type CallIconName } from '../components/CallIcon'
import { SharedScreen } from '../components/SharedScreen'
import { StatsOverlay } from '../components/StatsOverlay'
import type { CallSession, CallView } from '../call/session'
import type { CallSettings } from '../settings'
import { desktopInvite, seats, validRoom } from '../room'
import { desktopApp, desktopWebInvite } from '../config'

export function CallRoom({ view, session, local, name, settings, leave, setShowStats }: {
  view: CallView; session: CallSession; local: MediaStream; name: string; settings: CallSettings; leave: () => void
  setShowStats: (show: boolean) => void
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle')
  const { roster, peers, uid, stage, notice } = view
  const members = seats.flatMap(seat => roster[seat] ? [roster[seat]!] : [])
  const remoteMembers = members.filter(member => member.uid !== uid)
  const presenter = view.presenter && roster[view.presenter.seat]?.uid === view.presenter.uid ? view.presenter : null
  const presenterName = members.find(member => member.uid === presenter?.uid)?.name
  const presenterPeer = presenter && presenter.uid !== uid ? peers[presenter.uid] : undefined
  const screenVideo = view.screen?.getVideoTracks()[0] ?? presenterPeer?.tracks.screen
  const screenAudio = presenterPeer?.tracks.screenAudio
  const screenReconnecting = stage === 'Reconnecting' || presenterPeer?.status === 'Reconnecting' ||
    presenterPeer?.status === 'Unavailable'
  const video = local.getVideoTracks().find(track => track.enabled && track.readyState === 'live')
  const audio = local.getAudioTracks().find(track => track.enabled && track.readyState === 'live')
  const canShare = Boolean(navigator.mediaDevices?.getDisplayMedia)
  const ready = stage === 'In call'
  const hasScreen = Boolean(presenter || view.screen)
  const inviteUrl = new URL(location.href)
  const roomId = inviteUrl.searchParams.get('room')
  const showStats = settings.showStats || inviteUrl.searchParams.get('stats') === '1'
  inviteUrl.searchParams.delete('stats')
  const webInvite = desktopWebInvite ? new URL(desktopWebInvite) : undefined
  if (webInvite && validRoom(roomId)) webInvite.searchParams.set('room', roomId)
  const invite = desktopApp && validRoom(roomId)
    ? webInvite?.href ?? desktopInvite(roomId)
    : inviteUrl.href

  function toggleStats() {
    if (inviteUrl.searchParams.has('stats')) {
      const current = new URL(location.href)
      current.searchParams.delete('stats')
      history.replaceState(null, '', current)
    }
    setShowStats(!showStats)
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(invite)
      setCopy('copied')
    } catch {
      setCopy('manual')
    }
  }

  return <main className={`call${hasScreen ? ' screen-share' : ''}`}>
    <header className="room-heading">
      <div>
        <h1>Call room</h1>
        <div className="room-meta">
          <span className={`connection-label${ready ? ' live' : ''}`}>{ready ? 'Live room' : stage}</span>
          <span className="room-count"><Users size={15} aria-hidden="true" /> {members.length} / 4 participants</span>
        </div>
      </div>
      <div className="room-actions">
        <button type="button" className="button secondary" aria-pressed={showStats} onClick={toggleStats}>
          <Activity size={16} aria-hidden="true" /> <span>{showStats ? 'Hide stats' : 'Show stats'}</span>
        </button>
        <button className="button secondary" onClick={() => void copyLink()}>
          {copy === 'copied' ? <Check size={16} /> : <Copy size={16} />} <span>{copy === 'copied' ? 'Link copied' : 'Copy invite'}</span>
        </button>
      </div>
    </header>
    {notice && <div className="call-notice" role="status">{notice}{stage === 'Disconnected' && <button className="button secondary" onClick={() => session.retry()}>Retry join</button>}</div>}
    {copy === 'manual' && <label className="manual-link">Invite link<input readOnly value={invite} onFocus={event => event.target.select()} /></label>}
    <div className={`call-stage${hasScreen ? ' presenting' : ''}`}>
      {hasScreen && <SharedScreen name={presenterName ?? name} videoTrack={screenVideo} audioTrack={screenAudio}
        reconnecting={screenReconnecting} />}
      <section className={`call-grid${members.length <= 1 ? ' solo' : ''}`} aria-label="Participants"
        tabIndex={hasScreen ? 0 : undefined}>
        <CameraTile name={name} track={video} mic={Boolean(audio)} local />
        {remoteMembers.map(member => {
          const peer = peers[member.uid]
          return <CameraTile key={member.uid} name={member.name}
            track={member.camera ? peer?.tracks.camera : undefined}
            audio={peer?.tracks.mic} mic={member.mic} status={peer?.status ?? 'Connecting'}
            retry={() => session.retryPeer(member.uid)} />
        })}
      </section>
      {showStats && <StatsOverlay members={remoteMembers} peers={peers} settings={settings} retry={uid => session.retryPeer(uid)} />}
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
        tone={view.screen ? 'sharing' : 'neutral'}
        disabled={view.sharing || (!view.screen && (!ready || !canShare || Boolean(presenter && presenter.uid !== uid)))}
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
