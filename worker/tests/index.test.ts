import { expect, it, vi } from 'vitest'
import { CloudflareTurnError, issueCloudflareCredentials } from '../src/credentials'
import { handle, type Env } from '../src/index'
import { extractLinkPreview, fetchLinkPreview, isPublicHttpUrl } from '../src/linkPreview'

const origin = 'https://call.example'
const allow = { limit: async () => ({ success: true }) }
const env: Env = {
  APP_ORIGIN: origin, FIREBASE_DATABASE_URL: 'https://demo.firebaseio.com', FIREBASE_PROJECT_ID: 'demo',
  TURN_KEY_ID: 'key', TURN_KEY_API_TOKEN: 'test', SOURCE_LIMIT: allow, MEMBER_LIMIT: allow,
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
    issueCloudflareCredentials: vi.fn(async () => ({
      iceServers: [{ urls: ['turn:test'], username: 'temp', credential: 'temp' }],
      expiresAt: Date.now() + 60_000,
    })),
    issueStaticCredentials: vi.fn(() => ({
      iceServers: [{ urls: ['turn:free.expressturn.com:3478?transport=udp'], username: 'u', credential: 'p' }],
      expiresAt: Date.now() + 60_000,
    })),
    fetchLinkPreview: vi.fn(async (url: string) => ({
      url, title: 'Example Page', description: 'A page description', siteName: 'example.com',
    })),
  }
}

it('rejects requests from other origins and with missing or invalid tokens', async () => {
  const deps = stubs()
  expect((await handle(request('https://other.example'), env, deps)).status).toBe(403)
  expect((await handle(request(origin, ''), env, deps)).status).toBe(401)
  deps.verifyUser.mockRejectedValueOnce(new Error('bad token'))
  expect((await handle(request(), env, deps)).status).toBe(401)
  expect(deps.issueCloudflareCredentials).not.toHaveBeenCalled()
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
  expect(deps.issueCloudflareCredentials).not.toHaveBeenCalled()
})

it('issues expiring credentials with no caching and handles provider failure', async () => {
  const deps = stubs()
  const result = await handle(request(), env, deps)
  expect(result.status).toBe(200)
  expect(result.headers.get('Cache-Control')).toBe('no-store')
  expect((await result.json()).expiresAt).toBeGreaterThan(Date.now())
  expect(deps.issueCloudflareCredentials).toHaveBeenCalledWith('key', 'test')
  deps.issueCloudflareCredentials.mockRejectedValueOnce(new CloudflareTurnError('http', 500))
  expect((await handle(request(), env, deps)).status).toBe(502)
  deps.issueCloudflareCredentials.mockRejectedValueOnce(new CloudflareTurnError('http', 429))
  expect((await handle(request(), env, deps)).status).toBe(503)

  const staticEnv: Env = {
    ...env,
    TURN_KEY_ID: undefined,
    TURN_KEY_API_TOKEN: undefined,
    TURN_URL: 'free.expressturn.com:3478',
    TURN_USERNAME: 'u',
    TURN_CREDENTIAL: 'p',
  }
  const staticResult = await handle(request(), staticEnv, deps)
  expect(staticResult.status).toBe(200)
  expect(deps.issueStaticCredentials).toHaveBeenCalledWith('free.expressturn.com:3478', 'u', 'p')

  const disabledEnv: Env = { ...env, TURN_KEY_ID: undefined, TURN_KEY_API_TOKEN: undefined }
  expect((await handle(request(), disabledEnv, deps)).status).toBe(503)
})

it('uses Cloudflare TURN in every room after verifying the current seat', async () => {
  const deps = { ...stubs(), issueCloudflareCredentials }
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
    const otherRoom = new Request('https://worker.example/turn-credentials', {
      method: 'POST', headers: { Origin: origin, Authorization: `Bearer ${'a'.repeat(40)}` },
      body: JSON.stringify({ room: 'b'.repeat(32), seat: '1' }),
    })
    expect((await handle(otherRoom, configured, deps)).status).toBe(200)
    expect(provider).toHaveBeenCalledTimes(2)
    expect((await handle(request(), { ...configured, TURN_KEY_API_TOKEN: undefined }, deps)).status).toBe(503)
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

it('routes team-code issuance and resolution through the authenticated directory', async () => {
  const deps = stubs()
  const bodies: unknown[] = []
  const fetch = vi.fn(async (request: Request) => {
    const body = await request.json() as { action: string; room?: string }
    bodies.push(body)
    if (body.action === 'issue') return Response.json({ code: '0042' })
    if (body.action === 'resolve') return Response.json({ room: 'a'.repeat(32) })
    return Response.json({ ok: true })
  })
  const configured = {
    ...env,
    TEAM_CODE_ROOM: { idFromName: (name: string) => name, get: () => ({ fetch }) },
  }
  const issue = new Request('https://worker.example/team-code', {
    method: 'POST',
    headers: { Origin: origin, Authorization: `Bearer ${'a'.repeat(40)}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'issue', room: 'a'.repeat(32), seat: '1' }),
  })
  expect((await handle(issue, configured, deps)).status).toBe(200)
  const resolve = new Request('https://worker.example/team-code', {
    method: 'POST',
    headers: {
      Origin: origin,
      Authorization: `Bearer ${'a'.repeat(40)}`,
      'Content-Type': 'application/json',
      'CF-Connecting-IP': '203.0.113.10',
    },
    body: JSON.stringify({ action: 'resolve', code: '0042' }),
  })
  expect(await (await handle(resolve, configured, deps)).json()).toEqual({ room: 'a'.repeat(32) })
  expect(bodies[1]).toMatchObject({
    action: 'resolve', code: '0042', source: '203.0.113.10',
  })
})

it('enforces auth, membership, and rate limits on /sfu WebSocket upgrades', async () => {
  const deps = stubs()
  deps.readMediaRoom.mockResolvedValue({
    roster: { '1': { uid: 'member', name: 'Sam 🙂', camera: true, mic: true, mediaTransport: 'sfu' as const } },
    presenter: undefined,
  })
  const forwarded: Request[] = []
  const fetch = vi.fn(async (req: Request) => {
    forwarded.push(req)
    return new Response(null, { status: 200 })
  })
  const configured = {
    ...env,
    SFU_APP_ID: 'app',
    SFU_APP_SECRET: 'secret',
    SFU_ROOM: { idFromName: (name: string) => name, get: () => ({ fetch }) },
  }
  const wsReq = (token = 'a'.repeat(40)) => new Request(
    `https://worker.example/sfu?room=${'a'.repeat(32)}&seat=1&client=${'c'.repeat(32)}`,
    {
      method: 'GET',
      headers: {
        Origin: origin,
        Upgrade: 'websocket',
        ...(token ? { 'Sec-WebSocket-Protocol': token } : {}),
        'CF-Connecting-IP': '203.0.113.20',
      },
    },
  )
  expect((await handle(wsReq(''), configured, deps)).status).toBe(401)
  expect((await handle(wsReq(), { ...configured, SFU_SOURCE_LIMIT: { limit: async () => ({ success: false }) } }, deps)).status).toBe(429)
  expect((await handle(wsReq(), { ...configured, SFU_MEMBER_LIMIT: { limit: async () => ({ success: false }) } }, deps)).status).toBe(429)
  deps.verifyUser.mockResolvedValueOnce('outsider')
  expect((await handle(wsReq(), configured, deps)).status).toBe(403)
  expect((await handle(wsReq(), configured, deps)).status).toBe(200)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(forwarded[0].method).toBe('GET')
  expect(forwarded[0].body).toBeNull()
  expect(forwarded[0].headers.get('Upgrade')).toBe('websocket')
  expect(forwarded[0].headers.get('Sec-WebSocket-Protocol')).toBe('a'.repeat(40))
  expect(forwarded[0].headers.get('X-Sfu-Context')).toBeTruthy()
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
    },
  })
  expect((await handle(previewReq('http://127.0.0.1:8080/secret'), env, deps)).status).toBe(400)
  expect((await handle(previewReq('http://localhost/admin'), env, deps)).status).toBe(400)
  expect((await handle(previewReq('javascript:alert(1)'), env, deps)).status).toBe(400)
  expect(isPublicHttpUrl('http://192.168.1.1')).toBeUndefined()
  expect(isPublicHttpUrl('http://[::1]/secret')).toBeUndefined()
  expect(isPublicHttpUrl('http://[::ffff:127.0.0.1]/secret')).toBeUndefined()
  expect(isPublicHttpUrl('http://[fe80::1]/secret')).toBeUndefined()
  expect(isPublicHttpUrl('http://100.64.0.1')).toBeUndefined()
  expect(isPublicHttpUrl('http://224.0.0.1')).toBeUndefined()
  expect(isPublicHttpUrl('https://example.com/path')?.href).toBe('https://example.com/path')
})

it('extracts text metadata safely without external preview images', () => {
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
  })
})

it('follows only validated link-preview redirects', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch')
  fetchMock
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } }))
  await expect(fetchLinkPreview('https://example.com/start')).resolves.toBeUndefined()
  expect(fetchMock).toHaveBeenCalledTimes(1)

  fetchMock.mockReset()
  fetchMock
    .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: '/article' } }))
    .mockResolvedValueOnce(new Response('<html><head><title>Safe</title></head></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }))
  await expect(fetchLinkPreview('https://example.com/start')).resolves.toMatchObject({ title: 'Safe' })
  expect(fetchMock).toHaveBeenCalledTimes(2)
  fetchMock.mockRestore()
})
