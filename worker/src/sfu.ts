import { newRoom, validRoom, type Roster, type Seat } from '../../src/room'
import { rolesForChannel, type Publication, type SfuChannel, type SfuRequest } from '../../src/webrtc/sfuProtocol'

const leaseMs = 150_000
type Track = Publication & { mid: string }
type Connection = {
  id: string
  session: string
  tracks: Track[]
  ready: boolean
}
type Member = {
  uid: string
  client: string
  expires: number
  channels: Partial<Record<SfuChannel, Connection>>
}
type Members = Partial<Record<Seat, Member>>
type Context = {
  uid: string; seat: Seat; roster: Roster; presenter?: string; client: string; protocol?: string; request: SfuRequest
}
type TrackResult = { mid?: string; trackName?: string; errorCode?: string }
type SfuResult = { sessionId?: string; sessionDescription?: RTCSessionDescriptionInit; tracks?: TrackResult[]; errorCode?: string }
type SfuSocketAttachment = { uid: string; seat: Seat; client: string }
type SfuSocket = {
  accept?(): void
  serializeAttachment?(value: SfuSocketAttachment): void
  deserializeAttachment?(): SfuSocketAttachment | undefined
  send(value: string | ArrayBuffer): void
  addEventListener(type: 'close' | 'error' | 'message', listener: (event?: { data?: unknown }) => void): void
}

interface Storage {
  get<T>(key: string): Promise<T | undefined>
  put<T>(key: string, value: T): Promise<void>
  getAlarm(): Promise<number | null>
  setAlarm(scheduledTime: number): Promise<void>
}
interface SfuState {
  storage: Storage
  acceptWebSocket?(ws: SfuSocket): void
  getWebSockets?(): SfuSocket[]
}
export interface RoomNamespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(request: Request): Promise<Response> }
}
interface SfuEnv { SFU_APP_ID?: string; SFU_APP_SECRET?: string }

class Rejected extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

function validSdp(sdp: unknown): sdp is string {
  return typeof sdp === 'string' && sdp.startsWith('v=0') && sdp.length <= 45_000
}

export function parseSfuRequest(input: unknown): SfuRequest | undefined {
  if (!input || typeof input !== 'object') return
  const data = input as Record<string, unknown>
  const { action, channel, connection, tracks, ids, sdp } = data
  if (action === 'list' || action === 'leave') return { action }
  if (!validRoom(connection)) return
  if (action === 'answer' && validSdp(sdp)) return { action, connection, sdp }
  if (action === 'subscribe' && Array.isArray(ids) && ids.length > 0 && ids.length <= 26 &&
      ids.every(validRoom) && new Set(ids).size === ids.length) return { action, connection, ids }
  if (action === 'close' && (channel === 'inputs' || channel === 'screen' || channel === 'receive')) {
    return { action, channel, connection }
  }
  if (channel !== 'inputs' && channel !== 'screen') return
  if (action === 'ready') return { action, connection, channel }
  if (action !== 'publish' || !validSdp(sdp) || !Array.isArray(tracks) || !tracks.length || tracks.length > 2) return
  const roles: readonly string[] = rolesForChannel[channel]
  if (!tracks.every(track => track && typeof track.mid === 'string' && /^\d{1,8}$/.test(track.mid) &&
      roles.includes(track.role)) || new Set(tracks.map(track => track.mid)).size !== tracks.length ||
      new Set(tracks.map(track => track.role)).size !== tracks.length) return
  return { action, connection, channel, sdp, tracks }
}

export class SfuRoom {
  private queue = Promise.resolve()
  private dirty = false
  private presenterLoaded = false
  private currentPresenter?: string
  private sockets = new Set<SfuSocket>()
  private socketAttachments = new Map<SfuSocket, SfuSocketAttachment>()
  private chatBuckets = new WeakMap<SfuSocket, { count: number; resetAt: number }>()
  constructor(private state: SfuState, private env: SfuEnv) {}

  async fetch(request: Request) {
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const context = await request.json() as Context
      const websocketPair = (globalThis as typeof globalThis & {
        WebSocketPair: new () => { 0: SfuSocket; 1: SfuSocket }
      }).WebSocketPair
      const pair = new websocketPair()
      const server = pair[1]
      const attachment: SfuSocketAttachment = {
        uid: context.uid,
        seat: context.seat,
        client: context.client,
      }
      if (this.state.acceptWebSocket) {
        this.state.acceptWebSocket(server)
        server.serializeAttachment?.(attachment)
      } else {
        server.accept?.()
        this.sockets.add(server)
        this.socketAttachments.set(server, attachment)
        const cleanup = () => {
          this.sockets.delete(server)
          this.socketAttachments.delete(server)
        }
        server.addEventListener('close', cleanup)
        server.addEventListener('error', cleanup)
        server.addEventListener('message', event => this.webSocketMessage(server, event?.data as string | ArrayBuffer))
      }
      const task = this.queue.then(() => this.execute(context))
      this.queue = task.then(() => {}, () => {})
      await task.catch(() => {})
      const headers = context.protocol ? { 'Sec-WebSocket-Protocol': context.protocol } : undefined
      return new Response(null, { status: 101, headers, webSocket: pair[0] } as ResponseInit)
    }
    const context = await request.json() as Context
    const task = this.queue.then(() => this.execute(context))
    this.queue = task.then(() => {}, () => {})
    try {
      return Response.json(await task)
    } catch (error) {
      if (error instanceof Rejected) return Response.json({ error: error.message }, { status: error.status })
      return Response.json({ error: 'Cloudflare media is temporarily unavailable' }, { status: 502 })
    }
  }

  webSocketMessage(ws: SfuSocket, data: string | ArrayBuffer | ArrayBufferView) {
    let attachment: SfuSocketAttachment | undefined
    try { attachment = ws.deserializeAttachment?.() ?? this.socketAttachments.get(ws) }
    catch { attachment = this.socketAttachments.get(ws) }
    if (!attachment) return
    const targets = this.state.getWebSockets?.() ?? [...this.sockets]
    if (typeof data === 'string') {
      if (data.length > 10_000) return
      let parsed: { type?: unknown; payload?: unknown }
      try { parsed = JSON.parse(data) as { type?: unknown; payload?: unknown } }
      catch { return }
      if ((parsed.type !== 'chat' && parsed.type !== 'media-control') ||
          typeof parsed.payload !== 'string' || !parsed.payload || parsed.payload.length > 8192) return
      if (parsed.type === 'chat' && !this.allowChat(ws)) return
      const frame = JSON.stringify({ type: parsed.type, from: attachment.uid, payload: parsed.payload })
      for (const socket of targets) {
        if (socket === ws) continue
        try { socket.send(frame) } catch { this.dropSocket(socket) }
      }
      return
    }
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) :
      ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined
    if (!bytes || bytes.byteLength < 2 || bytes.byteLength > 64 * 1024) return
    const uidBytes = new TextEncoder().encode(attachment.uid)
    if (!uidBytes.byteLength || uidBytes.byteLength > 255) return
    const frame = new Uint8Array(1 + uidBytes.byteLength + bytes.byteLength)
    frame[0] = uidBytes.byteLength
    frame.set(uidBytes, 1)
    frame.set(bytes, 1 + uidBytes.byteLength)
    for (const socket of targets) {
      if (socket === ws) continue
      try { socket.send(frame.buffer) } catch { this.dropSocket(socket) }
    }
  }

  webSocketClose(ws: SfuSocket) {
    this.dropSocket(ws)
  }

  webSocketError(ws: SfuSocket) {
    this.dropSocket(ws)
  }

  private dropSocket(ws: SfuSocket) {
    this.sockets.delete(ws)
    this.socketAttachments.delete(ws)
  }

  private allowChat(ws: SfuSocket) {
    const now = Date.now()
    const bucket = this.chatBuckets.get(ws)
    if (!bucket || bucket.resetAt <= now) {
      this.chatBuckets.set(ws, { count: 1, resetAt: now + 10_000 })
      return true
    }
    if (bucket.count >= 25) return false
    bucket.count += 1
    return true
  }

  async alarm() {
    const task = this.queue.then(async () => {
      const members = await this.members()
      const presenter = await this.presenter()
      await this.prune(members)
      await this.save(members, presenter)
    })
    this.queue = task.then(() => {}, () => {})
    await task
  }

  private members() { return this.state.storage.get<Members>('members').then(value => value ?? {}) }

  private async presenter() {
    if (!this.presenterLoaded) {
      this.currentPresenter = (await this.state.storage.get<string | null>('presenter')) ?? undefined
      this.presenterLoaded = true
    }
    return this.currentPresenter
  }

  private async save(members: Members, presenter: string | undefined) {
    if (!this.dirty) return
    await this.state.storage.put('members', members)
    this.dirty = false
    this.broadcast(members, presenter)
    const next = Math.min(...Object.values(members).map(member => member.expires))
    if (Number.isFinite(next)) {
      const alarm = await this.state.storage.getAlarm()
      if (alarm === null || alarm < Date.now() || alarm > next) await this.state.storage.setAlarm(next)
    }
  }

  private broadcast(members: Members, presenter: string | undefined) {
    const targets = this.state.getWebSockets?.() ?? [...this.sockets]
    for (const socket of targets) {
      let attachment: SfuSocketAttachment | undefined
      try { attachment = socket.deserializeAttachment?.() ?? this.socketAttachments.get(socket) }
      catch { attachment = this.socketAttachments.get(socket) }
      if (!attachment) continue
      const publications = Object.values(members).flatMap(other => {
        if (other.uid === attachment.uid) return []
        return (['inputs', 'screen'] as const).flatMap(channel => {
          const connection = other.channels[channel]
          return connection?.ready && (channel !== 'screen' || presenter === other.uid)
            ? connection.tracks.map(track => ({ id: track.id, uid: track.uid, role: track.role })) : []
        })
      })
      try { socket.send(JSON.stringify({ type: 'publications', publications })) } catch {
        this.sockets.delete(socket)
        this.socketAttachments.delete(socket)
      }
    }
  }

  private async prune(members: Members, roster?: Roster) {
    await Promise.all(Object.entries(members).map(async ([key, member]) => {
      const seat = key as Seat
      if (member.expires > Date.now() && (!roster || roster[seat]?.uid === member.uid)) return
      delete members[seat]
      this.dirty = true
      await this.stopMember(member)
    }))
  }

  private async execute({ uid, seat, roster, presenter, client, request }: Context) {
    const members = await this.members()
    const previousPresenter = await this.presenter()
    if (presenter !== previousPresenter) {
      this.currentPresenter = presenter
      this.presenterLoaded = true
      await this.state.storage.put('presenter', presenter ?? null)
      this.dirty = true
    }
    await this.prune(members, roster)
    const previous = members[seat]
    if (request.action === 'leave') {
      if (previous?.client === client) {
        delete members[seat]
        this.dirty = true
        await this.stopMember(previous)
      }
      await this.save(members, presenter)
      return {}
    }
    if (previous && previous.client !== client && request.action !== 'list') {
      throw new Rejected(409, 'The media connection has been replaced')
    }
    if (previous && previous.client !== client) {
      await this.stopMember(previous)
      this.dirty = true
    }
    const member = previous?.client === client ? previous : { uid, client, channels: {}, expires: 0 }
    if (request.action !== 'list') this.dirty = true
    member.expires = Date.now() + leaseMs
    members[seat] = member
    try {
      return await this.operate(members, member, presenter, request)
    } finally {
      await this.save(members, presenter)
    }
  }

  private async operate(members: Members, member: Member, presenter: string | undefined, request: SfuRequest) {
    const { channels, uid } = member
    const publications = Object.values(members).flatMap(other => {
      if (other.uid === uid) return []
      return (['inputs', 'screen'] as const).flatMap(channel => {
        const connection = other.channels[channel]
        return connection?.ready && (channel !== 'screen' || presenter === other.uid)
          ? connection.tracks.map(track => ({ track, session: connection.session })) : []
      })
    })
    switch (request.action) {
      case 'list':
        return { publications: publications.map(({ track: { id, uid, role } }) => ({ id, uid, role })) }
      case 'publish': {
        const { channel, connection, tracks, sdp } = request
        if (channel === 'screen' && presenter !== uid) throw new Rejected(403, 'The presenter seat is required')
        const owned = tracks.map(({ mid, role }) => ({ id: newRoom(), uid, mid, role }))
        await this.remove(channels, channel)
        const value = await this.allocate(connection, owned, session => this.api(`/sessions/${session}/tracks/new`, 'POST', {
          sessionDescription: { type: 'offer', sdp },
          tracks: owned.map(({ id, mid }) => ({ location: 'local', mid, trackName: id })),
        }), 'answer')
        channels[channel] = value.connection
        return { description: value.description }
      }
      case 'ready': {
        this.current(channels, request.channel, request.connection).ready = true
        return {}
      }
      case 'subscribe': {
        const selected = request.ids.map(id => publications.find(({ track }) => track.id === id))
        if (!selected.every(item => item !== undefined)) throw new Rejected(409, 'The available tracks have changed')
        const existing = channels.receive
        if (existing && existing.id === request.connection && existing.ready) {
          const wantedIds = new Set(request.ids)
          const removed = existing.tracks.filter(track => !wantedIds.has(track.id))
          const kept = existing.tracks.filter(track => wantedIds.has(track.id))
          const keptIds = new Set(kept.map(track => track.id))
          const added = selected.filter(({ track }) => !keptIds.has(track.id))
          if (removed.length) await this.stop(existing.session, removed)
          if (!added.length) {
            existing.tracks = kept
            return { tracks: kept }
          }
          const addedTracks = added.map(({ track }) => ({ ...track }))
          const result = await this.api(`/sessions/${existing.session}/tracks/new`, 'POST', {
            tracks: added.map(({ track, session: source }) => ({ location: 'remote', sessionId: source, trackName: track.id })),
          })
          const description = result.sessionDescription
          if (description?.type !== 'offer' || !validSdp(description.sdp)) throw new Error('Missing media description')
          for (const track of addedTracks) {
            const allocated = result.tracks?.find(item => item.trackName === track.id)
            if (!allocated || allocated.errorCode || !allocated.mid || !/^\d{1,8}$/.test(allocated.mid)) {
              throw new Error('Track allocation failed')
            }
            track.mid = allocated.mid
          }
          existing.tracks = [...kept, ...addedTracks]
          existing.ready = false
          return { description, tracks: existing.tracks }
        }
        const tracks = selected.map(({ track }) => ({ ...track }))
        await this.remove(channels, 'receive')
        const value = await this.allocate(request.connection, tracks, session => this.api(`/sessions/${session}/tracks/new`, 'POST', {
          tracks: selected.map(({ track, session: source }) => ({ location: 'remote', sessionId: source, trackName: track.id })),
        }), 'offer')
        channels.receive = value.connection
        return { description: value.description, tracks }
      }
      case 'answer': {
        const connection = this.current(channels, 'receive', request.connection)
        if (connection.ready) throw new Rejected(409, 'The media answer was already applied')
        await this.api(`/sessions/${connection.session}/renegotiate`, 'PUT', {
          sessionDescription: { type: 'answer', sdp: request.sdp },
        })
        connection.ready = true
        return {}
      }
      case 'close': {
        if (channels[request.channel]?.id === request.connection) await this.remove(channels, request.channel)
        return {}
      }
      default: throw new Rejected(400, 'Invalid media operation')
    }
  }

  private current(channels: Member['channels'], channel: SfuChannel, connection: string) {
    const value = channels[channel]
    if (value?.id !== connection) throw new Rejected(409, 'The media connection has changed')
    return value
  }

  private async allocate(id: string, tracks: Track[], negotiate: (session: string) => Promise<SfuResult>, type: 'offer' | 'answer') {
    const { sessionId: session } = await this.api('/sessions/new', 'POST')
    if (!session || !/^[\w-]{1,128}$/.test(session)) throw new Error('Invalid session')
    try {
      const result = await negotiate(session)
      const description = result.sessionDescription
      if (description?.type !== type || !validSdp(description.sdp)) throw new Error('Missing media description')
      for (const track of tracks) {
        const allocated = result.tracks?.find(item => item.trackName === track.id || (type === 'answer' && item.mid === track.mid))
        if (!allocated || allocated.errorCode || !allocated.mid || !/^\d{1,8}$/.test(allocated.mid)) {
          throw new Error('Track allocation failed')
        }
        track.mid = allocated.mid
      }
      return { description, connection: { id, session, tracks, ready: false } }
    } catch (error) {
      // An unanswered or partly failed offer is discarded when its PeerConnection closes.
      if (type === 'answer') await this.stop(session, tracks).catch(() => {})
      throw error
    }
  }

  private async remove(channels: Member['channels'], channel: SfuChannel) {
    const connection = channels[channel]
    if (!connection) return
    delete channels[channel]
    await this.stop(connection.session, connection.tracks).catch(() => {})
  }

  private async stopMember({ channels }: Member) {
    await Promise.all((['inputs', 'screen', 'receive'] as const).map(channel => this.remove(channels, channel)))
  }

  private async stop(session: string, tracks: Track[]) {
    if (tracks.length) await this.api(`/sessions/${session}/tracks/close`, 'PUT', {
      tracks: tracks.map(({ mid }) => ({ mid })), force: true,
    })
  }

  private async api(path: string, method: 'POST' | 'PUT', body?: object): Promise<SfuResult> {
    const response = await fetch(`https://rtc.live.cloudflare.com/v1/apps/${encodeURIComponent(this.env.SFU_APP_ID!)}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.env.SFU_APP_SECRET}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) throw new Error('SFU request failed')
    if (response.status === 204) return {}
    const value = await response.json() as SfuResult
    if (!value || value.errorCode) throw new Error('SFU request failed')
    return value
  }
}
