import { PresenterBusy, RoomConnection, RoomFull } from '../firebase/room'
import { applyScreenContentHint, applyTrackConstraints, captureInput, captureScreen, deviceError, microphoneMatchesSettings, restartMicrophone, stopTracks } from '../media/devices'
import { roomTileColors } from '../media/tileColors'
import { seats, type Presenter, type Roster } from '../room'
import { DEFAULT_SETTINGS, type CallSettings } from '../settings'
import { RelayCredentials } from '../webrtc/ice'
import { Peer, type MediaTracks, type PeerView } from '../webrtc/peer'
import { SfuMedia } from '../webrtc/sfu'
import type { ConnectionStats } from '../webrtc/stats'
import { linkPreviewEndpoint } from '../config'
import {
  decodeChatMessage, decodeChatPreview, decodeFileChunk, decodeFileControl,
  encodeChatMessage, encodeChatPreview, encodeFileChunk, encodeFileControl,
  FILE_CHUNK_BYTES, firstLinkUrl, MAX_CHAT_LENGTH, MAX_CHAT_MESSAGES, MAX_FILE_BYTES, MAX_FILES_PER_DROP,
  sanitizeLinkPreview, type ChatLinkPreview, type ChatMessage, type FileStartMessage,
} from './chat'

export type CallView = {
  stage: 'Joining' | 'In call' | 'Reconnecting' | 'Disconnected'
  uid: string
  teamCode?: string
  roster: Roster
  presenter: Presenter | null
  peers: Record<string, PeerView>
  screen?: MediaStream
  sharing: boolean
  messages: ChatMessage[]
  receivedChatCount: number
  notice?: string
  sfuRetrying?: boolean
  localStats: ConnectionStats
}

export const initialView = (): CallView => ({
  stage: 'Joining', uid: '', roster: {}, presenter: null, peers: {}, sharing: false, messages: [], receivedChatCount: 0,
  localStats: { video: [] },
})

export class CallSession {
  private view = initialView()
  private room?: RoomConnection
  private peers = new Map<string, Peer>()
  private sfu?: SfuMedia
  private sfuRelay?: RelayCredentials
  private messageIds = new Set<string>()
  private incomingFiles = new Map<string, {
    header: FileStartMessage
    chunks: Uint8Array<ArrayBuffer>[]
    receivedBytes: number
    timer: ReturnType<typeof setTimeout>
  }>()
  private messageUrls = new Map<string, string>()
  private peerRebuilds = new Map<string, number>()
  private closed = false
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private retries = 0
  private pendingScreen?: MediaStream
  private pendingInputs = new Set<'audio' | 'video'>()
  private microphoneTask = Promise.resolve()
  private restartingMicrophone?: MediaStreamTrack
  private online = () => {
    if (this.view.stage === 'Reconnecting' && !this.room) {
      clearTimeout(this.reconnectTimer)
      void this.connect()
    }
    for (const peer of this.peers.values()) peer.retry(false)
    this.sfu?.retry()
  }

  constructor(
    readonly roomId: string, private name: string, private local: MediaStream,
    private change: (view: CallView) => void, private settings: CallSettings = DEFAULT_SETTINGS,
  ) {
    local.getTracks().forEach(track => { track.onended = () => this.syncMedia() })
    this.updateMicrophone()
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
      this.updateMicrophone()
    }
    if (previous.screenResolution !== settings.screenResolution || previous.screenFps !== settings.screenFps ||
        (settings.screenResolution === 'auto' && (previous.screenPriority === 'text') !== (settings.screenPriority === 'text'))) {
      const screen = this.view.screen
      const needsCaptureChange = previous.screenFps !== settings.screenFps ||
        settings.screenResolution === 'native' ||
        (settings.screenResolution === 'auto' && settings.screenPriority === 'text')
      void applyTrackConstraints(screen, settings, 'screen').then(applied => {
        if (!applied && needsCaptureChange && !this.closed && screen && this.view.screen === screen && this.settings === settings) {
          this.update({ notice: 'Your browser could not change screen capture settings. Stop sharing and start again to apply them.' })
        }
      })
    }
    if (previous.screenPriority !== settings.screenPriority) {
      for (const track of this.view.screen?.getVideoTracks() ?? []) {
        applyScreenContentHint(track, settings)
      }
    }
    for (const peer of this.peers.values()) peer.updateSettings(settings)
    this.sfu?.setSettings(settings, this.isPresenting())
  }

  private updateMicrophone() {
    this.microphoneTask = this.microphoneTask.then(async () => {
      const track = this.local.getAudioTracks().find(track => track.readyState === 'live')
      if (this.closed || !track || microphoneMatchesSettings(track, this.settings)) return
      this.restartingMicrophone = track
      const isCurrent = () => !this.closed && this.local.getAudioTracks().includes(track)
      try {
        const { replacement, applied } = await restartMicrophone(track, this.settings, isCurrent)
        if (!isCurrent()) {
          replacement?.stop()
          return
        }
        if (replacement) {
          replacement.enabled = track.enabled
          replacement.onended = () => this.syncMedia()
          this.local.addTrack(replacement)
        }
        this.local.removeTrack(track)
        this.syncMedia()
        if (!applied) this.update({ notice: 'Your microphone could not apply the new audio settings.' })
      } finally {
        this.restartingMicrophone = undefined
      }
    })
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
      if (room.usesSfu) {
        const relay = new RelayCredentials(room)
        const media = new SfuMedia(room, relay, this.settings, (peers, sfuRetrying, localStats) => {
          if (this.sfu === media && this.room === joiningRoom) this.update({ peers, sfuRetrying, localStats })
        }, (fromUid, raw) => {
          if (this.sfu === media && this.room === joiningRoom) this.receiveChat(fromUid, raw)
        }, (fromUid, data) => {
          if (this.sfu === media && this.room === joiningRoom) this.receiveMedia(fromUid, data)
        })
        this.sfu = media
        this.sfuRelay = relay
        media.setTracks(this.outgoing())
        media.start()
      }
      this.update({ uid, presenter, stage: 'In call', notice })
      room.watch(roster => {
        if (this.room === joiningRoom && !this.closed) this.setRoster(roster, joiningRoom)
      }, presenter => {
        if (this.room === room && !this.closed) this.update({ presenter })
      }, teamCode => {
        if (this.room === room && !this.closed) this.update({ teamCode })
      })
      void room.ensureTeamCode().then(teamCode => {
        if (this.room === joiningRoom && !this.closed && teamCode) this.update({ teamCode })
      }).catch(() => {})
    } catch (error) {
      void room?.leave()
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
        notice: error instanceof RoomFull || room?.usesSfu ? (error as Error).message :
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

  retryPeer(uid: string) {
    this.peers.get(uid)?.retry()
    this.sfu?.retry()
  }

  sendChat(text: string): boolean {
    const trimmed = text.trim()
    if (this.closed || !trimmed || trimmed.length > MAX_CHAT_LENGTH) return false
    const { uid, roster } = this.view
    const senderColor = Object.values(roster).some(member => member?.uid === uid)
      ? roomTileColors(roster, uid)[uid] : undefined
    const message: ChatMessage = {
      id: crypto.randomUUID(), text: trimmed, sentAt: Date.now(), senderUid: uid || 'local',
      senderName: this.name, senderColor, local: true,
    }
    this.appendChat(message)
    const payload = encodeChatMessage(message)
    if (this.sfu) this.sfu.sendChat(payload)
    else for (const peer of this.peers.values()) peer.sendChat(payload)
    const firstUrl = firstLinkUrl(trimmed)
    if (firstUrl && linkPreviewEndpoint && this.room?.seat) {
      void this.fetchAndAttachPreview(message.id, firstUrl, this.room)
    }
    return true
  }

  private async fetchAndAttachPreview(messageId: string, url: string, room: RoomConnection) {
    if (this.closed || this.room !== room || !room.seat || !linkPreviewEndpoint) return
    try {
      const token = await room.getToken()
      if (this.closed || this.room !== room) return
      const response = await fetch(linkPreviewEndpoint, {
        method: 'POST',
        signal: AbortSignal.timeout(5_000),
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ room: this.roomId, seat: room.seat, url }),
      })
      if (!response.ok || this.closed || this.room !== room) return
      const data = await response.json() as { preview?: unknown }
      const preview = sanitizeLinkPreview(data.preview)
      if (!preview) return
      this.applyPreview(messageId, true, undefined, preview)
      const encoded = encodeChatPreview({ kind: 'preview', id: messageId, preview })
      if (this.sfu) this.sfu.sendChat(encoded)
      else for (const peer of this.peers.values()) peer.sendChat(encoded)
    } catch {
      // Link previews are best-effort; plain clickable links remain visible.
    }
  }

  private applyPreview(id: string, local: boolean, senderUid: string | undefined, preview: ChatLinkPreview) {
    let changed = false
    const next = this.view.messages.map(message => {
      if (message.id !== id || message.local !== local || (!local && message.senderUid !== senderUid)) return message
      changed = true
      return { ...message, preview }
    })
    if (changed) this.update({ messages: next })
  }

  private receiveChat(fromUid: string, raw: string) {
    const previewUpdate = decodeChatPreview(raw)
    if (previewUpdate) {
      this.applyPreview(previewUpdate.id, false, fromUid, previewUpdate.preview)
      return
    }
    const message = decodeChatMessage(raw)
    if (!message) return
    const { roster, uid } = this.view
    const member = Object.values(roster).find(member => member?.uid === fromUid)
    this.appendChat({ ...message, senderUid: fromUid, senderName: member?.name ?? 'Participant',
      senderColor: roomTileColors(roster, uid)[fromUid], local: false })
  }

  async sendFiles(files: File[]) {
    if (this.closed || !files.length) return
    const batch = files.slice(0, MAX_FILES_PER_DROP)
    if (files.length > MAX_FILES_PER_DROP) {
      this.update({ notice: `Sharing the first ${MAX_FILES_PER_DROP} files.` })
    }
    const { uid, roster } = this.view
    const senderColor = Object.values(roster).some(member => member?.uid === uid)
      ? roomTileColors(roster, uid)[uid] : undefined

    for (const file of batch) {
      if (this.closed) return
      if (file.size > MAX_FILE_BYTES) {
        this.update({ notice: `“${file.name}” exceeds the 10 MB limit.` })
        continue
      }
      const id = crypto.randomUUID()
      const sentAt = Date.now()
      const mime = file.type || 'application/octet-stream'
      const url = URL.createObjectURL(file)
      this.messageUrls.set(`${uid || 'local'}:${id}`, url)
      this.appendChat({
        id, text: '', sentAt, senderUid: uid || 'local', senderName: this.name, senderColor, local: true,
        attachment: { id, name: file.name, mime, size: file.size, url },
      })
      const buffer = new Uint8Array(await file.arrayBuffer())
      if (this.closed) return
      const startFrame = encodeFileControl({ kind: 'file-start', id, name: file.name, mime, size: file.size, sentAt })
      const endFrame = encodeFileControl({ kind: 'file-end', id })
      if (this.sfu) {
        const sfu = this.sfu
        if (await sfu.sendMedia(startFrame)) {
          let ok = true
          for (let offset = 0; offset < buffer.byteLength; offset += FILE_CHUNK_BYTES) {
            if (this.closed) return
            const chunk = encodeFileChunk(id, buffer.subarray(offset, offset + FILE_CHUNK_BYTES))
            if (!await sfu.sendMedia(chunk)) { ok = false; break }
          }
          if (ok) await sfu.sendMedia(endFrame)
        }
      } else {
        const peers = [...this.peers.values()]
        await Promise.all(peers.map(async peer => {
          if (!await peer.sendMedia(startFrame)) return
          for (let offset = 0; offset < buffer.byteLength; offset += FILE_CHUNK_BYTES) {
            if (this.closed) return
            const chunk = encodeFileChunk(id, buffer.subarray(offset, offset + FILE_CHUNK_BYTES))
            if (!await peer.sendMedia(chunk)) return
          }
          await peer.sendMedia(endFrame)
        }))
      }
    }
  }

  private receiveMedia(fromUid: string, data: string | ArrayBuffer) {
    if (this.closed) return
    if (typeof data === 'string') {
      const control = decodeFileControl(data)
      if (!control) return
      const key = `${fromUid}:${control.id}`
      if (control.kind === 'file-start') {
        if (control.size > 30 * 1024 * 1024) return
        const existing = this.incomingFiles.get(key)
        if (existing) clearTimeout(existing.timer)
        while (this.incomingFiles.size >= 6 ||
            [...this.incomingFiles.values()].reduce((sum, entry) => sum + entry.header.size, 0) + control.size > 30 * 1024 * 1024) {
          const oldest = this.incomingFiles.entries().next().value
          if (!oldest) break
          clearTimeout(oldest[1].timer)
          this.incomingFiles.delete(oldest[0])
        }
        const timer = setTimeout(() => this.incomingFiles.delete(key), 60_000)
        this.incomingFiles.set(key, { header: control, chunks: [], receivedBytes: 0, timer })
        return
      }
      const entry = this.incomingFiles.get(key)
      this.incomingFiles.delete(key)
      clearTimeout(entry?.timer)
      if (!entry) return
      const blob = new Blob(entry.chunks, { type: entry.header.mime })
      const url = URL.createObjectURL(blob)
      this.messageUrls.set(key, url)
      const { roster, uid } = this.view
      const member = Object.values(roster).find(member => member?.uid === fromUid)
      this.appendChat({
        id: entry.header.id, text: '', sentAt: entry.header.sentAt,
        senderUid: fromUid, senderName: member?.name ?? 'Participant',
        senderColor: roomTileColors(roster, uid)[fromUid], local: false,
        attachment: { id: entry.header.id, name: entry.header.name, mime: entry.header.mime, size: entry.header.size, url },
      })
      return
    }
    const chunk = decodeFileChunk(data)
    if (!chunk) return
    const entry = this.incomingFiles.get(`${fromUid}:${chunk.id}`)
    const nextBytes = entry ? entry.receivedBytes + chunk.data.byteLength : 0
    if (!entry || nextBytes > entry.header.size || nextBytes > MAX_FILE_BYTES) return
    entry.receivedBytes = nextBytes
    entry.chunks.push(new Uint8Array(chunk.data))
  }

  private appendChat(message: ChatMessage) {
    const key = `${message.local ? 'local' : message.senderUid}:${message.id}`
    if (this.messageIds.has(key)) return
    this.messageIds.add(key)
    if (this.messageIds.size > MAX_CHAT_MESSAGES) this.messageIds.delete(this.messageIds.values().next().value!)
    const messages = [...this.view.messages, message].slice(-MAX_CHAT_MESSAGES)
    const retained = new Set(messages.map(item => `${item.local ? 'local' : item.senderUid}:${item.id}`))
    for (const old of this.view.messages) {
      const oldKey = `${old.local ? 'local' : old.senderUid}:${old.id}`
      if (!retained.has(oldKey) && old.attachment?.url) {
        const url = this.messageUrls.get(oldKey)
        if (url) {
          URL.revokeObjectURL(url)
          this.messageUrls.delete(oldKey)
        }
      }
    }
    this.update({
      messages,
      receivedChatCount: this.view.receivedChatCount + Number(!message.local),
    })
  }

  async toggle(kind: 'audio' | 'video') {
    const tracks = this.local.getTracks().filter(track => track.kind === kind &&
      (track.readyState === 'live' || track === this.restartingMicrophone))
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
      if (kind === 'audio') this.updateMicrophone()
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
      const audio = screen.getAudioTracks().find(track => track.readyState === 'live')
      if (audio) audio.onended = () => {
        if (this.view.screen !== screen) return
        this.update({ notice: 'Shared audio ended. Stop sharing and select a source with audio to share it again.' })
        this.refreshOutgoing()
      }
      this.update({
        screen, presenter,
        notice: audio ? undefined : 'No shared audio was provided. To share sound, stop sharing and select a source with the browser’s audio option enabled.',
      })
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
    this.update({ screen: undefined, sharing: true, notice: undefined })
    this.refreshOutgoing()
    await this.room?.releasePresenter()
    this.update({ sharing: false })
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.messageIds.clear()
    for (const entry of this.incomingFiles.values()) clearTimeout(entry.timer)
    this.incomingFiles.clear()
    for (const url of this.messageUrls.values()) URL.revokeObjectURL(url)
    this.messageUrls.clear()
    this.view = { ...this.view, messages: [], receivedChatCount: 0 }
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
    for (const [key, entry] of this.incomingFiles) {
      const senderUid = key.slice(0, key.indexOf(':'))
      if (!ids.has(senderUid)) {
        clearTimeout(entry.timer)
        this.incomingFiles.delete(key)
      }
    }
    const viewerCount = ids.size - Number(ids.has(this.view.uid))
    this.sfu?.setRoster([...ids].filter((uid): uid is string => Boolean(uid && uid !== this.view.uid)))
    const views = { ...this.view.peers }
    for (const [uid, peer] of this.peers) {
      if (ids.has(uid)) continue
      peer.close()
      this.peers.delete(uid)
      this.peerRebuilds.delete(uid)
      delete views[uid]
    }
    for (const peer of this.peers.values()) peer.setViewerCount(viewerCount)
    const { uid, messages } = this.view
    const hasUncoloredLocalMessages = ids.has(uid) && messages.some(message => message.local && !message.senderColor)
    const localColor = hasUncoloredLocalMessages ? roomTileColors(roster, uid)[uid] : undefined
    this.update({ roster, peers: views, messages: localColor ? messages.map(message =>
      message.local && !message.senderColor ? { ...message, senderUid: uid, senderColor: localColor } : message,
    ) : messages })
    if (!this.sfu) {
      for (const member of Object.values(roster)) {
        if (!member || member.uid === this.view.uid || this.peers.has(member.uid)) continue
        this.createPeer(member.uid, room, viewerCount)
      }
    }
    if (this.view.screen && this.view.presenter && !this.activePresenter() && !ids.has(this.view.uid)) {
      void this.stopSharing()
    }
  }

  private createPeer(uid: string, room: RoomConnection, viewerCount: number) {
    const attempts = this.peerRebuilds.get(uid) ?? 0
    const peer = new Peer(room, this.view.uid, uid, this.sfuRelay ?? new RelayCredentials(room), view => {
      if (this.peers.get(uid) !== peer) return
      if (view.status === 'Connected') this.peerRebuilds.delete(uid)
      if (this.sfu) return
      this.update({ peers: { ...this.view.peers, [uid]: view } })
    }, this.settings, () => {
      if (this.closed || this.room !== room || this.peers.get(uid) !== peer) return
      peer.close()
      this.peers.delete(uid)
      this.peerRebuilds.set(uid, attempts + 1)
      if (!this.sfu) this.update({ peers: { ...this.view.peers, [uid]: {
        status: 'Reconnecting', tracks: {}, stats: { video: [] },
      } } })
      this.createPeer(uid, room, this.peers.size + 1)
    }, Math.min(30_000, 5_000 * 2 ** Math.min(attempts, 3)), raw => {
      if (this.peers.get(uid) === peer) this.receiveChat(uid, raw)
    }, data => {
      if (this.peers.get(uid) === peer) this.receiveMedia(uid, data)
    }, Boolean(this.sfuRelay))
    this.peers.set(uid, peer)
    peer.setViewerCount(viewerCount)
    peer.setPresenting(this.isPresenting())
    if (!this.sfu) peer.setTracks(this.outgoing())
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
    if (this.sfu) this.sfu.setTracks(tracks)
    else for (const peer of this.peers.values()) peer.setTracks(tracks)
  }

  private disconnected(room: RoomConnection) {
    if (this.closed || this.room !== room) return
    this.room = undefined
    this.clearPeers()
    stopTracks(this.pendingScreen)
    room.close()
    const { screen, messages, receivedChatCount } = this.view
    this.update({ ...initialView(), screen, messages, receivedChatCount,
      stage: 'Reconnecting', notice: 'Signaling disconnected. Rejoining the room…' })
    this.scheduleReconnect()
  }

  private scheduleReconnect() {
    clearTimeout(this.reconnectTimer)
    const delay = Math.min(30_000, 1200 * 2 ** Math.min(this.retries++, 5))
    this.reconnectTimer = setTimeout(() => { void this.connect() }, delay)
  }

  private clearPeers() {
    this.sfu?.close()
    this.sfu = undefined
    this.sfuRelay?.close()
    this.sfuRelay = undefined
    this.peers.forEach(peer => peer.close())
    this.peers.clear()
    this.peerRebuilds.clear()
  }

  private update(changes: Partial<CallView>) {
    if (this.closed) return
    this.view = { ...this.view, ...changes }
    const presenting = this.isPresenting()
    this.sfu?.setSettings(this.settings, presenting)
    for (const peer of this.peers.values()) peer.setPresenting(presenting)
    this.change(this.view)
  }
}
