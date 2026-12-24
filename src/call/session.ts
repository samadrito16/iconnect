import { RoomConnection, RoomFull } from '../firebase/room'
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
  private relay?: RelayCredentials
  private peers = new Map<string, Peer>()
  private closed = false
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private retries = 0
  private pendingScreen?: MediaStream
  private pendingInputs = new Set<'audio' | 'video'>()

  constructor(
    readonly roomId: string, private name: string, private local: MediaStream,
    private change: (view: CallView) => void, private settings: CallSettings = DEFAULT_SETTINGS,
  ) {
    local.getTracks().forEach(track => { track.onended = () => this.syncMedia() })
  }

  updateSettings(settings: CallSettings) {
    if (this.closed) return
    this.settings = settings
    applyTrackConstraints(this.local, settings, 'camera')
    applyTrackConstraints(this.local, settings, 'mic')
    applyTrackConstraints(this.view.screen, settings, 'screen')
    for (const peer of this.peers.values()) peer.updateSettings(settings)
  }

  async connect() {
    if (this.closed) return
    const room = new RoomConnection(this.roomId)
    this.room = room
    let deadline: ReturnType<typeof setTimeout> | undefined
    try {
      const uid = await Promise.race([
        room.join({ name: this.name, ...this.mediaStatus() }, () => this.disconnected(room)),
        new Promise<never>((_, reject) => {
          deadline = setTimeout(() => reject(new Error('Signaling is unreachable. Check your connection and Firebase settings.')), 10_000)
        }),
      ])
      if (this.closed || this.room !== room) return
      this.retries = 0
      const relay = new RelayCredentials(room)
      this.relay = relay
      this.update({ uid, stage: 'In call', notice: undefined })
      room.watch(roster => {
        if (this.room === room && !this.closed) this.setRoster(roster, room, relay)
      }, presenter => {
        if (this.room === room && !this.closed) this.update({ presenter })
      })
    } catch (error) {
      room.close()
      if (this.closed || this.room !== room) return
      this.room = undefined
      if (this.view.stage === 'Reconnecting' && this.retries < 4) {
        this.scheduleReconnect()
        return
      }
      this.update({
        stage: 'Disconnected',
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
      this.update({ screen, presenter })
      this.refreshOutgoing()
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
    this.update({ screen: undefined, sharing: true })
    this.refreshOutgoing()
    await this.room?.releasePresenter()
    this.update({ sharing: false })
  }

  close() {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.reconnectTimer)
    this.clearPeers()
    stopTracks(this.pendingScreen)
    stopTracks(this.view.screen)
    stopTracks(this.local)
    void this.room?.leave()
  }

  private setRoster(roster: Roster, room: RoomConnection, relay: RelayCredentials) {
    const ids = new Set(seats.map(seat => roster[seat]?.uid).filter(Boolean))
    const views = { ...this.view.peers }
    for (const [uid, peer] of this.peers) {
      if (ids.has(uid)) continue
      peer.close()
      this.peers.delete(uid)
      delete views[uid]
    }
    this.update({ roster, peers: views })
    for (const member of Object.values(roster)) {
      if (!member || member.uid === this.view.uid || this.peers.has(member.uid)) continue
      const peer = new Peer(room, this.view.uid, member.uid, relay, view => {
        if (this.peers.get(member.uid) === peer) this.update({ peers: { ...this.view.peers, [member.uid]: view } })
      }, this.settings)
      this.peers.set(member.uid, peer)
      peer.setPresenting(this.isPresenting())
      peer.setTracks(this.outgoing())
      peer.start()
    }
    if (this.view.screen && this.view.presenter && !this.activePresenter() && !ids.has(this.view.uid)) {
      void this.stopSharing()
    }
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
      screenAudio: this.view.screen?.getAudioTracks()[0],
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
    stopTracks(this.view.screen)
    room.close()
    this.update({ ...initialView(), stage: 'Reconnecting', notice: 'Signaling disconnected. Rejoining the room…' })
    this.scheduleReconnect()
  }

  private scheduleReconnect() {
    this.retries += 1
    this.reconnectTimer = setTimeout(() => { void this.connect() }, 1200 * this.retries)
  }

  private clearPeers() {
    this.relay?.close()
    this.peers.forEach(peer => peer.close())
    this.peers.clear()
  }

  private update(changes: Partial<CallView>) {
    if (this.closed) return
    this.view = { ...this.view, ...changes }
    const presenting = this.isPresenting()
    for (const peer of this.peers.values()) peer.setPresenting(presenting)
    this.change(this.view)
  }
}
