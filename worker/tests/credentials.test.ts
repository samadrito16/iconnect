import { afterEach, expect, it, vi } from 'vitest'
import { issueCredentials, TurnixError } from '../src/credentials'

const context = { source: '203.0.113.42', room: 'a'.repeat(32), uid: 'member_1' }
afterEach(() => vi.unstubAllGlobals())

it('requests Turnix credentials privately and converts the expiry', async () => {
  const expiry = new Date(Date.now() + 3600_000).toISOString()
  const fetch = vi.fn(async () => Response.json({
    expiresAt: expiry,
    iceServers: [
      { urls: ['stun:stun.turnix.io:3478'] },
      { urls: ['turn:region.turnix.io:3478', 'turns:region.turnix.io:443'], username: 'temp', credential: 'password' },
    ],
  }))
  vi.stubGlobal('fetch', fetch)
  const result = await issueCredentials('private-token', context)
  const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(url).toBe('https://turnix.io/api/v1/credentials/ice')
  expect(options.headers).toMatchObject({ Authorization: 'Bearer private-token', 'X-TURN-CLIENT-IP': context.source })
  expect(JSON.parse(options.body as string)).toEqual({ ttl: 3600, room: context.room, initiator_client: context.uid })
  expect(result.expiresAt).toBe(Date.parse(expiry))
  expect(JSON.stringify(result)).not.toContain('private-token')
  expect(result.iceServers).toHaveLength(2)
})

it('rejects missing relays, expired responses and provider limits', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ expiresAt: new Date(Date.now() + 3600_000).toISOString(), iceServers: [{ urls: 'stun:example.org' }] }))
    .mockResolvedValueOnce(Response.json({ expiresAt: 'invalid', iceServers: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
  vi.stubGlobal('fetch', fetch)
  await expect(issueCredentials('test', context)).rejects.toBeInstanceOf(TurnixError)
  await expect(issueCredentials('test', context)).rejects.toBeInstanceOf(TurnixError)
  await expect(issueCredentials('test', context)).rejects.toMatchObject({ status: 429 })
})

it('requests the nearest eligible region and retries the default if rejected', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json([
      { slug: 'singapore', lat: 1.3, lon: 103.8, is_online: true, is_operational: true },
    ]))
    .mockResolvedValueOnce(new Response(null, { status: 422 }))
    .mockResolvedValueOnce(Response.json({
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      iceServers: [{ urls: 'turn:region.turnix.io:3478', username: 'temp', credential: 'password' }],
    }))
  vi.stubGlobal('fetch', fetch)
  const result = await issueCredentials('private-token', { ...context, location: { latitude: 19, longitude: 73 } })
  expect(result.iceServers).toHaveLength(1)
  expect(result.routing).toEqual({ status: 'provider-fallback', region: 'singapore' })
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ preferred_region: 'singapore' })
  expect(JSON.parse(fetch.mock.calls[2][1].body)).not.toHaveProperty('preferred_region')
  expect(fetch.mock.calls[1][1].headers).not.toHaveProperty('latitude')
})
