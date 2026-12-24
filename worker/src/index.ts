import { seats, validRoom, type Seat } from '../../src/room'
import { issueCredentials, TurnixError } from './credentials'
import { checkSeat, verifyUser } from './membership'
import { requestLocation } from './regions'

interface Limit { limit(value: { key: string }): Promise<{ success: boolean }> }
export interface Env {
  APP_ORIGIN: string
  FIREBASE_PROJECT_ID: string
  FIREBASE_DATABASE_URL: string
  TURNIX_API_TOKEN?: string
  SOURCE_LIMIT: Limit
  MEMBER_LIMIT: Limit
}

const dependencies = { verifyUser, checkSeat, issueCredentials }

export async function handle(request: Request, env: Env, deps = dependencies) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
    Vary: 'Origin',
  })
  const reply = (status: number, data: object) => new Response(JSON.stringify(data), { status, headers })
  const origin = request.headers.get('Origin')
  if (!env.APP_ORIGIN || (origin !== env.APP_ORIGIN && origin !== 'iconnect-app://local')) return reply(403, { error: 'Origin denied' })
  headers.set('Access-Control-Allow-Origin', origin)
  if (new URL(request.url).pathname !== '/turn-credentials') return reply(404, { error: 'Unknown endpoint' })
  if (request.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Methods', 'POST')
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    return new Response(null, { status: 204, headers })
  }
  if (request.method !== 'POST') return reply(405, { error: 'Use POST' })
  if (!env.TURNIX_API_TOKEN) return reply(503, { error: 'TURN disabled' })

  const source = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const token = request.headers.get('Authorization')?.match(/^Bearer ([\w.-]{20,4096})$/)?.[1]
  if (!token) return reply(401, { error: 'Authentication required' })
  const sourceResult = await env.SOURCE_LIMIT.limit({ key: source })
  if (!sourceResult.success) return reply(429, { error: 'Too many requests' })
  const reader = request.body?.getReader()
  if (!reader) return reply(400, { error: 'Room and seat required' })
  let input: { room?: unknown; seat?: unknown }
  try {
    const buffer = new Uint8Array(512)
    let length = 0
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      if (length + chunk.value.length > buffer.length) {
        void reader.cancel().catch(() => {})
        return reply(413, { error: 'Request too large' })
      }
      buffer.set(chunk.value, length)
      length += chunk.value.length
    }
    input = JSON.parse(new TextDecoder().decode(buffer.subarray(0, length)))
    if (!input || typeof input !== 'object') throw new Error('Invalid JSON')
  } catch {
    return reply(400, { error: 'Invalid JSON' })
  }

  if (!validRoom(input.room) || !seats.includes(input.seat as Seat)) return reply(400, { error: 'Invalid room or seat' })
  let uid: string
  try { uid = await deps.verifyUser(token, env.FIREBASE_PROJECT_ID) }
  catch { return reply(401, { error: 'Invalid Firebase identity' }) }
  try {
    const memberResult = await env.MEMBER_LIMIT.limit({ key: uid })
    if (!memberResult.success) return reply(429, { error: 'Too many requests' })
  } catch {
    return reply(502, { error: 'Rate limiter unavailable' })
  }
  try {
    if (!await deps.checkSeat(env.FIREBASE_DATABASE_URL, token, input.room, input.seat as Seat, uid)) {
      return reply(403, { error: 'Room membership required' })
    }
  } catch (error) {
    const detail = error instanceof Error && /^database-(url|fetch|http-\d{3})$/.test(error.message) ? error.message : 'unknown'
    return reply(502, { error: 'Room verification unavailable', detail })
  }
  try {
    const location = requestLocation(request)
    return reply(200, await deps.issueCredentials(env.TURNIX_API_TOKEN, {
      source, room: input.room, uid, ...(location ? { location } : {}),
    }))
  } catch (error) {
    if (error instanceof TurnixError && error.status === 429) return reply(503, { error: 'TURN usage limit reached' })
    return reply(502, { error: 'TURN temporarily unavailable' })
  }
}

export default { fetch: (request: Request, env: Env) => handle(request, env) }
