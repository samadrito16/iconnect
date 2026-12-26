import { afterEach, expect, it, vi } from 'vitest'
import { CloudflareTurnError, expandTurnUrls, issueCloudflareCredentials, issueStaticCredentials } from '../src/credentials'

afterEach(() => vi.unstubAllGlobals())

it('requests Cloudflare TURN credentials privately, prioritizes UDP/TLS, and strips plain TCP', async () => {
  const fetch = vi.fn(async () => Response.json({
    iceServers: [
      { urls: ['stun:stun.cloudflare.com:3478'] },
      {
        urls: [
          'turns:turn.cloudflare.com:443?transport=tcp',
          'turn:turn.cloudflare.com:3478?transport=tcp',
          'turn:turn.cloudflare.com:3478?transport=udp',
          'turn:turn.cloudflare.com:80?transport=tcp',
        ],
        username: 'temp',
        credential: 'password',
      },
    ],
  }))
  vi.stubGlobal('fetch', fetch)
  const result = await issueCloudflareCredentials('key-123', 'private-token')
  const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(url).toBe('https://rtc.live.cloudflare.com/v1/turn/keys/key-123/credentials/generate-ice-servers')
  expect(options.headers).toMatchObject({ Authorization: 'Bearer private-token' })
  expect(JSON.parse(options.body as string)).toEqual({ ttl: 14_400, customIdentifier: 'iconnect' })
  expect(result.expiresAt).toBeGreaterThan(Date.now())
  expect(JSON.stringify(result)).not.toContain('private-token')
  expect(result.iceServers).toEqual([
    { urls: ['stun:stun.cloudflare.com:3478'] },
    {
      urls: [
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turns:turn.cloudflare.com:443?transport=tcp',
      ],
      username: 'temp',
      credential: 'password',
    },
  ])
})

it('rejects missing relays, TCP-only relays, invalid payloads, and provider rate limits', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }] }))
    .mockResolvedValueOnce(Response.json({ iceServers: [
      { urls: 'turn:turn.cloudflare.com:3478?transport=tcp', username: 'temp', credential: 'password' },
    ] }))
    .mockResolvedValueOnce(Response.json({ iceServers: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 429 }))
  vi.stubGlobal('fetch', fetch)
  await expect(issueCloudflareCredentials('key', 'test')).rejects.toMatchObject({ stage: 'response' })
  await expect(issueCloudflareCredentials('key', 'test')).rejects.toMatchObject({ stage: 'response' })
  await expect(issueCloudflareCredentials('key', 'test')).rejects.toMatchObject({ stage: 'response' })
  await expect(issueCloudflareCredentials('key', 'test')).rejects.toMatchObject({ stage: 'http', status: 429 })
})

it('defaults a static relay to UDP and filters and orders explicitly configured relays', () => {
  expect(expandTurnUrls('free.expressturn.com:3478')).toEqual([
    'turn:free.expressturn.com:3478?transport=udp',
  ])
  const result = issueStaticCredentials(
    'turns:example.org:443?transport=tcp,free.expressturn.com:3478,turn:example.org:80?transport=tcp',
    'user1',
    'pass1',
  )
  expect(result.iceServers).toEqual([{
    urls: [
      'turn:free.expressturn.com:3478?transport=udp',
      'turns:example.org:443?transport=tcp',
    ],
    username: 'user1',
    credential: 'pass1',
  }])
  expect(result.expiresAt).toBeGreaterThan(Date.now())
  expect(() => issueStaticCredentials('', 'user1', 'pass1')).toThrow(CloudflareTurnError)
})
