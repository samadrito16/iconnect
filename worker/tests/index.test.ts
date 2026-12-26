import { expect, it, vi } from 'vitest'
import { handle, type Env } from '../src/index'
import { extractLinkPreview, isPublicHttpUrl } from '../src/linkPreview'

const origin = 'https://call.example'
const allow = { limit: async () => ({ success: true }) }
const env: Env = {
  APP_ORIGIN: origin, FIREBASE_DATABASE_URL: 'https://demo.firebaseio.com', FIREBASE_PROJECT_ID: 'demo',
  TURNIX_API_TOKEN: 'test', SOURCE_LIMIT: allow, MEMBER_LIMIT: allow,
}
function request(from = origin, token = 'a'.repeat(40)) {
  return new Request('https://worker.example/turn-credentials', {
    method: 'POST', headers: { Origin: from, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ room: 'a'.repeat(32), seat: '1' }),
  })
}

function stubs() {
  return {
    verifyUser: vi.fn(async () => 'member'),
    checkSeat: vi.fn(async () => true),
    readMediaRoom: vi.fn(async () => ({
      roster: { '1': { uid: 'member', name: 'Member', camera: true, mic: true, mediaTransport: 'sfu' as const } },
      presenter: undefined as string | undefined,
    })),
    issueCredentials: vi.fn(async () => ({
      iceServers: [{ urls: ['turn:test'], username: 'temp', credential: 'temp' }],
      expiresAt: Date.now() + 60_000,
    })),
    issueStaticCredentials: vi.fn(() => ({
      iceServers: [{ urls: ['turn:free.expressturn.com:3478?transport=udp'], username: 'u', credential: 'p' }],
      expiresAt: Date.now() + 60_000,
    })),
    fetchLinkPreview: vi.fn(async (url: string) => ({
      url, title: 'Example Page', description: 'A page description', siteName: 'example.com', image: 'https://example.com/og.png',
    })),
  }
}

it('rejects requests from other origins and with missing or invalid tokens', async () => {
  const deps = stubs()
  expect((await handle(request('https://other.example'), env, deps)).status).toBe(403)
  expect((await handle(request(origin, ''), env, deps)).status).toBe(401)
  deps.verifyUser.mockRejectedValueOnce(new Error('bad token'))
  expect((await handle(request(), env, deps)).status).toBe(401)
  expect(deps.issueCredentials).not.toHaveBeenCalled()
})

it('allows the configured additional client alongside the regular iConnect origin', async () => {
  const additionalOrigin = 'https://hosting.example'
  const configured = { ...env, ADDITIONAL_APP_ORIGIN: additionalOrigin }
  const deps = stubs()
  expect((await handle(request(additionalOrigin), env, deps)).status).toBe(403)
  const response = await handle(request(additionalOrigin), configured, deps)
  expect(response.status).toBe(200)
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe(additionalOrigin)
  expect((await handle(request(), configured, deps)).status).toBe(200)
})

it('checks current membership and limits issuance', async () => {
  const deps = stubs()
  deps.checkSeat.mockResolvedValueOnce(false)
  expect((await handle(request(), env, deps)).status).toBe(403)
  const limited = { ...env, MEMBER_LIMIT: { limit: async () => ({ success: false }) } }
  expect((await handle(request(), limited, deps)).status).toBe(429)
  expect(deps.issueCredentials).not.toHaveBeenCalled()
})

it('issues expiring credentials with no caching and handles provider failure', async () => {
  const deps = stubs()
  const result = await handle(request(), env, deps)
  expect(result.status).toBe(200)
  expect(result.headers.get('Cache-Control')).toBe('no-store')
  expect((await result.json()).expiresAt).toBeGreaterThan(Date.now())
  expect(deps.issueCredentials).toHaveBeenCalledWith('test', { source: 'unknown', room: 'a'.repeat(32), uid: 'member' })
  deps.issueCredentials.mockRejectedValueOnce(new Error('provider error'))
  expect((await handle(request(), env, deps)).status).toBe(502)

  const staticEnv: Env = {
    ...env,
    TURN_URL: 'free.expressturn.com:3478',
    TURN_USERNAME: 'u',
    TURN_CREDENTIAL: 'p',
  }
  const staticResult = await handle(request(), staticEnv, deps)
  expect(staticResult.status).toBe(200)
  expect(deps.issueStaticCredentials).toHaveBeenCalledWith('free.expressturn.com:3478', 'u', 'p')
})

it('uses Cloudflare TURN in every room after verifying the current seat', async () => {
  const deps = stubs()
  const provider = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({
    iceServers: [
      { urls: ['stun:stun.cloudflare.com:3478'] },
      { urls: [
        'turns:turn.cloudflare.com:5349?transport=tcp',
        'turn:turn.cloudflare.com:3478?transport=tcp',
        'turn:turn.cloudflare.com:443?transport=udp',
        'turns:turn.cloudflare.com:443?transport=tcp',
        'turn:turn.cloudflare.com:80?transport=tcp',
        'turn:turn.cloudflare.com:3478?transport=udp',
      ], username: 'temp', credential: 'temp' },
    ],
  }))
  const configured = { ...env, TURN_KEY_ID: 'key', TURN_KEY_API_TOKEN: 'secret' }
  try {
    deps.checkSeat.mockResolvedValueOnce(false)
    expect((await handle(request(), configured, deps)).status).toBe(403)
    expect(provider).not.toHaveBeenCalled()
    const response = await handle(request(), configured, deps)
    expect(response.status).toBe(200)
    expect((await response.json()).iceServers).toEqual([
      { urls: ['stun:stun.cloudflare.com:3478'] },
      { urls: [
        'turn:turn.cloudflare.com:443?transport=udp',
        'turn:turn.cloudflare.com:3478?transport=udp',
        'turns:turn.cloudflare.com:5349?transport=tcp',
        'turns:turn.cloudflare.com:443?transport=tcp',
      ], username: 'temp', credential: 'temp' },
    ])
    expect(deps.issueCredentials).not.toHaveBeenCalled()
    const otherRoom = new Request('https://worker.example/turn-credentials', {
      method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${'a'.repeat(40)}` },
      body: JSON.stringify({ room: 'b'.repeat(32), seat: '1' }),
    })
    expect((await handle(otherRoom, configured, deps)).status).toBe(200)
    expect(provider).toHaveBeenCalledTimes(2)
    expect((await handle(request(), { ...configured, TURN_KEY_API_TOKEN: undefined }, deps)).status).toBe(503)
    expect((await handle(request(), env, deps)).status).toBe(200)
    expect(deps.issueCredentials).toHaveBeenCalledOnce()
  } finally {
    provider.mockRestore()
  }
})

it('routes SFU operations for any room only to its authenticated SFU members', async () => {
  const deps = stubs()
  const fetch = vi.fn(async () => Response.json({ publications: [] }))
  const idFromName = vi.fn((name: string) => name)
  const configured = { ...env, SFU_APP_ID: 'app', SFU_APP_SECRET: 'secret', SFU_ROOM: { idFromName, get: () => ({ fetch }) } }
  const sfuRequest = (room: string) => new Request('https://worker.example/sfu', {
    method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${'a'.repeat(40)}` },
    body: JSON.stringify({ room, seat: '1', client: 'c'.repeat(32), action: 'list' }),
  })
  for (const room of ['a'.repeat(32), 'b'.repeat(32)]) {
    expect((await handle(sfuRequest(room), configured, deps)).status).toBe(200)
    expect(idFromName).toHaveBeenCalledWith(room)
  }
  deps.verifyUser.mockResolvedValueOnce('outsider')
  expect((await handle(sfuRequest('d'.repeat(32)), configured, deps)).status).toBe(403)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect((await handle(sfuRequest('a'.repeat(32)), env, deps)).status).toBe(503)
})

it('serves /link-preview for authenticated room members and blocks private/non-HTTP URLs', async () => {
  const deps = stubs()
  const previewReq = (url: string) => new Request('https://worker.example/link-preview', {
    method: 'POST',
    headers: { Origin: origin, Authorization: `Bearer ${'a'.repeat(40)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ room: 'a'.repeat(32), seat: '1', url }),
  })
  const ok = await handle(previewReq('https://example.com/article'), env, deps)
  expect(ok.status).toBe(200)
  expect(await ok.json()).toEqual({
    preview: {
      url: 'https://example.com/article',
      title: 'Example Page',
      description: 'A page description',
      siteName: 'example.com',
      image: 'https://example.com/og.png',
    },
  })
  expect((await handle(previewReq('http://127.0.0.1:8080/secret'), env, deps)).status).toBe(400)
  expect((await handle(previewReq('http://localhost/admin'), env, deps)).status).toBe(400)
  expect((await handle(previewReq('javascript:alert(1)'), env, deps)).status).toBe(400)
  expect(isPublicHttpUrl('http://192.168.1.1')).toBeUndefined()
  expect(isPublicHttpUrl('https://example.com/path')?.href).toBe('https://example.com/path')
})

it('extracts Open Graph and fallback HTML metadata safely', () => {
  const html = `
    <html><head>
      <title>Fallback &amp; Title</title>
      <meta property="og:title" content="OG &quot;Title&quot;">
      <meta name="description" content="Fallback desc">
      <meta property="og:image" content="/assets/thumb.jpg">
      <meta property="og:site_name" content="Example">
    </head></html>
  `
  expect(extractLinkPreview(html, 'https://example.com/post/1')).toEqual({
    url: 'https://example.com/post/1',
    title: 'OG "Title"',
    description: 'Fallback desc',
    siteName: 'Example',
    image: 'https://example.com/assets/thumb.jpg',
  })
})
