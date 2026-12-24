import { expect, it, vi } from 'vitest'
import { handle, type Env } from '../src/index'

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
    issueCredentials: vi.fn(async () => ({
      iceServers: [{ urls: ['turn:test'], username: 'temp', credential: 'temp' }],
      expiresAt: Date.now() + 60_000,
    })),
    issueStaticCredentials: vi.fn(() => ({
      iceServers: [{ urls: ['turn:free.expressturn.com:3478?transport=udp'], username: 'u', credential: 'p' }],
      expiresAt: Date.now() + 60_000,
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
