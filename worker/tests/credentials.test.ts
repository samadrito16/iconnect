import { afterEach, expect, it, vi } from 'vitest'
import { expandTurnUrls, issueCredentials, issueStaticCredentials, TurnixError } from '../src/credentials'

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

it('expands static ExpressTURN URLs into UDP and TCP relays', () => {
  expect(expandTurnUrls('free.expressturn.com:3478')).toEqual([
    'turn:free.expressturn.com:3478?transport=udp',
    'turn:free.expressturn.com:3478?transport=tcp',
  ])
  const result = issueStaticCredentials('free.expressturn.com:3478', 'user1', 'pass1')
  expect(result.iceServers).toEqual([{
    urls: [
      'turn:free.expressturn.com:3478?transport=udp',
      'turn:free.expressturn.com:3478?transport=tcp',
    ],
    username: 'user1',
    credential: 'pass1',
  }])
  expect(result.expiresAt).toBeGreaterThan(Date.now())
  expect(() => issueStaticCredentials('', 'user1', 'pass1')).toThrow(TurnixError)
})
