import { seats, validRoom, type Seat } from '../../src/room'
import { CloudflareTurnError, issueCloudflareCredentials, issueCredentials, issueStaticCredentials, TurnixError } from './credentials'
import { fetchLinkPreview, isPublicHttpUrl } from './linkPreview'
import { checkSeat, readMediaRoom, verifyUser } from './membership'
import { parseSfuRequest, type RoomNamespace } from './sfu'

export { SfuRoom } from './sfu'

interface Limit { limit(value: { key: string }): Promise<{ success: boolean }> }
export interface Env {
  APP_ORIGIN: string
  ADDITIONAL_APP_ORIGIN?: string
  FIREBASE_PROJECT_ID: string
  FIREBASE_DATABASE_URL: string
  TURN_URL?: string
  TURN_USERNAME?: string
  TURN_CREDENTIAL?: string
  TURNIX_API_TOKEN?: string
  TURN_KEY_ID?: string
  TURN_KEY_API_TOKEN?: string
  SFU_APP_ID?: string
  SFU_APP_SECRET?: string
  SFU_ROOM?: RoomNamespace
  SFU_SOURCE_LIMIT?: Limit
  SFU_MEMBER_LIMIT?: Limit
  SOURCE_LIMIT: Limit
  MEMBER_LIMIT: Limit
}

const dependencies = { verifyUser, checkSeat, readMediaRoom, issueCredentials, issueStaticCredentials, fetchLinkPreview }

export async function handle(request: Request, env: Env, deps = dependencies) {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
    Vary: 'Origin',
  })
  const reply = (status: number, data: object) => new Response(JSON.stringify(data), { status, headers })
  const origin = request.headers.get('Origin')
  if (!env.APP_ORIGIN || !origin || ![env.APP_ORIGIN, env.ADDITIONAL_APP_ORIGIN, 'iconnect-app://local'].includes(origin)) {
    return reply(403, { error: 'Origin denied' })
  }
  headers.set('Access-Control-Allow-Origin', origin)
  const { pathname } = new URL(request.url)
  const sfu = pathname === '/sfu'
  if (!sfu && pathname !== '/turn-credentials' && pathname !== '/link-preview') return reply(404, { error: 'Unknown endpoint' })
  if (request.method === 'OPTIONS') {
    headers.set('Access-Control-Allow-Methods', 'POST')
    headers.set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    return new Response(null, { status: 204, headers })
  }
  if (request.method !== 'POST') return reply(405, { error: 'Use POST' })
  const hasStaticTurn = Boolean(env.TURN_URL && env.TURN_USERNAME && env.TURN_CREDENTIAL)

  const source = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const token = request.headers.get('Authorization')?.match(/^Bearer ([\w.-]{20,4096})$/)?.[1]
  if (!token) return reply(401, { error: 'Authentication required' })
  const sourceResult = await (sfu ? env.SFU_SOURCE_LIMIT ?? env.SOURCE_LIMIT : env.SOURCE_LIMIT).limit({ key: source })
  if (!sourceResult.success) return reply(429, { error: 'Too many requests' })
  const reader = request.body?.getReader()
  if (!reader) return reply(400, { error: 'Room and seat required' })
  const maxBody = sfu ? 64_000 : pathname === '/link-preview' ? 4096 : 512
  let input: { room?: unknown; seat?: unknown; url?: unknown; client?: unknown }
  try {
    const buffer = new Uint8Array(maxBody)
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
  const media = sfu ? parseSfuRequest(input) : undefined
  if (sfu && (!media || !validRoom(input.client))) return reply(400, { error: 'Invalid media operation' })
  let uid: string
  try { uid = await deps.verifyUser(token, env.FIREBASE_PROJECT_ID) }
  catch { return reply(401, { error: 'Invalid Firebase identity' }) }
  try {
    const memberResult = await (sfu ? env.SFU_MEMBER_LIMIT ?? env.MEMBER_LIMIT : env.MEMBER_LIMIT).limit({ key: uid })
    if (!memberResult.success) return reply(429, { error: 'Too many requests' })
  } catch {
    return reply(502, { error: 'Rate limiter unavailable' })
  }
  if (media) {
    try {
      if (!env.SFU_APP_ID || !env.SFU_APP_SECRET || !env.SFU_ROOM) return reply(503, { error: 'SFU is unavailable' })
      const { roster, presenter } = await deps.readMediaRoom(env.FIREBASE_DATABASE_URL, token, input.room)
      const member = roster[input.seat as Seat]
      if (member?.uid !== uid || member.mediaTransport !== 'sfu') return reply(403, { error: 'Media room membership required' })
      const object = env.SFU_ROOM.get(env.SFU_ROOM.idFromName(input.room))
      const result = await object.fetch(new Request('https://iconnect.internal/room', {
        method: 'POST',
        body: JSON.stringify({ uid, seat: input.seat, roster, presenter, client: input.client, request: media }),
      }))
      return new Response(result.body, { status: result.status, headers })
    } catch {
      return reply(502, { error: 'Media room is temporarily unavailable' })
    }
  }
  try {
    if (!await deps.checkSeat(env.FIREBASE_DATABASE_URL, token, input.room, input.seat as Seat, uid)) {
      return reply(403, { error: 'Room membership required' })
    }
  } catch (error) {
    const detail = error instanceof Error && /^database-(url|fetch|http-\d{3})$/.test(error.message) ? error.message : 'unknown'
    return reply(502, { error: 'Room verification unavailable', detail })
  }
  if (pathname === '/link-preview') {
    if (typeof input.url !== 'string' || !isPublicHttpUrl(input.url)) return reply(400, { error: 'Valid public HTTP(S) URL required' })
    try {
      const preview = await deps.fetchLinkPreview(input.url)
      return reply(200, { preview: preview ?? null })
    } catch {
      return reply(200, { preview: null })
    }
  }
  try {
    if (env.TURN_KEY_ID || env.TURN_KEY_API_TOKEN) {
      if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return reply(503, { error: 'Cloudflare TURN is not configured' })
      return reply(200, await issueCloudflareCredentials(env.TURN_KEY_ID, env.TURN_KEY_API_TOKEN))
    }
    if (!hasStaticTurn && !env.TURNIX_API_TOKEN) return reply(503, { error: 'TURN disabled' })
    const credentials = hasStaticTurn
      ? deps.issueStaticCredentials(env.TURN_URL!, env.TURN_USERNAME!, env.TURN_CREDENTIAL!)
      : await deps.issueCredentials(env.TURNIX_API_TOKEN!, { source, room: input.room, uid })
    return reply(200, credentials)
  } catch (error) {
    if (error instanceof CloudflareTurnError) {
      if (error.status === 429) return reply(503, { error: 'TURN usage limit reached' })
      const detail = error.status ? `cloudflare-${error.stage}-${error.status}` : `cloudflare-${error.stage}`
      return reply(502, { error: 'TURN temporarily unavailable', detail })
    }
    if (error instanceof TurnixError && error.status === 429) return reply(503, { error: 'TURN usage limit reached' })
    return reply(502, { error: 'TURN temporarily unavailable' })
  }
}

export default { fetch: (request: Request, env: Env) => handle(request, env) }
