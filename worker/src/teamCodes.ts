import { validRoom } from '../../src/room'

export interface TeamCodeStorage {
  get<T>(key: string): Promise<T | undefined>
  put<T>(key: string, value: T): Promise<void>
  delete(key: string): Promise<boolean>
  list?<T>(options?: { prefix?: string }): Promise<Map<string, T>>
  getAlarm(): Promise<number | null>
  setAlarm(scheduledTime: number): Promise<void>
}

type Entry = { room: string; uid: string; expiresAt: number }
type ResolveAttempt = { count: number; resetAt: number }

const ttlMs = 4 * 60 * 60 * 1000
const resolveWindowMs = 5 * 60 * 1000
const maxResolveAttemptsPerWindow = 10

export interface TeamCodeNamespace {
  idFromName(name: string): unknown
  get(id: unknown): { fetch(request: Request): Promise<Response> }
}

export class TeamCodeDirectory {
  private resolveAttempts = new Map<string, ResolveAttempt>()
  constructor(private state: { storage: TeamCodeStorage }) {}

  async fetch(request: Request) {
    const action = await request.json() as {
      action?: unknown; code?: unknown; room?: unknown; uid?: unknown; source?: unknown
    }
    const now = Date.now()
    if (action.action === 'resolve') {
      if (typeof action.code !== 'string' || !/^[0-9]{4}$/.test(action.code)) {
        return Response.json({ error: 'Invalid team code' }, { status: 400 })
      }
      const source = typeof action.source === 'string' && action.source ? action.source : 'unknown'
      if (!this.allowResolve(source, now)) {
        return Response.json({ error: 'Too many team-code attempts' }, { status: 429 })
      }
      const entry = await this.state.storage.get<Entry>(`code:${action.code}`)
      if (!entry || entry.expiresAt <= now) {
        if (entry) await this.deleteEntry(action.code, entry.room)
        return Response.json({ room: null })
      }
      return Response.json({ room: entry.room })
    }
    if (action.action === 'issue') {
      if (!validRoom(action.room) || typeof action.uid !== 'string' || !action.uid) {
        return Response.json({ error: 'Invalid team-code issuance' }, { status: 400 })
      }
      const existing = await this.state.storage.get<string>(`room:${action.room}`)
      if (existing) {
        const entry = await this.state.storage.get<Entry>(`code:${existing}`)
        if (entry && entry.room === action.room && entry.expiresAt > now) {
          return Response.json({ code: existing })
        }
        await this.deleteEntry(existing, action.room)
      }
      for (let attempt = 0; attempt < 40; attempt++) {
        const random = crypto.getRandomValues(new Uint32Array(1))[0]
        const code = (random % 10_000).toString().padStart(4, '0')
        const occupied = await this.state.storage.get<Entry>(`code:${code}`)
        if (occupied && occupied.expiresAt > now) continue
        if (occupied) await this.deleteEntry(code, occupied.room)
        const entry: Entry = { room: action.room, uid: action.uid, expiresAt: now + ttlMs }
        await this.state.storage.put(`code:${code}`, entry)
        await this.state.storage.put(`room:${action.room}`, code)
        await this.scheduleNextAlarm(now + ttlMs)
        return Response.json({ code })
      }
      return Response.json({ error: 'No team code available' }, { status: 503 })
    }
    if (action.action === 'release') {
      if (!validRoom(action.room)) return Response.json({ error: 'Invalid room' }, { status: 400 })
      const code = await this.state.storage.get<string>(`room:${action.room}`)
      if (code) await this.deleteEntry(code, action.room)
      return Response.json({ ok: true })
    }
    return Response.json({ error: 'Unknown team-code operation' }, { status: 400 })
  }

  async alarm() {
    if (!this.state.storage.list) return
    const now = Date.now()
    const entries = await this.state.storage.list<Entry>({ prefix: 'code:' })
    let earliest: number | undefined
    for (const [key, entry] of entries) {
      const code = key.slice('code:'.length)
      if (!entry || entry.expiresAt <= now) {
        await this.deleteEntry(code, entry?.room)
      } else if (earliest === undefined || entry.expiresAt < earliest) {
        earliest = entry.expiresAt
      }
    }
    if (earliest !== undefined) await this.state.storage.setAlarm(earliest)
  }

  private allowResolve(source: string, now: number) {
    for (const [key, attempt] of this.resolveAttempts) {
      if (attempt.resetAt <= now) this.resolveAttempts.delete(key)
    }
    const existing = this.resolveAttempts.get(source)
    if (!existing || existing.resetAt <= now) {
      if (this.resolveAttempts.size >= 1000) {
        const oldest = this.resolveAttempts.keys().next().value
        if (oldest !== undefined) this.resolveAttempts.delete(oldest)
      }
      this.resolveAttempts.set(source, { count: 1, resetAt: now + resolveWindowMs })
      return true
    }
    if (existing.count >= maxResolveAttemptsPerWindow) return false
    existing.count += 1
    return true
  }

  private async deleteEntry(code: string, room?: string) {
    await this.state.storage.delete(`code:${code}`)
    if (room) {
      const mapped = await this.state.storage.get<string>(`room:${room}`)
      if (mapped === code) await this.state.storage.delete(`room:${room}`)
    }
  }

  private async scheduleNextAlarm(target: number) {
    const alarm = await this.state.storage.getAlarm()
    if (alarm === null || alarm < Date.now() || alarm > target) {
      await this.state.storage.setAlarm(target)
    }
  }
}
