import { afterEach, expect, it, vi } from 'vitest'
import { issueCloudflareCredentials } from '../src/credentials'
import { SfuRoom, parseSfuRequest } from '../src/sfu'
import { TeamCodeDirectory } from '../src/teamCodes'
import type { Roster, Seat } from '../../src/room'
import type { SfuRequest } from '../../src/webrtc/sfuProtocol'

afterEach(() => vi.unstubAllGlobals())

const id = 'a'.repeat(32)
const sdp = 'v=0\r\n'
const env = { SFU_APP_ID: 'app', SFU_APP_SECRET: 'secret' }

function setup() {
  const state = new Map<string, unknown>()
  let alarm: number | null = null
  let sequence = 0
  const provider = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body && JSON.parse(String(init.body))
    if (url.endsWith('/sessions/new')) return Response.json({ sessionId: `session-${++sequence}` })
    if (url.endsWith('/tracks/new')) return Response.json({
      sessionDescription: { type: body.sessionDescription ? 'answer' : 'offer', sdp },
      tracks: body.tracks.map(({ trackName }: { trackName: string }) => ({ trackName, mid: '0' })),
    })
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('fetch', provider)
  const makeRoom = () => new SfuRoom({ storage: {
    get: async <T>(key: string) => structuredClone(state.get(key)) as T,
    put: async <T>(key: string, value: T) => { state.set(key, structuredClone(value)) },
    getAlarm: async () => alarm,
    setAlarm: async value => { alarm = value },
  } }, env)
  const room = makeRoom()
  const roster: Roster = {
    1: { uid: 'alex', name: 'Alex', mic: true, camera: true, mediaTransport: 'sfu' },
    2: { uid: 'bryn', name: 'Bryn', mic: true, camera: true, mediaTransport: 'sfu' },
  }
  const call = (seat: Seat, request: SfuRequest, presenter?: string, object = room) => object.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: roster[seat]?.uid, seat, client: seat.repeat(32), roster, presenter, request,
    }),
  }))
  return { provider, call, roster, makeRoom }
}

it('issues Cloudflare TURN credentials with TLS port 443 and a bounded expiry', async () => {
  const fetch = vi.fn(async () => Response.json({
    iceServers: [
      { urls: ['stun:stun.cloudflare.com:3478'] },
      { urls: ['turns:turn.cloudflare.com:443?transport=tcp'], username: 'token', credential: 'password' },
    ],
  }))
  vi.stubGlobal('fetch', fetch)
  const start = Date.now()
  const result = await issueCloudflareCredentials('key', 'token')
  expect(result.iceServers[1].urls).toEqual(['turns:turn.cloudflare.com:443?transport=tcp'])
  expect(result.expiresAt - start).toBeGreaterThanOrEqual(14_400_000)
  expect(fetch).toHaveBeenCalledWith(
    'https://rtc.live.cloudflare.com/v1/turn/keys/key/credentials/generate-ice-servers',
    expect.objectContaining({ redirect: 'manual', body: JSON.stringify({ ttl: 14_400, customIdentifier: 'iconnect' }) }),
  )
})

it('publishes only ready tracks, authorizes subscriptions, and withdraws tracks on leave', async () => {
  const { call, provider, makeRoom } = setup()
  expect((await call('1', { action: 'publish', channel: 'inputs', connection: id, sdp, tracks: [
    { role: 'camera', mid: '0' },
  ] })).status).toBe(200)
  expect(await (await call('2', { action: 'list' })).json()).toEqual({ publications: [] })
  expect((await call('2', { action: 'subscribe', connection: id, ids: [id] })).status).toBe(409)
  expect((await call('1', { action: 'ready', channel: 'inputs', connection: id })).status).toBe(200)
  const { publications } = await (await call('2', { action: 'list' }, undefined, makeRoom())).json()
  expect(publications).toEqual([{ uid: 'alex', role: 'camera', id: expect.stringMatching(/^[a-f0-9]{32}$/) }])
  expect((await call('2', { action: 'subscribe', connection: id, ids: [publications[0].id] })).status).toBe(200)
  expect((await call('2', { action: 'answer', connection: id, sdp })).status).toBe(200)
  expect((await call('2', { action: 'answer', connection: id, sdp })).status).toBe(409)
  expect((await call('1', { action: 'leave' })).status).toBe(200)
  expect(await (await call('2', { action: 'list' })).json()).toEqual({ publications: [] })
  expect(provider).toHaveBeenCalledWith(expect.stringMatching(/\/tracks\/close$/), expect.any(Object))
})

it('requires the active presenter for screen publications and stops listing them after a takeover', async () => {
  const { call, provider } = setup()
  const publish = {
    action: 'publish', channel: 'screen', connection: id, sdp, tracks: [{ mid: '0', role: 'screen' }],
  } satisfies SfuRequest
  expect((await call('1', publish, 'bryn')).status).toBe(403)
  expect(provider).not.toHaveBeenCalled()
  expect((await call('1', publish, 'alex')).status).toBe(200)
  await call('1', { action: 'ready', channel: 'screen', connection: id }, 'alex')
  expect((await (await call('2', { action: 'list' }, 'alex')).json()).publications).toHaveLength(1)
  expect((await (await call('2', { action: 'list' }, 'bryn')).json()).publications).toHaveLength(0)
  expect(parseSfuRequest({ ...publish, channel: 'inputs' })).toBeUndefined()
})

it('issues and resolves a single reusable team code, cleans expired entries, and rate-limits guesses', async () => {
  const state = new Map<string, unknown>()
  const directory = new TeamCodeDirectory({ storage: {
    get: async <T>(key: string) => structuredClone(state.get(key)) as T | undefined,
    put: async <T>(key: string, value: T) => { state.set(key, structuredClone(value)) },
    delete: async (key: string) => state.delete(key),
    list: async <T>({ prefix = '' }: { prefix?: string } = {}) => {
      const result = new Map<string, T>()
      for (const [key, value] of state) {
        if (key.startsWith(prefix)) result.set(key, structuredClone(value) as T)
      }
      return result
    },
    getAlarm: async () => null,
    setAlarm: async () => {},
  } })
  const issued = await directory.fetch(new Request('https://directory.test', {
    method: 'POST',
    body: JSON.stringify({ action: 'issue', room: id, uid: 'alex' }),
  }))
  const { code } = await issued.json() as { code: string }
  expect(code).toMatch(/^[0-9]{4}$/)

  // A second participant joining the same room receives the same code instead of orphaning the first.
  const secondIssue = await directory.fetch(new Request('https://directory.test', {
    method: 'POST',
    body: JSON.stringify({ action: 'issue', room: id, uid: 'bryn' }),
  }))
  expect(await secondIssue.json()).toEqual({ code })

  expect(await (await directory.fetch(new Request('https://directory.test', {
    method: 'POST',
    body: JSON.stringify({ action: 'resolve', code, source: '203.0.113.1' }),
  }))).json()).toEqual({ room: id })

  // Rate limits repeated guesses from the same source IP.
  for (let i = 0; i < 9; i++) {
    expect((await directory.fetch(new Request('https://directory.test', {
      method: 'POST',
      body: JSON.stringify({ action: 'resolve', code: '9999', source: '203.0.113.1' }),
    }))).status).toBe(200)
  }
  expect((await directory.fetch(new Request('https://directory.test', {
    method: 'POST',
    body: JSON.stringify({ action: 'resolve', code: '9999', source: '203.0.113.1' }),
  }))).status).toBe(429)

  // Expired entries are swept by alarm() and reclaimed cleanly.
  state.set('code:1234', { room: 'b'.repeat(32), uid: 'casey', expiresAt: Date.now() - 1000 })
  state.set(`room:${'b'.repeat(32)}`, '1234')
  await directory.alarm()
  expect(state.has('code:1234')).toBe(false)
  expect(state.has(`room:${'b'.repeat(32)}`)).toBe(false)

  await directory.fetch(new Request('https://directory.test', {
    method: 'POST',
    body: JSON.stringify({ action: 'release', room: id }),
  }))
  expect(await (await directory.fetch(new Request('https://directory.test', {
    method: 'POST',
    body: JSON.stringify({ action: 'resolve', code, source: '203.0.113.2' }),
  }))).json()).toEqual({ room: null })
})

it('broadcasts live presenter screen tracks over hibernated WebSockets without stale presenter snapshots', async () => {
  const state = new Map<string, unknown>()
  const sockets: Array<{
    sent: string[]
    attachment?: unknown
    serializeAttachment(v: unknown): void
    deserializeAttachment(): unknown
    send(v: string): void
    addEventListener(): void
  }> = []
  const makeSocket = () => {
    const ws = {
      sent: [] as string[],
      attachment: undefined as unknown,
      serializeAttachment(v: unknown) { ws.attachment = structuredClone(v) },
      deserializeAttachment() { return ws.attachment },
      send(v: string) { ws.sent.push(v) },
      addEventListener() {},
    }
    return ws
  }
  const provider = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body && JSON.parse(String(init.body))
    if (url.endsWith('/sessions/new')) return Response.json({ sessionId: 'session-1' })
    if (url.endsWith('/tracks/new')) return Response.json({
      sessionDescription: { type: body.sessionDescription ? 'answer' : 'offer', sdp },
      tracks: body.tracks.map(({ trackName }: { trackName: string }) => ({ trackName, mid: '0' })),
    })
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('fetch', provider)
  vi.stubGlobal('WebSocketPair', class {
    0 = {}
    1 = makeSocket()
  })
  const origResponse = globalThis.Response
  vi.stubGlobal('Response', class extends origResponse {
    constructor(body: BodyInit | null, init?: ResponseInit) {
      super(body, init?.status === 101 ? { ...init, status: 200 } : init)
    }
  })
  const roster: Roster = {
    1: { uid: 'alex', name: 'Alex', mic: true, camera: true, mediaTransport: 'sfu' },
    2: { uid: 'bryn', name: 'Bryn', mic: true, camera: true, mediaTransport: 'sfu' },
  }
  const room = new SfuRoom({
    storage: {
      get: async <T>(key: string) => structuredClone(state.get(key)) as T,
      put: async <T>(key: string, value: T) => { state.set(key, structuredClone(value)) },
      getAlarm: async () => null,
      setAlarm: async () => {},
    },
    acceptWebSocket(ws) { sockets.push(ws as never) },
    getWebSockets() { return sockets as never },
  }, env)

  // Seat 2 opens WebSocket before anyone is presenting (presenter === undefined).
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    headers: { Upgrade: 'websocket' },
    body: JSON.stringify({ uid: 'bryn', seat: '2', client: '2'.repeat(32), roster, request: { action: 'list' } }),
  }))
  expect(sockets).toHaveLength(1)

  // Seat 1 later claims presenter and publishes screen; Seat 2's socket must receive the screen publication.
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'alex', seat: '1', client: '1'.repeat(32), roster, presenter: 'alex',
      request: { action: 'publish', channel: 'screen', connection: id, sdp, tracks: [{ mid: '0', role: 'screen' }] },
    }),
  }))
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'alex', seat: '1', client: '1'.repeat(32), roster, presenter: 'alex',
      request: { action: 'ready', channel: 'screen', connection: id },
    }),
  }))

  const lastMessage = JSON.parse(sockets[0].sent.at(-1)!) as { type: string; publications: Array<{ uid: string; role: string }> }
  expect(lastMessage.type).toBe('publications')
  expect(lastMessage.publications).toEqual([expect.objectContaining({ uid: 'alex', role: 'screen' })])
})

it('supports incremental subscribe without recreating the SFU session and relays chat/media over WebSocket', async () => {
  const state = new Map<string, unknown>()
  const sockets: Array<{
    sent: Array<string | ArrayBuffer>
    attachment?: unknown
    serializeAttachment(v: unknown): void
    deserializeAttachment(): unknown
    send(v: string | ArrayBuffer): void
    addEventListener(): void
  }> = []
  const makeSocket = () => {
    const ws = {
      sent: [] as Array<string | ArrayBuffer>,
      attachment: undefined as unknown,
      serializeAttachment(v: unknown) { ws.attachment = structuredClone(v) },
      deserializeAttachment() { return ws.attachment },
      send(v: string | ArrayBuffer) { ws.sent.push(v) },
      addEventListener() {},
    }
    return ws
  }
  let sessionSeq = 0
  let midSeq = 0
  const provider = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body && JSON.parse(String(init.body))
    if (url.endsWith('/sessions/new')) return Response.json({ sessionId: `session-${++sessionSeq}` })
    if (url.endsWith('/tracks/new')) return Response.json({
      sessionDescription: { type: body.sessionDescription ? 'answer' : 'offer', sdp },
      tracks: body.tracks.map(({ trackName }: { trackName: string }) => ({ trackName, mid: String(midSeq++) })),
    })
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('fetch', provider)
  vi.stubGlobal('WebSocketPair', class {
    0 = {}
    1 = makeSocket()
  })
  const origResponse = globalThis.Response
  vi.stubGlobal('Response', class extends origResponse {
    constructor(body: BodyInit | null, init?: ResponseInit) {
      super(body, init?.status === 101 ? { ...init, status: 200 } : init)
    }
  })
  const roster: Roster = {
    1: { uid: 'alex', name: 'Alex', mic: true, camera: true, mediaTransport: 'sfu' },
    2: { uid: 'bryn', name: 'Bryn', mic: true, camera: true, mediaTransport: 'sfu' },
    3: { uid: 'casey', name: 'Casey', mic: true, camera: true, mediaTransport: 'sfu' },
  }
  const room = new SfuRoom({
    storage: {
      get: async <T>(key: string) => structuredClone(state.get(key)) as T,
      put: async <T>(key: string, value: T) => { state.set(key, structuredClone(value)) },
      getAlarm: async () => null,
      setAlarm: async () => {},
    },
    acceptWebSocket(ws) { sockets.push(ws as never) },
    getWebSockets() { return sockets as never },
  }, env)

  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'alex', seat: '1', client: '1'.repeat(32), roster,
      request: { action: 'publish', channel: 'inputs', connection: id, sdp, tracks: [{ mid: '0', role: 'mic' }] },
    }),
  }))
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({ uid: 'alex', seat: '1', client: '1'.repeat(32), roster, request: { action: 'ready', channel: 'inputs', connection: id } }),
  }))
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'casey', seat: '3', client: '3'.repeat(32), roster,
      request: { action: 'publish', channel: 'inputs', connection: id, sdp, tracks: [{ mid: '0', role: 'mic' }] },
    }),
  }))
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({ uid: 'casey', seat: '3', client: '3'.repeat(32), roster, request: { action: 'ready', channel: 'inputs', connection: id } }),
  }))

  const list = await (await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({ uid: 'bryn', seat: '2', client: '2'.repeat(32), roster, request: { action: 'list' } }),
  }))).json() as { publications: Array<{ id: string; uid: string }> }
  expect(list.publications).toHaveLength(2)
  const alexTrack = list.publications.find(p => p.uid === 'alex')!.id
  const caseyTrack = list.publications.find(p => p.uid === 'casey')!.id

  // Initial subscribe allocates one receive session for Alex's track.
  const sub1 = await (await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'bryn', seat: '2', client: '2'.repeat(32), roster,
      request: { action: 'subscribe', connection: id, ids: [alexTrack] },
    }),
  }))).json() as { tracks: Array<{ id: string; mid: string }>; description?: RTCSessionDescriptionInit }
  expect(sub1.description).toBeDefined()
  const alexMid = sub1.tracks[0].mid
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({ uid: 'bryn', seat: '2', client: '2'.repeat(32), roster, request: { action: 'answer', connection: id, sdp } }),
  }))

  const sessionsBefore = provider.mock.calls.filter(([u]) => String(u).endsWith('/sessions/new')).length
  // Incremental subscribe adds Casey's track on the SAME session and keeps Alex's MID untouched.
  const sub2 = await (await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'bryn', seat: '2', client: '2'.repeat(32), roster,
      request: { action: 'subscribe', connection: id, ids: [alexTrack, caseyTrack] },
    }),
  }))).json() as { tracks: Array<{ id: string; mid: string }>; description?: RTCSessionDescriptionInit }
  expect(sub2.tracks.find(t => t.id === alexTrack)?.mid).toBe(alexMid)
  expect(sub2.tracks).toHaveLength(2)
  expect(provider.mock.calls.filter(([u]) => String(u).endsWith('/sessions/new')).length).toBe(sessionsBefore)

  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({ uid: 'bryn', seat: '2', client: '2'.repeat(32), roster, request: { action: 'answer', connection: id, sdp } }),
  }))

  // Incremental removal closes only Alex's MID without triggering renegotiation SDP.
  const sub3 = await (await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'bryn', seat: '2', client: '2'.repeat(32), roster,
      request: { action: 'subscribe', connection: id, ids: [caseyTrack] },
    }),
  }))).json() as { tracks: Array<{ id: string; mid: string }>; description?: RTCSessionDescriptionInit }
  expect(sub3.description).toBeUndefined()
  expect(sub3.tracks).toHaveLength(1)
  expect(sub3.tracks[0].id).toBe(caseyTrack)

  // Allows up to 26 track IDs in subscribe validation and rejects 27.
  expect(parseSfuRequest({
    action: 'subscribe', connection: id,
    ids: Array.from({ length: 26 }, (_, i) => i.toString(16).padStart(32, '0')),
  })).toBeDefined()
  expect(parseSfuRequest({
    action: 'subscribe', connection: id,
    ids: Array.from({ length: 27 }, (_, i) => i.toString(16).padStart(32, '0')),
  })).toBeUndefined()

  // WebSocket relays chat and binary file chunks to other sockets only.
  await room.fetch(new Request('https://room.test', {
    method: 'POST', headers: { Upgrade: 'websocket' },
    body: JSON.stringify({ uid: 'alex', seat: '1', client: '1'.repeat(32), roster, request: { action: 'list' } }),
  }))
  await room.fetch(new Request('https://room.test', {
    method: 'POST', headers: { Upgrade: 'websocket' },
    body: JSON.stringify({ uid: 'bryn', seat: '2', client: '2'.repeat(32), roster, request: { action: 'list' } }),
  }))
  room.webSocketMessage(sockets[0] as never, JSON.stringify({ type: 'chat', payload: '{"id":"1","text":"hi","sentAt":1}' }))
  expect(JSON.parse(String(sockets[1].sent.at(-1)))).toEqual({
    type: 'chat', from: 'alex', payload: '{"id":"1","text":"hi","sentAt":1}',
  })
  const chunk = new Uint8Array([1, 2, 3, 4]).buffer
  room.webSocketMessage(sockets[0] as never, chunk)
  const receivedBin = sockets[1].sent.at(-1) as ArrayBuffer
  expect(receivedBin).toBeInstanceOf(ArrayBuffer)
  const decoded = new Uint8Array(receivedBin)
  expect(new TextDecoder().decode(decoded.subarray(1, 1 + decoded[0]))).toBe('alex')
  expect(Array.from(decoded.subarray(1 + decoded[0]))).toEqual([1, 2, 3, 4])
})
