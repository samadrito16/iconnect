import { PresenterBusy, RoomConnection, RoomFull } from '../firebase/room'
import { applyTrackConstraints, captureInput, captureScreen, deviceError, stopTracks } from '../media/devices'
import { seats, type Presenter, type Roster } from '../room'
import { DEFAULT_SETTINGS, type CallSettings } from '../settings'
import { RelayCredentials } from '../webrtc/ice'
import { Peer, type MediaTracks, type PeerView } from '../webrtc/peer'

export type CallView = {
  stage: 'Joining' | 'In call' | 'Reconnecting' | 'Disconnected'
  uid: string
  roster: Roster
  presenter: Presenter | null
  peers: Record<string, PeerView>
  screen?: MediaStream
  sharing: boolean
  notice?: string
}

export const initialView = (): CallView => ({
  stage: 'Joining', uid: '', roster: {}, presenter: null, peers: {}, sharing: false,
})

export class CallSession {
  private view = initialView()
  private room?: RoomConnection
  private peers = new Map<string, Peer>()
  private peerRebuilds = new Map<string, number>()
  private closed = false
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private retries = 0
  private pendingScreen?: MediaStream
  private pendingInputs = new Set<'audio' | 'video'>()
  private userMutedMic = false
  private online = () => {
    if (this.view.stage === 'Reconnecting' && !this.room) {
      clearTimeout(this.reconnectTimer)
      void this.connect()
    }
    for (const peer of this.peers.values()) peer.retry(false)
  }

  constructor(
    readonly roomId: string, private name: string, private local: MediaStream,
    private change: (view: CallView) => void, private settings: CallSettings = DEFAULT_SETTINGS,
  ) {
    const liveAudio = local.getAudioTracks().filter(track => track.readyState === 'live')
    this.userMutedMic = liveAudio.length > 0 && !liveAudio.some(track => track.enabled)
    local.getTracks().forEach(track => { track.onended = () => this.syncMedia() })
    window.addEventListener('online', this.online)
  }

  updateSettings(settings: CallSettings) {
    if (this.closed) return
    const previous = this.settings
    this.settings = settings
    if (previous.cameraResolution !== settings.cameraResolution || previous.cameraFps !== settings.cameraFps) {
      void applyTrackConstraints(this.local, settings, 'camera')
    }
    if (previous.echoCancellation !== settings.echoCancellation || previous.noiseSuppression !== settings.noiseSuppression ||
        previous.autoGainControl !== settings.autoGainControl) {
      void applyTrackConstraints(this.local, settings, 'mic')
    }
    if (previous.screenResolution !== settings.screenResolution || previous.screenFps !== settings.screenFps) {
      const screen = this.view.screen
      const needsTrackChange = previous.screenFps !== settings.screenFps || settings.screenResolution === 'native'
      void applyTrackConstraints(screen, settings, 'screen').then(applied => {
        if (!applied && needsTrackChange && !this.closed && screen && this.view.screen === screen && this.settings === settings) {
          this.update({ notice: 'Your browser could not change screen capture settings. Stop sharing and start again to apply them.' })
        }
      })
    }
    for (const peer of this.peers.values()) peer.updateSettings(settings)
  }

  async connect() {
    if (this.closed || this.room) return
    if (!navigator.onLine) {
      this.update({ stage: 'Reconnecting', notice: 'Waiting for your network connection…' })
      return
    }
    let room: RoomConnection | undefined
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      room = new RoomConnection(this.roomId)
      const joiningRoom = room
      this.room = room
      const timeout = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error('Signaling is unreachable.')), 10_000)
      })
      const uid = await Promise.race([
        room.join({ name: this.name, ...this.mediaStatus() }, () => this.disconnected(joiningRoom)), timeout,
      ])
      if (this.closed || this.room !== room) return
      const screen = this.view.screen
      let presenter: Presenter | null = null
      let notice: string | undefined
      if (screen) {
        try {
          presenter = await Promise.race([room.claimPresenter(), timeout])
          if (this.closed || this.room !== room) return
          if (this.view.screen !== screen) {
            void room.releasePresenter()
            presenter = null
          }
        } catch (error) {
          if (this.closed || this.room !== room) return
          if (!(error instanceof PresenterBusy)) throw error
          stopTracks(screen)
          this.update({ screen: undefined })
          notice = error.message
        }
      }
      this.retries = 0
      this.update({ uid, presenter, stage: 'In call', notice })
      room.watch(roster => {
        if (this.room === joiningRoom && !this.closed) this.setRoster(roster, joiningRoom)
      }, presenter => {
        if (this.room === room && !this.closed) this.update({ presenter })
      })
    } catch (error) {
      room?.close()
      if (this.closed || this.room !== room) return
      this.room = undefined
      if (!(error instanceof RoomFull) && (this.view.stage === 'Reconnecting' || !navigator.onLine)) {
        if (this.view.stage !== 'Reconnecting') {
          this.update({ stage: 'Reconnecting', notice: 'Waiting for your network connection…' })
        }
        this.scheduleReconnect()
        return
      }
      stopTracks(this.view.screen)
      this.update({
        stage: 'Disconnected', screen: undefined,
        notice: error instanceof RoomFull ? error.message :
          'Couldn’t join the room. Check your internet connection and Firebase configuration.',
      })
    } finally {
      clearTimeout(deadline)
    }
  }

  retry() {
    if (this.closed || this.room) return
    clearTimeout(this.reconnectTimer)
    this.update({ stage: 'Joining', notice: undefined })
    void this.connect()
  }

  retryPeer(uid: string) { this.peers.get(uid)?.retry() }

  async toggle(kind: 'audio' | 'video') {
    const tracks = this.local.getTracks().filter(track => track.kind === kind && track.readyState === 'live')
    if (!tracks.length) {
      if (this.pendingInputs.has(kind)) return
      this.pendingInputs.add(kind)
      try {
        const input = await captureInput(kind, undefined, this.settings)
        if (this.closed) {
          stopTracks(input)
          return
        }
        for (const track of input.getTracks()) {
          this.local.addTrack(track)
          track.onended = () => this.syncMedia()
        }
        if (kind === 'audio') this.userMutedMic = false
        this.update({ notice: undefined })
      } catch (error) {
        this.update({ notice: deviceError(error) })
      } finally {
        this.pendingInputs.delete(kind)
      }
      this.syncMedia()
      return
    }
    const enabled = !tracks.some(track => track.enabled)
    tracks.forEach(track => { track.enabled = enabled })
    if (kind === 'audio') this.userMutedMic = !enabled
    this.syncMedia()
  }

  async share() {
    const room = this.room
    if (!room || this.view.sharing || this.view.screen || this.activePresenter()) return
    this.update({ sharing: true, notice: undefined })
    try {
      const screen = await captureScreen(this.settings)
      this.pendingScreen = screen
      if (!screen.getVideoTracks().length || this.room !== room || this.closed) {
        stopTracks(screen)
        return
      }
      const presenter = await room.claimPresenter()
      const track = screen.getVideoTracks()[0]
      if (this.room !== room || this.closed || track.readyState !== 'live') {
        stopTracks(screen)
        void room.releasePresenter()
        return
      }
      track.onended = () => { void this.stopSharing() }
      const audio = screen.getAudioTracks().find(track => track.readyState === 'live')
      if (audio) audio.onended = () => {
        if (this.view.screen !== screen) return
        this.update({ notice: 'Shared audio ended. Stop sharing and select a source with audio to share it again.' })
        this.refreshOutgoing()
      }
      const notices: string[] = []
      if (!audio) {
        notices.push('No shared audio was provided. To share sound, stop sharing and select a source with the browser’s audio option enabled.')
      }
      if (!this.userMutedMic) {
        const liveMic = this.local.getAudioTracks().filter(item => item.readyState === 'live')
        if (!liveMic.length && !this.pendingInputs.has('audio')) {
          this.pendingInputs.add('audio')
          try {
            const mic = await captureInput('audio', undefined, this.settings)
            if (this.closed || this.room !== room || track.readyState !== 'live') {
              stopTracks(mic)
            } else {
              for (const micTrack of mic.getTracks()) {
                this.local.addTrack(micTrack)
                micTrack.onended = () => this.syncMedia()
              }
            }
          } catch {
            notices.push('Microphone could not be enabled automatically.')
          } finally {
            this.pendingInputs.delete('audio')
          }
        } else {
          liveMic.forEach(item => { item.enabled = true })
        }
      }
      this.update({
        screen, presenter,
        notice: notices.length ? notices.join(' ') : undefined,
      })
      this.syncMedia()
    } catch (error) {
      stopTracks(this.pendingScreen)
      if (!this.closed && this.room === room) {
        this.update({ notice: error instanceof DOMException ? deviceError(error) : String((error as Error).message) })
      }
    } finally {
      this.pendingScreen = undefined
      this.update({ sharing: false })
    }
  }

  async stopSharing() {
    if (!this.view.screen) return
    stopTracks(this.view.screen)
    this.update({ screen: undefined, sharing: true, notice: undefined })
    this.refreshOutgoing()
    await this.room?.releasePresenter()
    this.update({ sharing: false })
  }

  close() {
    if (this.closed) return
    this.closed = true
    window.removeEventListener('online', this.online)
    clearTimeout(this.reconnectTimer)
    this.clearPeers()
    stopTracks(this.pendingScreen)
    stopTracks(this.view.screen)
    stopTracks(this.local)
    void this.room?.leave()
  }

  private setRoster(roster: Roster, room: RoomConnection) {
    const ids = new Set(seats.map(seat => roster[seat]?.uid).filter(Boolean))
    const views = { ...this.view.peers }
    for (const [uid, peer] of this.peers) {
      if (ids.has(uid)) continue
      peer.close()
      this.peers.delete(uid)
      this.peerRebuilds.delete(uid)
      delete views[uid]
    }
    this.update({ roster, peers: views })
    for (const member of Object.values(roster)) {
      if (!member || member.uid === this.view.uid || this.peers.has(member.uid)) continue
      this.createPeer(member.uid, room)
    }
    if (this.view.screen && this.view.presenter && !this.activePresenter() && !ids.has(this.view.uid)) {
      void this.stopSharing()
    }
  }

  private createPeer(uid: string, room: RoomConnection) {
    const attempts = this.peerRebuilds.get(uid) ?? 0
    const peer = new Peer(room, this.view.uid, uid, new RelayCredentials(room), view => {
      if (this.peers.get(uid) !== peer) return
      if (view.status === 'Connected') this.peerRebuilds.delete(uid)
      this.update({ peers: { ...this.view.peers, [uid]: view } })
    }, this.settings, () => {
      if (this.closed || this.room !== room || this.peers.get(uid) !== peer) return
      peer.close()
      this.peers.delete(uid)
      this.peerRebuilds.set(uid, attempts + 1)
      this.update({ peers: { ...this.view.peers, [uid]: {
        status: 'Reconnecting', tracks: {}, stats: { video: [] },
      } } })
      this.createPeer(uid, room)
    }, Math.min(30_000, 5_000 * 2 ** Math.min(attempts, 3)), attempts > 0)
    this.peers.set(uid, peer)
    peer.setPresenting(this.isPresenting())
    peer.setTracks(this.outgoing())
    peer.start()
  }

  private activePresenter() {
    const { presenter, roster } = this.view
    return presenter && roster[presenter.seat]?.uid === presenter.uid ? presenter : null
  }

  private isPresenting() {
    return Boolean(this.view.screen || this.activePresenter())
  }

  private mediaStatus() {
    const active = (kind: 'video' | 'audio') =>
      this.local.getTracks().some(track => track.kind === kind && track.enabled && track.readyState === 'live')
    return { camera: active('video'), mic: active('audio') }
  }

  private syncMedia() {
    const status = this.mediaStatus()
    const seat = this.room?.seat
    const member = seat ? this.view.roster[seat] : undefined
    if (seat && member) this.update({ roster: { ...this.view.roster, [seat]: { ...member, ...status } } })
    void this.room?.updateMedia(status).catch(() => {})
    this.refreshOutgoing()
  }

  private outgoing(): MediaTracks {
    return {
      camera: this.local.getVideoTracks().find(track => track.readyState === 'live'),
      mic: this.local.getAudioTracks().find(track => track.readyState === 'live'),
      screen: this.view.screen?.getVideoTracks()[0],
      screenAudio: this.view.screen?.getAudioTracks().find(track => track.readyState === 'live'),
    }
  }

  private refreshOutgoing() {
    const tracks = this.outgoing()
    for (const peer of this.peers.values()) peer.setTracks(tracks)
  }

  private disconnected(room: RoomConnection) {
    if (this.closed || this.room !== room) return
    this.room = undefined
    this.clearPeers()
    stopTracks(this.pendingScreen)
    room.close()
    this.update({ ...initialView(), screen: this.view.screen, stage: 'Reconnecting', notice: 'Signaling disconnected. Rejoining the room…' })
    this.scheduleReconnect()
  }

  private scheduleReconnect() {
    clearTimeout(this.reconnectTimer)
    const delay = Math.min(30_000, 1200 * 2 ** Math.min(this.retries++, 5))
    this.reconnectTimer = setTimeout(() => { void this.connect() }, delay)
  }

  private clearPeers() {
    this.peers.forEach(peer => peer.close())
    this.peers.clear()
    this.peerRebuilds.clear()
  }

  private update(changes: Partial<CallView>) {
    if (this.closed) return
    this.view = { ...this.view, ...changes }
    const presenting = this.isPresenting()
    for (const peer of this.peers.values()) peer.setPresenting(presenting)
    this.change(this.view)
  }
}
