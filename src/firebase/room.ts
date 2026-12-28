import { signInAnonymously } from 'firebase/auth'
import {
  get, onDisconnect, onValue, ref, remove, set, update,
  type DatabaseReference, type OnDisconnect,
} from 'firebase/database'
import { newRoom, seats, validRoom, validTeamCode, type Member, type Presenter, type Roster, type Seat } from '../room'
import { emulator, teamCodeEndpoint } from '../config'
import { openFirebase } from './client'

export async function resolveTeamCode(code: string): Promise<string | undefined> {
  if (!validTeamCode(code) || !teamCodeEndpoint) return undefined
  const service = openFirebase()
  try {
    await signInAnonymously(service.auth)
    const token = await service.auth.currentUser?.getIdToken()
    if (!token) return undefined
    const response = await fetch(teamCodeEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'resolve', code }),
    })
    if (!response.ok) return undefined
    const data = await response.json() as { room?: unknown }
    if (!validRoom(data.room)) return undefined
    const roster = (await get(ref(service.db, `rooms/${data.room}/seats`))).val() as Roster | null
    const occupied = Boolean(roster && seats.some(seat => Boolean(roster[seat])))
    return occupied ? data.room : undefined
  } finally {
    service.close()
  }
}

export class RoomFull extends Error {
  constructor() { super('This room is full. Try again when a place opens.') }
}

export class PresenterBusy extends Error {
  constructor() { super('Someone else is already sharing.') }
}

export class RoomConnection {
  private service = openFirebase()
  private cleanup = new Map<DatabaseReference, OnDisconnect>()
  private listeners: (() => void)[] = []
  private closed = false
  private leaving = false
  private admitted = false
  private connected = false
  private seatRef?: DatabaseReference
  private presenterRef?: DatabaseReference
  private uid = ''
  seat?: Seat
  // Emulator calls use local peer connections without external services.
  readonly usesSfu = !emulator

  constructor(readonly roomId: string) {}

  at(path: string) {
    return ref(this.service.db, `rooms/${this.roomId}/${path}`)
  }

  async join(member: Omit<Member, 'uid'>, disconnected: () => void) {
    const { user } = await signInAnonymously(this.service.auth)
    this.ensureOpen()
    this.uid = user.uid
    await new Promise<void>(resolve => {
      this.listeners.push(onValue(ref(this.service.db, '.info/connected'), snapshot => {
        this.connected = snapshot.val() === true
        if (this.connected) resolve()
        else if (this.admitted && !this.leaving) disconnected()
      }))
    })
    this.ensureOpen()

    const rosterSnapshot = await get(this.at('seats'))
    const roster = rosterSnapshot.val() as Roster | null
    if (roster && seats.some(seat => roster[seat] && roster[seat]?.mediaTransport !== 'sfu')) {
      throw new Error('This room is using an older app version. Ask everyone to leave and rejoin with the updated app.')
    }
    const outgoing = this.at(`signals/${this.uid}`)
    await this.arm(outgoing)
    for (const seat of seats) {
      if (roster?.[seat]) continue
      const place = this.at(`seats/${seat}`)
      try {
        await this.arm(place)
        await set(place, { ...member, uid: this.uid, mediaTransport: 'sfu' })
        this.ensureOpen()
        this.seat = seat
        this.seatRef = place
        this.admitted = true
        if (!this.connected) disconnected()
        return this.uid
      } catch (error) {
        this.ensureOpen()
        const occupied = (await get(place)).exists()
        if (!occupied) throw error
        await this.disarm(place)
      }
    }
    throw new RoomFull()
  }

  watch(
    roster: (items: Roster) => void,
    presenter: (presenter: Presenter | null) => void,
    teamCode?: (code: string | undefined) => void,
  ) {
    this.listeners.push(onValue(this.at('seats'), snap => roster(snap.val() ?? {})))
    this.listeners.push(onValue(this.at('presenter'), snap => presenter(snap.val())))
    if (teamCode) {
      this.listeners.push(onValue(this.at('teamCode'), snap => {
        const val = snap.val()
        teamCode(validTeamCode(val) ? val : undefined)
      }))
    }
  }

  async ensureTeamCode(): Promise<string | undefined> {
    if (!this.seat || this.leaving || !teamCodeEndpoint) return undefined
    const existing = (await get(this.at('teamCode'))).val()
    if (validTeamCode(existing)) return existing
    const token = await this.getToken()
    const response = await fetch(teamCodeEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(5_000),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'issue', room: this.roomId, seat: this.seat, uid: this.uid }),
    })
    if (!response.ok) return undefined
    const data = await response.json() as { code?: unknown }
    if (!validTeamCode(data.code)) return undefined
    await set(this.at('teamCode'), data.code)
    return data.code
  }

  updateMedia(status: Pick<Member, 'camera' | 'mic'>) {
    return this.seatRef && !this.leaving ? update(this.seatRef, status) : Promise.resolve()
  }

  async claimPresenter(): Promise<Presenter> {
    if (!this.seat || this.leaving) throw new Error('Reconnect before sharing.')
    const path = this.at('presenter')
    const current = (await get(path)).val() as Presenter | null
    if (current) {
      // Rules allow this deletion only if the previous presenter has left.
      try { await remove(path) }
      catch { throw new PresenterBusy() }
    }
    this.ensureOpen()
    try {
      await this.arm(path)
      const presenter = { uid: this.uid, seat: this.seat, shareId: newRoom() }
      await set(path, presenter)
      this.ensureOpen()
      this.presenterRef = path
      return presenter
    } catch (error) {
      await this.disarm(path)
      if (String(error).includes('PERMISSION_DENIED')) throw new PresenterBusy()
      throw error
    }
  }

  async releasePresenter() {
    const path = this.presenterRef
    this.presenterRef = undefined
    if (path) await this.release(path)
  }

  getToken() {
    const user = this.service.auth.currentUser
    if (!user || this.leaving) throw new Error('The room session has ended.')
    return user.getIdToken()
  }

  async leave() {
    if (this.closed || this.leaving) return
    this.leaving = true
    await Promise.race([
      (async () => {
        await this.releasePresenter()
        await this.cleanupTeamCodeIfLast()
        if (this.seatRef) await this.release(this.seatRef)
        await Promise.allSettled([...this.cleanup.keys()].map(path => this.release(path)))
      })(),
      new Promise<void>(resolve => setTimeout(resolve, 900)),
    ])
    this.close()
  }

  private async cleanupTeamCodeIfLast() {
    if (!this.seat) return
    try {
      const [rosterSnap, codeSnap] = await Promise.all([get(this.at('seats')), get(this.at('teamCode'))])
      const roster = rosterSnap.val() as Roster | null
      const code = codeSnap.val()
      const others = Boolean(roster && seats.some(seat => seat !== this.seat && Boolean(roster[seat])))
      if (others || !validTeamCode(code)) return
      if (teamCodeEndpoint) {
        try {
          const token = await this.service.auth.currentUser?.getIdToken()
          if (token) {
            await fetch(teamCodeEndpoint, {
              method: 'POST',
              signal: AbortSignal.timeout(5_000),
              headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ action: 'release', room: this.roomId, seat: this.seat }),
            })
          }
        } catch {
          // Team-code cleanup is best-effort; stale entries expire in the directory.
        }
      }
      await Promise.allSettled([remove(this.at('teamCode'))])
    } catch {
      // Best-effort cleanup; stale codes are also reclaimable by security rules.
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.listeners.splice(0).forEach(unsubscribe => unsubscribe())
    this.service.close()
  }

  private ensureOpen() {
    if (this.closed || this.leaving) throw new Error('The room session has ended.')
  }

  private async arm(path: DatabaseReference) {
    this.ensureOpen()
    const disconnect = onDisconnect(path)
    await disconnect.remove()
    this.ensureOpen()
    this.cleanup.set(path, disconnect)
  }

  private async disarm(path: DatabaseReference) {
    const disconnect = this.cleanup.get(path)
    this.cleanup.delete(path)
    if (disconnect) await disconnect.cancel().catch(() => {})
  }

  private async release(path: DatabaseReference) {
    await remove(path).then(() => this.disarm(path)).catch(() => {})
  }
}
