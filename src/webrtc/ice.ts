import { stun, turnEndpoint } from '../config'
import type { RoomConnection } from '../firebase/room'

export type TurnRouting = {
  status: 'preferred' | 'no-location' | 'lookup-unavailable' | 'no-eligible-region' | 'provider-fallback'
  region?: string
}

function routingInfo(value: unknown): TurnRouting | undefined {
  if (!value || typeof value !== 'object') return
  const { status, region } = value as Record<string, unknown>
  const statuses = ['preferred', 'no-location', 'lookup-unavailable', 'no-eligible-region', 'provider-fallback']
  if (typeof status !== 'string' || !statuses.includes(status)) return
  return {
    status: status as TurnRouting['status'],
    ...(typeof region === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(region) && region.length <= 32 ? { region } : {}),
  }
}

export function withStun(servers: RTCIceServer[]) {
  const urls = new Set(servers.flatMap(server => typeof server.urls === 'string' ? [server.urls] : server.urls))
  const missing = stun.filter(server => {
    const list = typeof server.urls === 'string' ? [server.urls] : server.urls
    return !list.some(url => urls.has(url))
  })
  return missing.length ? [...missing, ...servers] : servers
}

export class RelayCredentials {
  private cached?: { iceServers: RTCIceServer[]; expiresAt: number; routing?: TurnRouting }
  private pending?: Promise<RTCIceServer[]>
  private controller = new AbortController()
  constructor(private room: RoomConnection) {}

  get available() { return Boolean(turnEndpoint) }
  get routing() { return this.cached?.routing }

  get() {
    if (!turnEndpoint) return Promise.resolve([])
    if (this.cached && this.cached.expiresAt > Date.now() + 60_000) {
      return Promise.resolve(this.cached.iceServers)
    }
    this.pending ??= this.fetch(turnEndpoint).finally(() => { this.pending = undefined })
    return this.pending
  }

  close() { this.controller.abort() }

  private async fetch(endpoint: string) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${await this.room.getToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: this.room.roomId, seat: this.room.seat }),
      signal: AbortSignal.any([this.controller.signal, AbortSignal.timeout(20_000)]),
    })
    if (!response.ok) throw new Error('The TURN service is unavailable.')
    const value = await response.json() as typeof this.cached
    if (!Array.isArray(value?.iceServers) || !Number.isFinite(value.expiresAt) || value.expiresAt <= Date.now()) {
      throw new Error('The TURN service returned invalid credentials.')
    }
    this.cached = { ...value, routing: routingInfo(value.routing) }
    return value.iceServers
  }
}
