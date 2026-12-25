import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronDown, Clock, Copy, Users } from 'lucide-react'
import { CameraTile } from '../components/Media'
import { CallIcon, type CallIconName } from '../components/CallIcon'
import { SharedScreen } from '../components/SharedScreen'
import { ConnectionStats } from '../components/ConnectionStats'
import { formatMeetingDuration } from '../call/duration'
import type { CallSession, CallView } from '../call/session'
import { useCallAudioContext } from '../media/speaking'
import { assignTileColors } from '../media/tileColors'
import type { CallSettings } from '../settings'
import { seats } from '../room'

export function CallRoom({ view, session, local, name, invite, settings, settingsButton, leave }: {
  view: CallView; session: CallSession; local: MediaStream; name: string; invite: string; settings: CallSettings
  settingsButton: ReactNode; leave: () => void
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle')
  const [statsOpen, setStatsOpen] = useState(false)
  const [pinnedUid, setPinnedUid] = useState<string | null>(null)
  const startedAt = useRef<number | null>(null)
  const [elapsedSeconds, setElapsedSeconds] = useState(0)
  const getAudioContext = useCallAudioContext()
  const statsId = useId()
  const { roster, peers, uid, stage, notice } = view
  const members = seats.flatMap(seat => roster[seat] ? [roster[seat]!] : [])
  const remoteMembers = members.filter(member => member.uid !== uid)
  const participantIds = uid && !members.some(member => member.uid === uid)
    ? [uid, ...members.map(member => member.uid)]
    : members.map(member => member.uid)
  const tileColors = assignTileColors(participantIds)
  const pinnedMember = remoteMembers.find(member => member.uid === pinnedUid)
  if (pinnedUid && !pinnedMember) setPinnedUid(null)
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

  useEffect(() => {
    if (ready && startedAt.current === null) startedAt.current = Date.now()
    if (startedAt.current === null) return
    const anchor = startedAt.current
    const timer = setInterval(() => {
      setElapsedSeconds(Math.floor((Date.now() - anchor) / 1000))
    }, 1000)
    return () => clearInterval(timer)
  }, [ready])

  const elapsed = formatMeetingDuration(elapsedSeconds)
  const statusMessage = notice ?? (ready ? undefined : stage)
  const hasScreen = Boolean(presenter || view.screen)
  const pinLayout = Boolean(pinnedMember && !hasScreen)
  const solo = members.length <= 1
  const group = members.length >= 3
  const showStats = settings.showStats || new URLSearchParams(location.search).get('stats') === '1'

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(invite)
      setCopy('copied')
    } catch {
      setCopy('manual')
    }
  }

  return <>
    <header className="site-header call-header">
      <div className="call-heading">
        <h1 className="room-count"><Users size={16} aria-hidden="true" /> {members.length} / {seats.length} participants</h1>
        <span className="meeting-timer" aria-label={`Meeting time ${elapsed}`}>
          <Clock size={14} aria-hidden="true" />
          <span>{elapsed}</span>
        </span>
      </div>
      <div className="call-header-actions">
        {showStats && <button type="button" className="button secondary" aria-expanded={statsOpen}
          aria-controls={statsId} onClick={() => setStatsOpen(open => !open)}>
          <ChevronDown size={16} aria-hidden="true" /> <span>Connection stats</span>
        </button>}
        <button type="button" className="button secondary" onClick={() => void copyLink()}>
          {copy === 'copied' ? <Check size={16} /> : <Copy size={16} />} <span>{copy === 'copied' ? 'Link copied' : 'Copy invite'}</span>
        </button>
        {settingsButton}
      </div>
    </header>
    <main className={`call${solo ? ' solo-call' : ''}${group ? ' group-call' : ''}${hasScreen ? ' screen-share' : ''}${pinLayout ? ' pinned-call' : ''}`}>
      {showStats && <div className="stats-overlay" id={statsId} hidden={!statsOpen}>
        {statsOpen && <ConnectionStats members={remoteMembers} peers={peers} retry={uid => session.retryPeer(uid)} />}
      </div>}
      {statusMessage && <div className="call-notice" role="status">{statusMessage}{stage === 'Disconnected' && <button className="button secondary" onClick={() => session.retry()}>Retry join</button>}</div>}
      {copy === 'manual' && <label className="manual-link">Invite link<input readOnly value={invite} onFocus={event => event.target.select()} /></label>}
      <div className={`call-stage${hasScreen ? ' presenting' : ''}`}>
        {hasScreen && <SharedScreen name={presenterName ?? name} videoTrack={screenVideo} audioTrack={screenAudio}
          reconnecting={screenReconnecting} />}
        <section className="call-grid" aria-label="Participants" tabIndex={hasScreen ? 0 : undefined}>
          <CameraTile name={name} track={video} camera={Boolean(video)} mic={Boolean(audio)} audio={audio}
            getAudioContext={getAudioContext} tileColor={uid ? tileColors[uid] : undefined} local />
          {remoteMembers.map(member => {
            const peer = peers[member.uid]
            return <CameraTile key={member.uid} name={member.name}
              track={member.camera ? peer?.tracks.camera : undefined}
              camera={member.camera} audio={peer?.tracks.mic} mic={member.mic} status={peer?.status ?? 'Connecting'}
              getAudioContext={getAudioContext}
              tileColor={tileColors[member.uid]}
              pinned={pinnedMember?.uid === member.uid}
              onPin={() => setPinnedUid(current => current === member.uid ? null : member.uid)}
              retry={() => session.retryPeer(member.uid)} />
          })}
        </section>
      </div>
      {!canShare && <p className="share-note">You can view shared screens here. To present, open the room in a supported desktop browser.</p>}
      <nav className="call-controls" aria-label="Call controls">
        <CallControl icon={audio ? 'mic' : 'mic-off'} label={audio ? 'Mute' : 'Unmute'}
          accessibleLabel={audio ? 'Mute microphone' : 'Unmute microphone'} tone={audio ? 'neutral' : 'off'}
          disabled={!ready} onClick={() => void session.toggle('audio')} />
        <CallControl icon={video ? 'camera' : 'camera-off'} label={video ? 'Camera on' : 'Camera off'}
          accessibleLabel={video ? 'Turn camera off' : 'Turn camera on'} tone={video ? 'neutral' : 'off'}
          disabled={!ready} onClick={() => void session.toggle('video')} />
        <CallControl icon={view.screen ? 'stop-share' : 'share'} label={view.screen ? 'Stop sharing' : 'Share screen'}
          tone={view.screen ? 'sharing' : 'neutral'}
          disabled={view.sharing || (!view.screen && (!ready || !canShare || Boolean(presenter && presenter.uid !== uid)))}
          onClick={() => view.screen ? void session.stopSharing() : void session.share()} />
        <CallControl icon="leave" label="Leave" tone="leave" onClick={leave} />
      </nav>
    </main>
  </>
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
