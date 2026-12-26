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
  uid: string; seat: Seat; roster: Roster; presenter?: string; client: string; request: SfuRequest
}
type TrackResult = { mid?: string; trackName?: string; errorCode?: string }
type SfuResult = { sessionId?: string; sessionDescription?: RTCSessionDescriptionInit; tracks?: TrackResult[]; errorCode?: string }

interface Storage {
  get<T>(key: string): Promise<T | undefined>
  put<T>(key: string, value: T): Promise<void>
  getAlarm(): Promise<number | null>
  setAlarm(scheduledTime: number): Promise<void>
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
  if (action === 'subscribe' && Array.isArray(ids) && ids.length > 0 && ids.length <= 8 &&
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
  constructor(private state: { storage: Storage }, private env: SfuEnv) {}

  async fetch(request: Request) {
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

  async alarm() {
    const task = this.queue.then(async () => {
      const members = await this.members()
      await this.prune(members)
      await this.save(members)
    })
    this.queue = task.then(() => {}, () => {})
    await task
  }

  private members() { return this.state.storage.get<Members>('members').then(value => value ?? {}) }

  private async save(members: Members) {
    await this.state.storage.put('members', members)
    const next = Math.min(...Object.values(members).map(member => member.expires))
    if (Number.isFinite(next)) {
      const alarm = await this.state.storage.getAlarm()
      if (alarm === null || alarm < Date.now() || alarm > next) await this.state.storage.setAlarm(next)
    }
  }

  private async prune(members: Members, roster?: Roster) {
    await Promise.all(Object.entries(members).map(async ([key, member]) => {
      const seat = key as Seat
      if (member.expires > Date.now() && (!roster || roster[seat]?.uid === member.uid)) return
      delete members[seat]
      await this.stopMember(member)
    }))
  }

  private async execute({ uid, seat, roster, presenter, client, request }: Context) {
    const members = await this.members()
    await this.prune(members, roster)
    const previous = members[seat]
    if (request.action === 'leave') {
      if (previous?.client === client) {
        delete members[seat]
        await this.stopMember(previous)
      }
      await this.save(members)
      return {}
    }
    if (previous && previous.client !== client && request.action !== 'list') {
      throw new Rejected(409, 'The media connection has been replaced')
    }
    if (previous && previous.client !== client) await this.stopMember(previous)
    const member = previous?.client === client ? previous : { uid, client, channels: {}, expires: 0 }
    member.expires = Date.now() + leaseMs
    members[seat] = member
    try {
      return await this.operate(members, member, presenter, request)
    } finally {
      await this.save(members)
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
