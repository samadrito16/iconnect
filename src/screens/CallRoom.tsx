import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type DragEvent, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { Check, ChevronDown, MailOpen, Upload, Users } from 'lucide-react'
import { CameraTile, RoomAudio } from '../components/Media'
import { CallIcon, type CallIconName } from '../components/CallIcon'
import { ChatPanel } from '../components/ChatPanel'
import { SharedScreen } from '../components/SharedScreen'
import { ConnectionStats } from '../components/ConnectionStats'
import { formatMeetingDuration } from '../call/duration'
import { cameraLayoutFor, type CameraLayoutMode } from '../call/cameraLayout'
import type { CallSession, CallView } from '../call/session'
import { useCallAudioContext } from '../media/speaking'
import { roomTileColors } from '../media/tileColors'
import { presentingCameraMaxHeight, type CallSettings } from '../settings'
import type { CameraRid } from '../webrtc/sfuProtocol'
import { seats } from '../room'

function galleryDimensions(count: number, minCols = 2) {
  if (count < 1) return undefined
  const cols = count >= 10 ? 4 : count >= 5 ? 3 : Math.max(minCols, Math.min(2, count))
  return { cols, rows: Math.ceil(count / cols) }
}

export function CallRoom({ view, session, local, name, invite, settings, settingsButton, leave }: {
  view: CallView; session: CallSession; local: MediaStream; name: string; invite: string; settings: CallSettings
  settingsButton: ReactNode; leave: () => void
}) {
  const [copy, setCopy] = useState<'idle' | 'copied' | 'manual'>('idle')
  const [statsOpen, setStatsOpen] = useState(false)
  const [chatOpen, setChatOpen] = useState(false)
  const [readChatCount, setReadChatCount] = useState(0)
  const [draggingFiles, setDraggingFiles] = useState(false)
  const dragDepth = useRef(0)
  const chatButton = useRef<HTMLButtonElement>(null)
  const [pinnedUid, setPinnedUid] = useState<string | null>(null)
  const [speakers, setSpeakers] = useState<string[]>([])
  const [galleryShare, setGalleryShare] = useState<string>()
  const [visibility, setVisibility] = useState<{ key: string; ids: ReadonlySet<string> }>()
  const stageRef = useRef<HTMLDivElement>(null)
  const onSpeaking = useCallback((uid: string, speaking: boolean) => {
    setSpeakers(current => current.includes(uid) === speaking ? current :
      speaking ? [...current, uid] : current.filter(id => id !== uid))
  }, [])
  const startedAt = useRef<number | null>(null)
  const [{ wallTime, elapsedSeconds }, setMeetingTime] = useState(() => ({ wallTime: new Date(), elapsedSeconds: 0 }))
  const getAudioContext = useCallAudioContext()
  const statsId = useId()
  const chatId = useId()
  const { roster, peers, uid, stage, notice, messages, receivedChatCount, localStats } = view
  const unreadCount = chatOpen ? 0 : receivedChatCount - readChatCount
  const members = seats.flatMap(seat => roster[seat] ? [roster[seat]!] : [])
  const remoteMembers = members.filter(member => member.uid !== uid)
  const tileColors = roomTileColors(roster, uid)
  const pinnedMember = remoteMembers.find(member => member.uid === pinnedUid)
  const activePin = pinnedMember ?? null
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
    if (ready && startedAt.current === null) startedAt.current = performance.now()
    const anchor = startedAt.current
    const tick = () => setMeetingTime({
      wallTime: new Date(),
      elapsedSeconds: anchor === null ? 0 : (performance.now() - anchor) / 1000,
    })
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [ready])

  useEffect(() => {
    if (copy !== 'copied') return
    const timer = setTimeout(() => setCopy('idle'), 2_000)
    return () => clearTimeout(timer)
  }, [copy])

  const elapsed = formatMeetingDuration(elapsedSeconds)
  const statusMessage = notice ?? (view.sfuRetrying ? 'Reconnecting to Cloudflare media…' : ready ? undefined : stage)
  const hasScreen = Boolean(presenter || view.screen)
  const pinLayout = Boolean(activePin && !hasScreen)
  const solo = members.length <= 1
  const group = members.length >= 3
  const many = members.length >= 5
  const activeSpeaker = speakers.find(speaker => remoteMembers.some(member => member.uid === speaker && member.mic))
  const shareKey = hasScreen ? (presenter?.uid ?? uid) : undefined
  const focusAvailable = many && shareKey !== undefined
  const focus = focusAvailable && galleryShare !== shareKey
  const focusedIds = new Set([presenter?.uid, activePin?.uid, activeSpeaker])
  const remoteAudioTracks = remoteMembers.flatMap(member => {
    const track = peers[member.uid]?.tracks.mic
    return track ? [{ uid: member.uid, name: member.name, track, mic: member.mic }] : []
  })
  const showStats = settings.showStats || new URLSearchParams(location.search).get('stats') === '1'

  const tileTransitionName = (id: string) => `tile-${id.replace(/[^a-zA-Z0-9_-]/g, '_')}`
  function runViewTransition(update: () => void) {
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown }
    if (typeof doc.startViewTransition === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      doc.startViewTransition(() => flushSync(update))
    } else {
      update()
    }
  }

  const localTile = {
    key: uid || 'local',
    cameraOn: Boolean(video),
    element: <CameraTile key={uid || 'local'} name={name} track={video} camera={Boolean(video)} mic={Boolean(audio)} audio={audio}
      getAudioContext={getAudioContext} tileColor={uid ? tileColors[uid] : undefined}
      viewTransitionName={tileTransitionName(uid || 'local')} local />,
  }
  const shownMembers = focus ? remoteMembers.filter(member => focusedIds.has(member.uid)) : remoteMembers
  const remoteTiles = shownMembers.map(member => {
    const peer = peers[member.uid]
    return {
      key: member.uid,
      cameraOn: member.camera,
      element: <CameraTile key={member.uid} name={member.name}
        track={member.camera ? peer?.tracks.camera : undefined}
        camera={member.camera} participantUid={member.uid} remoteSpeaking={speakers.includes(member.uid)} mic={member.mic} status={peer?.status ?? 'Connecting'}
        getAudioContext={getAudioContext}
        tileColor={tileColors[member.uid]}
        viewTransitionName={tileTransitionName(member.uid)}
        pinned={pinnedMember?.uid === member.uid}
        onPin={() => runViewTransition(() => setPinnedUid(current => current === member.uid ? null : member.uid))}
        retry={() => session.retryPeer(member.uid)} />,
    }
  })
  const allTiles = [localTile, ...remoteTiles]
  const onTiles = allTiles.filter(tile => tile.cameraOn)
  const offTiles = allTiles.filter(tile => !tile.cameraOn)
  const spotlightLayout = !hasScreen && !pinLayout && !solo && onTiles.length === 1 && offTiles.length >= 1
  const splitCameraLayout = !hasScreen && !pinLayout && !solo && onTiles.length >= 2 && offTiles.length >= 1
  const presentingStage = hasScreen || spotlightLayout

  const cameraIds = shownMembers.filter(member => member.camera).map(member => member.uid)
  const visibilityKey = `${JSON.stringify(cameraIds)}:${hasScreen}:${pinLayout}:${spotlightLayout}:${splitCameraLayout}:${chatOpen}`
  const visibleIds = visibility?.key === visibilityKey ? visibility.ids : undefined
  const prominentUid = activePin?.uid ?? (spotlightLayout ? onTiles[0].key : undefined)
  const activeCameraCount = onTiles.length
  const layoutMode: CameraLayoutMode = pinLayout ? 'pinned'
    : hasScreen ? 'presenting'
    : spotlightLayout || activeCameraCount <= 4 ? 'full'
    : 'gallery'
  const presentingHeight = presentingCameraMaxHeight(settings.presentingCameraHeight)
  const presentingRid: CameraRid = settings.presentingCameraHeight === 'full' || presentingHeight === 720 ? 'a'
    : presentingHeight === 480 ? 'b' : 'c'
  const layout = cameraLayoutFor(
    cameraIds,
    visibleIds,
    new Set([prominentUid].filter((id): id is string => Boolean(id))),
    activeSpeaker,
    layoutMode,
    presentingRid,
  )
  const galleryDims = !hasScreen && !pinLayout && !solo && !spotlightLayout && !splitCameraLayout && allTiles.length >= 2
    ? galleryDimensions(allTiles.length) : undefined
  const galleryCols = galleryDims?.cols
  const galleryStyle = galleryDims ? ({ '--gallery-rows': galleryDims.rows } as CSSProperties) : undefined
  const onGroupDims = splitCameraLayout && !hasScreen && !pinLayout && !solo ? galleryDimensions(onTiles.length) : undefined
  const offGroupDims = splitCameraLayout && !hasScreen && !pinLayout && !solo ? galleryDimensions(offTiles.length, 2) : undefined
  const onGroupCols = onGroupDims?.cols
  const offGroupCols = offGroupDims?.cols
  const onGroupStyle = onGroupDims ? ({ '--gallery-rows': onGroupDims.rows } as CSSProperties) : undefined
  const offGroupStyle = offGroupDims ? ({ '--gallery-rows': offGroupDims.rows } as CSSProperties) : undefined
  const splitGridStyle = onGroupDims && offGroupDims ? ({
    '--split-cols': Math.max(onGroupDims.cols, offGroupDims.cols),
    '--split-rows': onGroupDims.rows + offGroupDims.rows,
    '--split-on-rows': onGroupDims.rows,
    '--split-off-rows': offGroupDims.rows,
  } as CSSProperties) : undefined
  const spotlightCols = spotlightLayout ? (offTiles.length >= 5 ? 2 : 1) : undefined
  const spotlightStyle = spotlightLayout && spotlightCols
    ? ({ '--spotlight-rows': Math.ceil(offTiles.length / spotlightCols) } as CSSProperties) : undefined
  const pinnedGridStyle = pinLayout
    ? ({ '--pinned-rows': Math.max(1, allTiles.length - 1) } as CSSProperties) : undefined
  const gridStyle = galleryStyle ?? splitGridStyle ?? spotlightStyle ?? pinnedGridStyle

  useEffect(() => {
    if (!hasScreen) setGalleryShare(undefined)
  }, [hasScreen])

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined' || !stageRef.current) return
    const visible = new Set<string>()
    let debounce: ReturnType<typeof setTimeout> | undefined
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.cameraUid
        if (!id) continue
        if (entry.isIntersecting && entry.intersectionRatio >= 0.1) visible.add(id)
        else visible.delete(id)
      }
      clearTimeout(debounce)
      debounce = setTimeout(() => setVisibility({ key: visibilityKey, ids: new Set(visible) }), 200)
    }, { threshold: [0, 0.1] })
    const cameras = stageRef.current.querySelectorAll('[data-camera-uid]')
    for (const camera of cameras) observer.observe(camera)
    return () => {
      observer.disconnect()
      clearTimeout(debounce)
    }
  }, [visibilityKey])

  const pinnedUidForLayout = activePin?.uid
  useEffect(() => {
    session.setCameraLayout(layout, pinnedUidForLayout ? [pinnedUidForLayout] : [])
  }, [layout, pinnedUidForLayout, session])

  function closeChat() {
    setReadChatCount(receivedChatCount)
    setChatOpen(false)
    requestAnimationFrame(() => chatButton.current?.focus())
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(invite)
      setCopy('copied')
    } catch {
      setCopy('manual')
    }
  }

  function hasDraggedFiles(event: DragEvent) {
    return Array.from(event.dataTransfer?.types ?? []).includes('Files')
  }

  function onDragEnter(event: DragEvent) {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDraggingFiles(true)
  }

  function onDragOver(event: DragEvent) {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  function onDragLeave(event: DragEvent) {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDraggingFiles(false)
  }

  function onDrop(event: DragEvent) {
    if (!hasDraggedFiles(event)) return
    event.preventDefault()
    dragDepth.current = 0
    setDraggingFiles(false)
    const files = Array.from(event.dataTransfer.files)
    if (!files.length) return
    setReadChatCount(receivedChatCount)
    setChatOpen(true)
    void session.sendFiles(files)
  }

  return <>
    <header className="site-header call-header">
      <div className="call-heading">
        <h1 className="room-count" aria-label={`${members.length} ${members.length === 1 ? 'participant' : 'participants'}`}>
          <Users size={16} aria-hidden="true" />{members.length}
        </h1>
        <span className="meeting-timer" aria-label={`Meeting time ${elapsed}`}>
          <MeetingClock time={wallTime} />
          <span>{elapsed}</span>
        </span>
      </div>
      <div className="call-header-actions">
        {showStats && <button type="button" className="button secondary" aria-expanded={statsOpen}
          aria-controls={statsId} onClick={() => setStatsOpen(open => !open)}>
          <ChevronDown size={16} aria-hidden="true" /> <span>Connection stats</span>
        </button>}
        <button type="button" className="button header-icon" aria-label="Copy invite link"
          title={copy === 'copied' ? 'Link copied' : 'Copy invite link'} onClick={() => void copyLink()}>
          {copy === 'copied' ? <Check size={18} aria-hidden="true" /> : <MailOpen size={18} aria-hidden="true" />}
        </button>
        <span className="sr-only" role="status">{copy === 'copied' ? 'Link copied' : ''}</span>
        {focusAvailable && <button type="button" className="button secondary"
          onClick={() => setGalleryShare(focus ? shareKey : undefined)}>
          {focus ? 'Show everyone' : 'Focus on presentation'}
        </button>}
        {settingsButton}
      </div>
    </header>
    <main className={`call${solo ? ' solo-call' : ''}${group ? ' group-call' : ''}${many ? ' many-call' : ''}${hasScreen ? ' screen-share' : ''}${pinLayout ? ' pinned-call' : ''}${chatOpen ? ' chat-open' : ''}${draggingFiles ? ' call-dragging' : ''}`}
      onDragEnter={onDragEnter} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <RoomAudio tracks={remoteAudioTracks} getAudioContext={getAudioContext} onSpeaking={onSpeaking} />
      <div className="call-drop-overlay" data-open={draggingFiles} hidden={!draggingFiles} aria-hidden="true">
        <div className="call-drop-card">
          <Upload size={28} aria-hidden="true" />
          <span>Drop to share</span>
        </div>
      </div>
      <div className="call-main">
        {showStats && <div className="stats-overlay" id={statsId} hidden={!statsOpen}>
          {statsOpen && <ConnectionStats members={remoteMembers} peers={peers} localStats={localStats} retry={uid => session.retryPeer(uid)} />}
        </div>}
        {statusMessage && <div className="call-notice" role="status">{statusMessage}{stage === 'Disconnected' && <button className="button secondary" onClick={() => session.retry()}>Retry join</button>}</div>}
        {copy === 'manual' && <label className="manual-link">Invite link<input readOnly value={invite} onFocus={event => event.target.select()} /></label>}
        <div ref={stageRef} className={`call-stage${presentingStage ? ' presenting' : ''}${spotlightLayout ? ' camera-spotlight' : ''}`}>
          {hasScreen && <SharedScreen name={presenterName ?? name} videoTrack={screenVideo} audioTrack={screenAudio}
            reconnecting={screenReconnecting} />}
          {spotlightLayout && <div className="spotlight-stage">{onTiles[0].element}</div>}
          <section className={`call-grid${splitCameraLayout ? ' split-camera-grid' : ''}`} aria-label="Participants"
            data-gallery-cols={galleryCols} data-spotlight-cols={spotlightCols} style={gridStyle}
            tabIndex={presentingStage ? 0 : undefined}>
            {spotlightLayout ? offTiles.map(tile => tile.element)
              : splitCameraLayout ? <>
                <div className="camera-group-grid camera-on-group" data-gallery-cols={onGroupCols} style={onGroupStyle}>{onTiles.map(tile => tile.element)}</div>
                <div className="camera-group-grid camera-off-group" data-gallery-cols={offGroupCols} style={offGroupStyle}>{offTiles.map(tile => tile.element)}</div>
              </>
              : allTiles.map(tile => tile.element)}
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
          <CallControl icon="chat" label="Chat" tone={chatOpen ? 'sharing' : 'neutral'} buttonRef={chatButton}
            expanded={chatOpen} controls={chatId} badge={unreadCount}
            accessibleLabel={unreadCount ? `Chat, ${unreadCount} unread ${unreadCount === 1 ? 'message' : 'messages'}` : 'Chat'}
            onClick={() => chatOpen ? closeChat() : setChatOpen(true)} />
          <CallControl icon={view.screen ? 'stop-share' : 'share'} label={view.screen ? 'Stop sharing' : 'Share screen'}
            tone={view.screen ? 'sharing' : 'neutral'}
            disabled={view.sharing || (!view.screen && (!ready || !canShare || Boolean(presenter && presenter.uid !== uid)))}
            onClick={() => view.screen ? void session.stopSharing() : void session.share()} />
          <CallControl icon="leave" label="Leave" tone="leave" onClick={leave} />
        </nav>
      </div>
      {chatOpen && <ChatPanel id={chatId} messages={messages} localColor={tileColors[uid]}
        onSend={text => session.sendChat(text)} onRetry={id => session.retryDelivery(id)} onClose={closeChat} />}
    </main>
  </>
}

function MeetingClock({ time }: { time: Date }) {
  const seconds = time.getSeconds()
  const minutes = time.getMinutes() + seconds / 60
  const hours = time.getHours() % 12 + minutes / 60

  return <svg className="meeting-clock" width="14" height="14" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
    <circle cx="12" cy="12" r="10" />
    <path d="M12 12v-4" strokeWidth="2.2" transform={`rotate(${hours * 30} 12 12)`} />
    <path d="M12 12V5" transform={`rotate(${minutes * 6} 12 12)`} />
    <path d="M12 12V4" strokeWidth="1.2" opacity=".6" transform={`rotate(${seconds * 6} 12 12)`} />
  </svg>
}

function CallControl({ icon, label, accessibleLabel, tone, disabled, onClick, buttonRef, expanded, controls, badge = 0 }: {
  icon: CallIconName; label: string; accessibleLabel?: string
  tone: 'neutral' | 'off' | 'sharing' | 'leave'; disabled?: boolean; onClick: () => void
  buttonRef?: Ref<HTMLButtonElement>; expanded?: boolean; controls?: string; badge?: number
}) {
  return <button ref={buttonRef} type="button" className={`call-control ${tone}`} aria-label={accessibleLabel}
    aria-expanded={expanded} aria-controls={controls} disabled={disabled} onClick={onClick}>
    <span className="control-icon"><CallIcon name={icon} />
      {badge > 0 && <span className="control-badge" aria-hidden="true">{badge > 99 ? '99+' : badge}</span>}
    </span>
    <span className="control-label">{label}</span>
  </button>
}
