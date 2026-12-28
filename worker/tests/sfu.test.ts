import { afterEach, expect, it, vi } from 'vitest'
import { issueCloudflareCredentials } from '../src/credentials'
import { encodeTargetedChunk } from '../../src/webrtc/deliveryProtocol'
import { handle } from '../src/index'
import { SfuRoom, parseSfuRequest } from '../src/sfu'
import { TeamCodeDirectory } from '../src/teamCodes'
import { seats, type Roster, type Seat } from '../../src/room'
import type { SfuRequest } from '../../src/webrtc/sfuProtocol'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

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

it('keeps 12 quiet memberships alive for an hour across alarms and object restarts', async () => {
  const { call, provider, roster, makeRoom } = setup()
  let now = 0
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  for (const seat of seats) {
    roster[seat] ??= { uid: `member-${seat}`, name: seat, mic: true, camera: false, mediaTransport: 'sfu' }
  }
  let room = makeRoom()
  for (const seat of seats) {
    const publication = { action: 'publish', channel: 'inputs', connection: id, sdp, tracks: [{ mid: '0', role: 'mic' }] } as const
    expect((await call(seat, { ...publication, tracks: [...publication.tracks] }, undefined, room)).status).toBe(200)
    expect((await call(seat, { action: 'ready', channel: 'inputs', connection: id }, undefined, room)).status).toBe(200)
  }
  const original = await (await call('1', { action: 'list' }, undefined, room)).json()
  expect(original.publications).toHaveLength(11)
  for (now = 40_000; now <= 3_600_000; now += 40_000) {
    if (now % 120_000 === 0) room = makeRoom()
    await room.alarm()
    const snapshots = await Promise.all(seats.map(async seat => {
      const response = await call(seat, { action: 'list' }, undefined, room)
      expect(response.status).toBe(200)
      return response.json()
    }))
    expect(snapshots[0]).toEqual(original)
    for (const snapshot of snapshots) expect(snapshot.publications).toHaveLength(11)
  }
  expect(provider.mock.calls.filter(([url]) => url.endsWith('/tracks/close'))).toHaveLength(0)
  now += 150_000
  await room.alarm()
  expect((await (await call('1', { action: 'list' }, undefined, room)).json()).publications).toEqual([])
})

it('negotiates independent connections concurrently and discards a result after leave', async () => {
  const { call, provider, roster } = setup()
  for (const seat of seats) {
    roster[seat] ??= { uid: `member-${seat}`, name: seat, mic: true, camera: false, mediaTransport: 'sfu' }
  }
  let release!: () => void
  const negotiations = new Promise<void>(resolve => { release = resolve })
  const original = provider.getMockImplementation()!
  let waiting = 0
  provider.mockImplementation(async (url, init) => {
    if (url.endsWith('/tracks/new')) {
      waiting++
      await negotiations
    }
    return original(url, init)
  })
  const publish: SfuRequest = { action: 'publish', channel: 'inputs', connection: id, sdp, tracks: [{ mid: '0', role: 'mic' }] }
  const requests = seats.map(seat => call(seat, publish))
  try {
    await vi.waitFor(() => expect(waiting).toBe(seats.length))
    expect(await (await call('2', { action: 'list' })).json()).toEqual({ publications: [] })
    expect((await call('1', { action: 'leave' })).status).toBe(200)
  } finally {
    release()
  }
  const [departed, ...remaining] = await Promise.all(requests)
  expect(departed.status).toBe(409)
  expect(remaining.every(response => response.ok)).toBe(true)
  for (const seat of seats.slice(1)) {
    expect((await call(seat, { action: 'ready', channel: 'inputs', connection: id })).status).toBe(200)
  }
  expect((await (await call('2', { action: 'list' })).json()).publications).toHaveLength(10)
})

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

it('switches camera layers by receiving MID independently without replacing the receiver', async () => {
  const { call, provider, roster } = setup()
  roster[3] = { uid: 'casey', name: 'Casey', mic: true, camera: true, mediaTransport: 'sfu' }
  const offer = sdp + 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:1\r\na=simulcast:send a;b;c\r\n'
  const original = provider.getMockImplementation()!
  let failLayer = false
  provider.mockImplementation(async (url, init) => {
    const body = init.body && JSON.parse(String(init.body))
    if (url.endsWith('/tracks/new')) {
      const publishing = Boolean(body.sessionDescription)
      return Response.json({
        sessionDescription: publishing ? { type: 'answer', sdp: offer.replace('simulcast:send', 'simulcast:recv') } : { type: 'offer', sdp },
        tracks: body.tracks.map((track: { trackName: string; mid?: string }, index: number) =>
          ({ trackName: track.trackName, mid: track.mid ?? String(index) })),
      })
    }
    if (url.endsWith('/tracks/update')) {
      return Response.json({ tracks: body.tracks.map(({ mid }: { mid: string }) => ({
        mid, ...(failLayer && { errorCode: 'update_track_error' }),
      })) })
    }
    return original(url, init)
  })
  const published = await call('1', { action: 'publish', channel: 'inputs', connection: id, sdp: offer,
    tracks: [{ mid: '0', role: 'mic' }, { mid: '1', role: 'camera' }] })
  expect((await published.json()).cameraLayers).toEqual(['a', 'b', 'c'])
  expect((await call('1', { action: 'ready', channel: 'inputs', connection: id })).status).toBe(200)
  const { publications } = await (await call('2', { action: 'list' })).json()
  expect(publications).toEqual([
    expect.objectContaining({ role: 'mic' }), expect.objectContaining({ role: 'camera', rids: ['a', 'b', 'c'] }),
  ])
  const [mic, camera] = publications
  const ids = [mic.id, camera.id]
  for (const [seat, rid] of [['2', 'c'], ['3', 'a']] as const) {
    const response = await call(seat, { action: 'subscribe', ids, connection: id, layers: { [camera.id]: rid } })
    expect((await response.json()).tracks[1]).toMatchObject({ preferredRid: rid, mid: '1' })
    expect((await call(seat, { action: 'answer', connection: id, sdp })).status).toBe(200)
  }
  const newRequests = () => provider.mock.calls.filter(([url]) => url.endsWith('/tracks/new'))
  expect(newRequests().slice(1).map(([, init]) => JSON.parse(String(init.body)).tracks[1].simulcast.preferredRid))
    .toEqual(['c', 'a'])

  const upgrade = { action: 'subscribe', ids, connection: id, layers: { [camera.id]: 'b' } } as const
  failLayer = true
  const failed = await (await call('2', upgrade)).json()
  expect(failed.tracks[1].preferredRid).toBe('c')
  expect(failed.description).toBeUndefined()
  failLayer = false
  const switched = await (await call('2', upgrade)).json()
  expect(switched.description).toBeUndefined()
  expect(switched.tracks.map((track: { mid: string }) => track.mid)).toEqual(['0', '1'])
  expect(switched.tracks[1].preferredRid).toBe('b')
  expect(newRequests()).toHaveLength(3)
  expect(provider.mock.calls.filter(([url]) => url.endsWith('/tracks/update')).map(([url]) => url))
    .toEqual([expect.stringContaining('/session-2/'), expect.stringContaining('/session-2/')])

  const hidden = await (await call('2', { action: 'subscribe', connection: id, ids: [mic.id] })).json()
  expect(hidden.tracks).toEqual([expect.objectContaining({ id: mic.id, mid: '0' })])
  expect(hidden.description).toBeUndefined()
  expect(provider.mock.calls.filter(([url]) => url.endsWith('/tracks/close')).map(([, init]) => JSON.parse(String(init.body)).tracks))
    .toEqual([[{ mid: '1' }]])
  expect(parseSfuRequest({ ...upgrade, layers: { [mic.id]: 'unadvertised' } })).toBeUndefined()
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
  // A second subscription must wait until the browser answers the current offer.
  expect((await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'bryn', seat: '2', client: '2'.repeat(32), roster,
      request: { action: 'subscribe', connection: id, ids: [alexTrack, caseyTrack] },
    }),
  }))).status).toBe(409)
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
  await room.webSocketMessage(sockets[0] as never, JSON.stringify({ type: 'chat', payload: '{"id":"1","text":"hi","sentAt":1}' }))
  expect(JSON.parse(String(sockets[1].sent.at(-1)))).toEqual({
    type: 'chat', from: 'alex', payload: '{"id":"1","text":"hi","sentAt":1}',
  })
  const chunk = new Uint8Array([1, 2, 3, 4]).buffer
  await room.webSocketMessage(sockets[0] as never, chunk)
  const receivedBin = sockets[1].sent.at(-1) as ArrayBuffer
  expect(receivedBin).toBeInstanceOf(ArrayBuffer)
  const decoded = new Uint8Array(receivedBin)
  expect(new TextDecoder().decode(decoded.subarray(1, 1 + decoded[0]))).toBe('alex')
  expect(Array.from(decoded.subarray(1 + decoded[0]))).toEqual([1, 2, 3, 4])

  await room.fetch(new Request('https://room.test', {
    method: 'POST', headers: { Upgrade: 'websocket' },
    body: JSON.stringify({ uid: 'casey', seat: '3', client: '3'.repeat(32), roster, request: { action: 'list' } }),
  }))
  const lateMessages = sockets[2].sent.length
  await room.webSocketMessage(sockets[0] as never, JSON.stringify({ type: 'chat', payload: 'targeted', to: ['bryn'] }))
  expect(JSON.parse(String(sockets[1].sent.at(-1)))).toEqual({
    type: 'chat', from: 'alex', payload: 'targeted', receipt: true,
  })
  expect(sockets[2].sent).toHaveLength(lateMessages)
  await room.webSocketMessage(sockets[0] as never, encodeTargetedChunk(chunk, ['bryn']))
  expect(sockets[2].sent).toHaveLength(lateMessages)
  expect(sockets[1].sent.at(-1)).toEqual(receivedBin)
  await room.webSocketMessage(sockets[1] as never, JSON.stringify({ type: 'receipt', payload: 'file-id', to: ['alex'] }))
  expect(JSON.parse(String(sockets[0].sent.at(-1)))).toMatchObject({ type: 'receipt', from: 'bryn', payload: 'file-id' })
  expect(sockets[2].sent).toHaveLength(lateMessages)

  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({ uid: 'bryn', seat: '2', client: '2'.repeat(32), roster, request: { action: 'leave' } }),
  }))
  const afterLeave = sockets.map(socket => socket.sent.length)
  await room.webSocketMessage(sockets[1] as never, JSON.stringify({ type: 'receipt', payload: 'file-id', to: ['alex'] }))
  await room.webSocketMessage(sockets[0] as never, encodeTargetedChunk(chunk, ['bryn']))
  expect(sockets.map(socket => socket.sent.length)).toEqual(afterLeave)
})

it('pushes camera-demand tier updates to publishers when subscribers change simulcast layers', async () => {
  const state = new Map<string, unknown>()
  const sockets: Array<{
    sent: string[]
    attachment?: unknown
    serializeAttachment(v: unknown): void
    deserializeAttachment(): unknown
    send(v: string): void
    addEventListener(): void
  }> = []
  const provider = vi.fn(async (url: string, init: RequestInit) => {
    const body = init.body && JSON.parse(String(init.body))
    if (url.endsWith('/sessions/new')) return Response.json({ sessionId: 'session-1' })
    if (url.endsWith('/tracks/new')) {
      const simulcastSdp = `${sdp}m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:0\r\na=simulcast:recv a;b;c\r\n`
      return Response.json({
        sessionDescription: { type: body.sessionDescription ? 'answer' : 'offer', sdp: simulcastSdp },
        tracks: body.tracks.map(({ trackName }: { trackName: string }) => ({ trackName, mid: '0' })),
      })
    }
    if (url.endsWith('/tracks/update')) {
      return Response.json({ tracks: body.tracks.map(({ mid }: { mid: string }) => ({ mid })) })
    }
    return new Response(null, { status: 204 })
  })
  vi.stubGlobal('fetch', provider)
  const origResponse = globalThis.Response
  vi.stubGlobal('Response', class extends origResponse {
    constructor(body: BodyInit | null, init?: ResponseInit) {
      super(body, init?.status === 101 ? { ...init, status: 200 } : init)
    }
  })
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
  const roster: Roster = {
    1: { uid: 'alex', name: 'Alex', mic: true, camera: true, mediaTransport: 'sfu' },
    2: { uid: 'bryn', name: 'Bryn', mic: true, camera: false, mediaTransport: 'sfu' },
  }
  const makeWs = () => ({
    sent: [] as string[],
    attachment: undefined as unknown,
    serializeAttachment(v: unknown) { this.attachment = structuredClone(v) },
    deserializeAttachment() { return this.attachment },
    send(v: string) { this.sent.push(v) },
    addEventListener() {},
  })
  vi.stubGlobal('WebSocketPair', class {
    0 = {}
    1 = makeWs()
  })

  await room.fetch(new Request('https://room.test', {
    method: 'POST', headers: { Upgrade: 'websocket' },
    body: JSON.stringify({ uid: 'alex', seat: '1', client: '1'.repeat(32), roster, request: { action: 'list' } }),
  }))
  const camSdp = `${sdp}m=video 9 UDP/TLS/RTP/SAVPF 96\r\na=mid:0\r\na=simulcast:send a;b;c\r\n`
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'alex', seat: '1', client: '1'.repeat(32), roster,
      request: { action: 'publish', channel: 'inputs', connection: id, sdp: camSdp, tracks: [{ mid: '0', role: 'camera' }] },
    }),
  }))
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'alex', seat: '1', client: '1'.repeat(32), roster,
      request: { action: 'ready', channel: 'inputs', connection: id },
    }),
  }))
  const { publications } = await (await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({ uid: 'bryn', seat: '2', client: '2'.repeat(32), roster, request: { action: 'list' } }),
  }))).json() as { publications: Array<{ id: string }> }
  const camId = publications[0].id

  // Subscriber joins in gallery ('b') -> Alex receives camera-demand: 'b', pinned: false.
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'bryn', seat: '2', client: '2'.repeat(32), roster,
      request: { action: 'subscribe', connection: id, ids: [camId], layers: { [camId]: 'b' } },
    }),
  }))
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'bryn', seat: '2', client: '2'.repeat(32), roster,
      request: { action: 'answer', connection: id, sdp },
    }),
  }))
  expect(JSON.parse(sockets[0].sent.at(-1)!)).toEqual({ type: 'camera-demand', rid: 'b', pinned: false })

  // Subscriber views Alex in small call ('a', unpinned) -> Alex stays capped at 720p (pinned: false).
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'bryn', seat: '2', client: '2'.repeat(32), roster,
      request: { action: 'subscribe', connection: id, ids: [camId], layers: { [camId]: 'a' } },
    }),
  }))
  expect(JSON.parse(sockets[0].sent.at(-1)!)).toEqual({ type: 'camera-demand', rid: 'a', pinned: false })

  // Subscriber pins Alex ('a', pinned: [camId]) -> Alex unlocks 1080p (pinned: true).
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'bryn', seat: '2', client: '2'.repeat(32), roster,
      request: { action: 'subscribe', connection: id, ids: [camId], layers: { [camId]: 'a' }, pinned: [camId] },
    }),
  }))
  expect(JSON.parse(sockets[0].sent.at(-1)!)).toEqual({ type: 'camera-demand', rid: 'a', pinned: true })

  // Subscriber unpins Alex and drops to thumbnail ('c') -> Alex drops to pinned: false, rid: 'c'.
  await room.fetch(new Request('https://room.test', {
    method: 'POST',
    body: JSON.stringify({
      uid: 'bryn', seat: '2', client: '2'.repeat(32), roster,
      request: { action: 'subscribe', connection: id, ids: [camId], layers: { [camId]: 'c' } },
    }),
  }))
  expect(JSON.parse(sockets[0].sent.at(-1)!)).toEqual({ type: 'camera-demand', rid: 'c', pinned: false })
  expect(parseSfuRequest({ action: 'subscribe', connection: id, ids: [camId], pinned: ['not-subscribed'] })).toBeUndefined()
})

it('completes WebSocket upgrades from handle() without a request body and relays chat and receipts', async () => {
  const state = new Map<string, unknown>()
  const sockets: Array<{
    sent: Array<string | ArrayBuffer>
    attachment?: unknown
    serializeAttachment(v: unknown): void
    deserializeAttachment(): unknown
    send(v: string | ArrayBuffer): void
    addEventListener(): void
  }> = []
  const makeWs = () => ({
    sent: [] as Array<string | ArrayBuffer>,
    attachment: undefined as unknown,
    serializeAttachment(v: unknown) { this.attachment = structuredClone(v) },
    deserializeAttachment() { return this.attachment },
    send(v: string | ArrayBuffer) { this.sent.push(v) },
    addEventListener() {},
  })
  vi.stubGlobal('WebSocketPair', class {
    0 = {}
    1 = makeWs()
  })
  const origResponse = globalThis.Response
  vi.stubGlobal('Response', class extends origResponse {
    constructor(body: BodyInit | null, init?: ResponseInit) {
      super(body, init?.status === 101 ? { ...init, status: 200 } : init)
    }
  })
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
  const roster: Roster = {
    1: { uid: 'sam', name: 'sam 🙂', mic: true, camera: false, mediaTransport: 'sfu' },
    2: { uid: 'alex', name: 'Alex — 서울', mic: true, camera: false, mediaTransport: 'sfu' },
    3: { uid: 'bryn', name: 'Bryn', mic: true, camera: false, mediaTransport: 'sfu' },
  }
  const allow = { limit: async () => ({ success: true }) }
  const deps = {
    verifyUser: async (token: string) => token.split('.')[0],
    checkSeat: async () => true,
    readMediaRoom: async () => ({ roster, presenter: undefined }),
    issueCloudflareCredentials: async () => ({ iceServers: [], expiresAt: Date.now() + 60_000 }),
    issueStaticCredentials: () => ({ iceServers: [], expiresAt: Date.now() + 60_000 }),
    fetchLinkPreview: async () => undefined,
  }
  const workerEnv = {
    APP_ORIGIN: 'https://samadrito16.github.io',
    FIREBASE_PROJECT_ID: 'demo',
    FIREBASE_DATABASE_URL: 'https://demo.firebaseio.com',
    SFU_APP_ID: 'app',
    SFU_APP_SECRET: 'secret',
    SOURCE_LIMIT: allow,
    MEMBER_LIMIT: allow,
    SFU_ROOM: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: (req: Request) => room.fetch(req) }),
    },
  }
  for (const [uid, seat] of [['sam', '1'], ['alex', '2'], ['bryn', '3']] as const) {
    const token = `${uid}.${'a'.repeat(30)}`
    const response = await handle(new Request(
      `https://worker.example/sfu?room=${id}&seat=${seat}&client=${seat.repeat(32)}`,
      {
        method: 'GET',
        headers: {
          Origin: 'https://samadrito16.github.io',
          Upgrade: 'websocket',
          'Sec-WebSocket-Protocol': token,
        },
      },
    ), workerEnv, deps)
    expect(response.status).toBe(200)
    expect(response.headers.get('Sec-WebSocket-Protocol')).toBe(token)
  }
  expect(sockets).toHaveLength(3)
  expect(JSON.parse(String(sockets[0].sent[0]))).toEqual({
    type: 'publications',
    publications: [],
    delivery: true,
  })

  await room.webSocketMessage(sockets[0] as never, JSON.stringify({
    type: 'chat',
    payload: '{"id":"msg-1","text":"hello","sentAt":1700000000000}',
    to: ['alex', 'bryn'],
  }))
  expect(JSON.parse(String(sockets[1].sent.at(-1)))).toEqual({
    type: 'chat',
    from: 'sam',
    payload: '{"id":"msg-1","text":"hello","sentAt":1700000000000}',
    receipt: true,
  })
  expect(JSON.parse(String(sockets[2].sent.at(-1)))).toEqual({
    type: 'chat',
    from: 'sam',
    payload: '{"id":"msg-1","text":"hello","sentAt":1700000000000}',
    receipt: true,
  })

  await room.webSocketMessage(sockets[1] as never, JSON.stringify({ type: 'receipt', payload: 'msg-1', to: ['sam'] }))
  await room.webSocketMessage(sockets[2] as never, JSON.stringify({ type: 'receipt', payload: 'msg-1', to: ['sam'] }))
  expect(sockets[0].sent.slice(-2).map(frame => JSON.parse(String(frame)))).toEqual([
    { type: 'receipt', from: 'alex', payload: 'msg-1', receipt: true },
    { type: 'receipt', from: 'bryn', payload: 'msg-1', receipt: true },
  ])
})
