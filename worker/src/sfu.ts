import { decodeTargetedChunk, validRecipients } from '../../src/webrtc/deliveryProtocol'
import { newRoom, validRoom, type Roster, type Seat } from '../../src/room'
import { cameraRids, maxCameraRid, publicationsChanged, rolesForChannel, type CameraDemand, type CameraRid, type Subscription, type Publication, type SfuChannel, type SfuRequest } from '../../src/webrtc/sfuProtocol'

const leaseMs = 150_000
type Track = Subscription & { mid: string }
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
  generation?: string
  channels: Partial<Record<SfuChannel, Connection>>
}
type Members = Partial<Record<Seat, Member>>
type Context = {
  uid: string; seat: Seat; roster: Roster; presenter?: string; client: string; protocol?: string; request: SfuRequest
}
type TrackResult = { mid?: string; trackName?: string; errorCode?: string }
type SfuResult = { sessionId?: string; sessionDescription?: RTCSessionDescriptionInit; tracks?: TrackResult[]; errorCode?: string }
type SfuSocketAttachment = { uid: string; seat: Seat; client: string; generation?: string }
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
  waitUntil?(task: Promise<unknown>): void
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

function decodeContextHeader(encoded: string): Context {
  const binary = atob(encoded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return JSON.parse(new TextDecoder().decode(bytes)) as Context
}

export function parseSfuRequest(input: unknown): SfuRequest | undefined {
  if (!input || typeof input !== 'object') return
  const data = input as Record<string, unknown>
  const { action, channel, connection, tracks, ids, sdp } = data
  if (action === 'list' || action === 'leave') return { action }
  if (!validRoom(connection)) return
  if (action === 'answer' && validSdp(sdp)) return { action, connection, sdp }
  if (action === 'subscribe' && Array.isArray(ids) && ids.length > 0 && ids.length <= 26 &&
      ids.every(validRoom) && new Set(ids).size === ids.length) {
    const layers = data.layers
    if (layers !== undefined && (!layers || typeof layers !== 'object' || Array.isArray(layers) ||
        !Object.entries(layers).every(([id, rid]) => ids.includes(id) && cameraRids.includes(rid as CameraRid)))) return
    const pinned = data.pinned
    if (pinned !== undefined && (!Array.isArray(pinned) || pinned.length > 12 ||
        !pinned.every(id => typeof id === 'string' && ids.includes(id)) || new Set(pinned).size !== pinned.length)) return
    return {
      action,
      connection,
      ids,
      ...(layers !== undefined && { layers: layers as Record<string, CameraRid> }),
      ...(pinned !== undefined && { pinned: pinned as string[] }),
    }
  }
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

function simulcastRids(sdp: string | undefined, mid: string, direction: 'send' | 'recv') {
  const video = sdp?.split(/(?=^m=)/m).find(section =>
    section.startsWith('m=video ') && section.split(/\r?\n/).includes(`a=mid:${mid}`))
  const list = video?.split(/\r?\n/).find(line => line.startsWith(`a=simulcast:${direction} `))
  const rids = list?.split(' ')[1]?.split(/[;,]/).map(rid => rid.replace(/^~/, ''))
  return cameraRids.filter(rid => rids?.includes(rid))
}

function simulcastPolicy(rid: CameraRid) {
  return { preferredRid: rid, priorityOrdering: 'asciibetical', ridNotAvailable: 'asciibetical' }
}

export class SfuRoom {
  private queue = Promise.resolve()
  private channelQueues = new Map<string, Promise<unknown>>()
  private presenterLoaded = false
  private currentPresenter?: string
  private liveMembers?: Members
  private loadingMembers?: Promise<Members>
  private sockets = new Set<SfuSocket>()
  private socketAttachments = new Map<SfuSocket, SfuSocketAttachment>()
  private chatBuckets = new WeakMap<SfuSocket, { count: number; resetAt: number }>()
  constructor(private state: SfuState, private env: SfuEnv) {}

  async fetch(request: Request) {
    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const encodedContext = request.headers.get('X-Sfu-Context')
      const context = encodedContext ? decodeContextHeader(encodedContext) : await request.json() as Context
      const protocol = context.protocol ?? request.headers.get('Sec-WebSocket-Protocol') ?? undefined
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
      await this.inRoom(async () => {
        const snapshot = await this.updateMembership(context)
        attachment.generation = snapshot.member?.generation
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
          server.addEventListener('message', event => {
            void this.webSocketMessage(server, event?.data as string | ArrayBuffer).catch(() => {})
          })
        }
        const initialDemand = this.demandMap(snapshot.members)[attachment.uid]
        this.sendPublications(server, snapshot.publications, initialDemand)
      })
      const headers = protocol ? { 'Sec-WebSocket-Protocol': protocol } : undefined
      return new Response(null, { status: 101, headers, webSocket: pair[0] } as ResponseInit)
    }
    const context = await request.json() as Context
    try {
      const { request: operation, seat } = context
      if (operation.action === 'list' || operation.action === 'leave') {
        const snapshot = await this.inRoom(() => this.updateMembership(context))
        return Response.json(operation.action === 'list' ? { publications: snapshot.publications } : {})
      }
      const channel = 'channel' in operation ? operation.channel : 'receive'
      const { member } = await this.inRoom(() => this.updateMembership(context))
      if (!member) throw new Rejected(409, 'The media connection has been replaced')
      return Response.json(await this.inChannel(seat, channel, () => this.negotiate(context, channel, member)))
    } catch (error) {
      if (error instanceof Rejected) return Response.json({ error: error.message }, { status: error.status })
      return Response.json({ error: 'Cloudflare media is temporarily unavailable' }, { status: 502 })
    }
  }

  private socketMember(ws: SfuSocket, members: Members) {
    try {
      const attachment = ws.deserializeAttachment?.() ?? this.socketAttachments.get(ws)
      const member = attachment && members[attachment.seat]
      if (member && member.uid === attachment?.uid && member.client === attachment.client &&
          member.expires > Date.now() && member.generation === attachment.generation) return member
    } catch { /* Ignore sockets with missing or invalid attachments. */ }
  }

  async webSocketMessage(ws: SfuSocket, data: string | ArrayBuffer | ArrayBufferView) {
    const members = this.liveMembers ?? await (this.loadingMembers ??= this.inRoom(async () => {
      return this.liveMembers ??= await this.members()
    }).finally(() => { this.loadingMembers = undefined }))
    const sender = this.socketMember(ws, members)
    if (!sender) return
    if (typeof data === 'string') {
      if (data.length > 28_000) return
      let parsed: { type?: unknown; payload?: unknown; to?: unknown }
      try { parsed = JSON.parse(data) as typeof parsed }
      catch { return }
      if (!parsed || (parsed.type !== 'chat' && parsed.type !== 'media-control' && parsed.type !== 'receipt') ||
          typeof parsed.payload !== 'string' || !parsed.payload || parsed.payload.length > 8192) return
      const recipients = validRecipients(parsed.to) ? parsed.to : undefined
      if (parsed.to !== undefined && !recipients) return
      if (parsed.type === 'receipt' && (recipients?.length !== 1 || parsed.payload.length > 80)) return
      if (parsed.type === 'chat' && !this.allowChat(ws)) return
      const frame = JSON.stringify({ type: parsed.type, from: sender.uid, payload: parsed.payload, ...(recipients && { receipt: true }) })
      this.forward(sender.uid, members, frame, recipients)
      return
    }
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) :
      ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined
    if (!bytes || bytes.byteLength < 2 || bytes.byteLength > 64 * 1024) return
    const targeted = bytes[0] === 0 ? decodeTargetedChunk(bytes) : undefined
    if (bytes[0] === 0 && !targeted) return
    const payload = targeted?.bytes ?? bytes
    const uidBytes = new TextEncoder().encode(sender.uid)
    if (!uidBytes.byteLength || uidBytes.byteLength > 255) return
    const frame = new Uint8Array(1 + uidBytes.byteLength + payload.byteLength)
    frame[0] = uidBytes.byteLength
    frame.set(uidBytes, 1)
    frame.set(payload, 1 + uidBytes.byteLength)
    this.forward(sender.uid, members, frame.buffer, targeted?.recipients)
  }

  private forward(sender: string, members: Members, frame: string | ArrayBuffer, recipients?: readonly string[]) {
    const sent = new Set([sender])
    for (const socket of [...(this.state.getWebSockets?.() ?? this.sockets)].reverse()) {
      const target = this.socketMember(socket, members)
      if (!target || sent.has(target.uid) || (recipients && !recipients.includes(target.uid))) continue
      try {
        socket.send(frame)
        sent.add(target.uid)
      } catch { this.dropSocket(socket) }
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

  private inRoom<T>(run: () => Promise<T>): Promise<T> {
    const task = this.queue.then(run)
    this.queue = task.then(() => {}, () => {})
    return task
  }

  private inChannel<T>(seat: Seat, channel: SfuChannel, run: () => Promise<T>): Promise<T> {
    const key = `${seat}:${channel}`
    const task = (this.channelQueues.get(key) ?? Promise.resolve()).catch(() => {}).then(run)
    this.channelQueues.set(key, task)
    return task.finally(() => {
      if (this.channelQueues.get(key) === task) this.channelQueues.delete(key)
    })
  }

  async alarm() {
    await this.inRoom(async () => {
      const members = await this.members()
      const presenter = await this.presenter()
      const before = this.publicationKey(members, presenter)
      const beforeDemand = this.demandMap(members)
      const retired = this.prune(members)
      if (retired.length) {
        await this.save(members, presenter, before, beforeDemand)
        for (const [seat, member] of retired) this.retire(seat, member)
      } else await this.scheduleExpiry(members)
    })
  }

  private members() { return this.state.storage.get<Members>('members').then(value => value ?? {}) }

  private async presenter() {
    if (!this.presenterLoaded) {
      this.currentPresenter = (await this.state.storage.get<string | null>('presenter')) ?? undefined
      this.presenterLoaded = true
    }
    return this.currentPresenter
  }

  private async save(
    members: Members,
    presenter: string | undefined,
    before: string,
    beforeDemand: Record<string, CameraDemand> = {},
  ) {
    await this.state.storage.put('members', members)
    this.liveMembers = members
    await this.scheduleExpiry(members)
    const afterDemand = this.demandMap(members)
    if (this.publicationKey(members, presenter) !== before) {
      this.broadcast(members, presenter, afterDemand)
    }
    this.broadcastCameraDemand(members, beforeDemand, afterDemand)
  }

  private async scheduleExpiry(members: Members) {
    const next = Math.min(...Object.values(members).map(member => member.expires))
    if (!Number.isFinite(next)) return
    const alarm = await this.state.storage.getAlarm()
    if (alarm !== next) await this.state.storage.setAlarm(next)
  }

  private publications(members: Members, presenter: string | undefined, excludeUid?: string) {
    return Object.values(members).flatMap(member => {
      if (member.uid === excludeUid) return []
      return (['inputs', 'screen'] as const).flatMap(channel => {
        const connection = member.channels[channel]
        return connection?.ready && (channel !== 'screen' || presenter === member.uid)
          ? connection.tracks.map(track => ({ track, session: connection.session })) : []
      })
    })
  }

  private publicTracks(publications: ReturnType<SfuRoom['publications']>): Publication[] {
    return publications.map(({ track: { id, uid, role, rids } }) => ({ id, uid, role, ...(rids && { rids }) }))
  }

  private publicationKey(members: Members, presenter?: string) {
    return JSON.stringify(this.publicTracks(this.publications(members, presenter)))
  }

  private demandMap(members: Members): Record<string, CameraDemand> {
    const cameraOwner = new Map<string, string>()
    for (const member of Object.values(members)) {
      const inputs = member?.channels.inputs
      if (!inputs?.ready) continue
      for (const track of inputs.tracks) {
        if (track.role === 'camera') cameraOwner.set(track.id, member.uid)
      }
    }
    const perPublisher = new Map<string, Array<{ rid: CameraRid; pinned: boolean }>>()
    for (const member of Object.values(members)) {
      const receive = member?.channels.receive
      if (!receive) continue
      for (const track of receive.tracks) {
        const owner = cameraOwner.get(track.id)
        if (!owner || owner === member.uid) continue
        const list = perPublisher.get(owner) ?? []
        list.push({ rid: track.preferredRid ?? 'a', pinned: Boolean(track.pinned) })
        perPublisher.set(owner, list)
      }
    }
    const demand: Record<string, CameraDemand> = {}
    for (const [uid, entries] of perPublisher) {
      const pinned = entries.some(entry => entry.pinned)
      const best = pinned ? 'a' : maxCameraRid(entries.map(entry => entry.rid))
      if (best) demand[uid] = { rid: best, pinned }
    }
    return demand
  }

  private sendPublications(socket: SfuSocket, publications: Publication[], cameraDemand?: CameraDemand) {
    try {
      socket.send(JSON.stringify({
        type: 'publications',
        publications,
        delivery: true,
        ...(cameraDemand && { cameraDemand: cameraDemand.rid, cameraPinned: cameraDemand.pinned }),
      }))
    } catch { this.dropSocket(socket) }
  }

  private broadcast(members: Members, presenter: string | undefined, demand: Record<string, CameraDemand>) {
    for (const socket of this.state.getWebSockets?.() ?? this.sockets) {
      const member = this.socketMember(socket, members)
      if (member) {
        this.sendPublications(socket, this.publicTracks(this.publications(members, presenter, member.uid)), demand[member.uid])
      }
    }
  }

  private broadcastCameraDemand(
    members: Members,
    beforeDemand: Record<string, CameraDemand>,
    afterDemand: Record<string, CameraDemand>,
  ) {
    for (const socket of this.state.getWebSockets?.() ?? this.sockets) {
      const member = this.socketMember(socket, members)
      if (!member) continue
      const next = afterDemand[member.uid] ?? { rid: 'a' as const, pinned: false }
      const prev = beforeDemand[member.uid] ?? { rid: 'a' as const, pinned: false }
      if (next.rid === prev.rid && next.pinned === prev.pinned) continue
      try { socket.send(JSON.stringify({ type: 'camera-demand', rid: next.rid, pinned: next.pinned })) }
      catch { this.dropSocket(socket) }
    }
  }

  private retire(seat: Seat, member: Member) {
    for (const channel of ['inputs', 'screen', 'receive'] as const) {
      if (!member.channels[channel]) continue
      const cleanup = this.inChannel(seat, channel, () => this.remove(member.channels, channel)).catch(() => {})
      this.state.waitUntil?.(cleanup)
    }
  }

  private prune(members: Members, roster?: Roster) {
    const retired: Array<[Seat, Member]> = []
    for (const [key, member] of Object.entries(members)) {
      const seat = key as Seat
      if (member.expires > Date.now() && (!roster || roster[seat]?.uid === member.uid)) continue
      delete members[seat]
      retired.push([seat, member])
    }
    return retired
  }

  private async updateMembership({ uid, seat, roster, presenter, client, request }: Context) {
    const members = await this.members()
    const previousPresenter = await this.presenter()
    const before = this.publicationKey(members, previousPresenter)
    if (presenter !== previousPresenter) {
      await this.state.storage.put('presenter', presenter ?? null)
      this.currentPresenter = presenter
    }
    const beforeDemand = this.demandMap(members)
    const retired = this.prune(members, roster)
    const persist = async () => {
      await this.save(members, presenter, before, beforeDemand)
      for (const [seat, member] of retired) this.retire(seat, member)
    }
    const previous = members[seat]
    if (request.action === 'leave') {
      if (previous?.client === client) {
        delete members[seat]
        retired.push([seat, previous])
      }
      await persist()
      return { members, publications: [] }
    }
    if (previous && previous.client !== client && request.action !== 'list') {
      await persist()
      throw new Rejected(409, 'The media connection has been replaced')
    }
    if (previous && previous.client !== client) retired.push([seat, previous])
    const member = previous?.client === client ? previous : { uid, client, channels: {}, expires: 0, generation: newRoom() }
    member.expires = Date.now() + leaseMs
    members[seat] = member
    await persist()
    return { member, members, publications: this.publicTracks(this.publications(members, presenter, uid)) }
  }

  private sameMembership(active: Member | undefined, expected: Member): active is Member {
    return active !== undefined && active.uid === expected.uid && active.client === expected.client &&
      active.generation === expected.generation
  }

  private async negotiate(context: Context, channel: SfuChannel, expected: Member) {
    const { member, sources, presenter } = await this.inRoom(async () => {
      const members = await this.members()
      const member = members[context.seat]
      if (!this.sameMembership(member, expected)) throw new Rejected(409, 'The media connection has been replaced')
      const presenter = await this.presenter()
      return { member, presenter, sources: this.publications(members, presenter, member.uid) }
    })
    const original = member.channels[channel]
    const result = await this.operate(sources, member, presenter, context.request).then(
      value => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    // Merge just this channel. Other connections may have changed during the provider request.
    const current = await this.inRoom(async () => {
      const members = await this.members()
      const active = members[context.seat]
      if (!this.sameMembership(active, member)) return false
      const presenter = await this.presenter()
      const before = this.publicationKey(members, presenter)
      const beforeDemand = this.demandMap(members)
      const updated = member.channels[channel]
      if (updated) active.channels[channel] = updated
      else delete active.channels[channel]
      await this.save(members, presenter, before, beforeDemand)
      return true
    })
    if (!current) {
      if (member.channels[channel]?.session !== original?.session) await this.remove(member.channels, channel)
      throw new Rejected(409, 'The media connection has been replaced')
    }
    if (!result.ok) throw result.error
    return result.value
  }

  private async operate(
    publications: ReturnType<SfuRoom['publications']>, member: Member, presenter: string | undefined, request: SfuRequest,
  ) {
    const { channels, uid } = member
    switch (request.action) {
      case 'publish': {
        const { channel, connection, tracks, sdp } = request
        if (channel === 'screen' && presenter !== uid) throw new Rejected(403, 'The presenter seat is required')
        const owned = tracks.map(({ mid, role }) => ({ id: newRoom(), uid, mid, role }))
        await this.remove(channels, channel)
        const value = await this.allocate(connection, owned, session => this.api(`/sessions/${session}/tracks/new`, 'POST', {
          sessionDescription: { type: 'offer', sdp },
          tracks: owned.map(({ id, mid }) => ({ location: 'local', mid, trackName: id })),
        }), 'answer')
        for (const track of value.connection.tracks) {
          if (track.role !== 'camera') continue
          const offered = simulcastRids(sdp, track.mid, 'send')
          const accepted = simulcastRids(value.description.sdp, track.mid, 'recv')
          const rids = offered.filter(rid => accepted.includes(rid))
          if (rids.length > 1) track.rids = rids
        }
        channels[channel] = value.connection
        const cameraLayers = value.connection.tracks.find(track => track.role === 'camera')?.rids
        return { description: value.description, ...(cameraLayers && { cameraLayers }) }
      }
      case 'ready': {
        this.current(channels, request.channel, request.connection).ready = true
        return {}
      }
      case 'subscribe': {
        const selected = request.ids.map(id => publications.find(({ track }) => track.id === id))
        if (!selected.every(item => item !== undefined)) throw new Rejected(409, publicationsChanged)
        const wanted = selected.map(({ track, session }) => {
          const preference = request.layers?.[track.id]
          const preferredRid = track.rids?.includes(preference as CameraRid) ? preference : undefined
          const pinned = track.role === 'camera' && Boolean(request.pinned?.includes(track.id))
          return { track: { ...track, preferredRid, ...(pinned && { pinned: true }) }, session }
        })
        const cloudflareTracks = (entries: typeof wanted) => entries.map(({ track, session }) => ({
          location: 'remote', sessionId: session, trackName: track.id,
          ...(track.preferredRid && { simulcast: simulcastPolicy(track.preferredRid) }),
        }))
        const existing = channels.receive
        if (existing?.id === request.connection) {
          if (!existing.ready) throw new Rejected(409, 'The subscription is awaiting its answer')
          const wantedIds = new Set(request.ids)
          const removed = existing.tracks.filter(track => !wantedIds.has(track.id))
          const kept = existing.tracks.filter(track => wantedIds.has(track.id))
          const keptIds = new Set(kept.map(track => track.id))
          const added = wanted.filter(({ track }) => !keptIds.has(track.id))
          if (removed.length) await this.stop(existing.session, removed)
          for (const track of kept) {
            const match = wanted.find(item => item.track.id === track.id)?.track
            if (match?.pinned) track.pinned = true
            else delete track.pinned
          }
          const updates = kept.flatMap(track => {
            const rid = wanted.find(item => item.track.id === track.id)?.track.preferredRid
            return rid && rid !== track.preferredRid ? [{ track, rid }] : []
          })
          if (updates.length) {
            const result = await this.api(`/sessions/${existing.session}/tracks/update`, 'PUT', {
              tracks: updates.map(({ track, rid }) => ({ mid: track.mid, simulcast: simulcastPolicy(rid) })),
            }).catch(() => undefined)
            for (const { track, rid } of updates) {
              const applied = result?.tracks?.find(item => item.mid === track.mid)
              if (applied && !applied.errorCode) track.preferredRid = rid
            }
          }
          if (!added.length) {
            existing.tracks = kept
            return { tracks: kept }
          }
          const addedTracks = added.map(({ track }) => ({ ...track }))
          const result = await this.api(`/sessions/${existing.session}/tracks/new`, 'POST', {
            tracks: cloudflareTracks(added),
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
        const tracks = wanted.map(({ track }) => track)
        await this.remove(channels, 'receive')
        const value = await this.allocate(request.connection, tracks, session => this.api(`/sessions/${session}/tracks/new`, 'POST', {
          tracks: cloudflareTracks(wanted),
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
