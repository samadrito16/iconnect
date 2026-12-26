import { afterEach, expect, it, vi } from 'vitest'
import { issueCloudflareCredentials } from '../src/credentials'
import { SfuRoom, parseSfuRequest } from '../src/sfu'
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
