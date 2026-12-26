import { decodeProtectedHeader, importX509, jwtVerify } from 'jose'
import type { Presenter, Roster, Seat } from '../../src/room'

const certEndpoint = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com'
let certificates: { values: Record<string, string>; expiry: number } | undefined
let pending: Promise<void> | undefined

async function getCertificate(kid: string) {
  if (!certificates || certificates.expiry <= Date.now()) {
    pending ??= (async () => {
      const response = await fetch(certEndpoint, { signal: AbortSignal.timeout(5000) })
      if (!response.ok) throw new Error('Signing certificates unavailable')
      const values = await response.json() as Record<string, string>
      const age = Number(response.headers.get('cache-control')?.match(/max-age=(\d+)/)?.[1] ?? 60)
      certificates = { values, expiry: Date.now() + age * 1000 }
    })().finally(() => { pending = undefined })
    await pending
  }
  const values = certificates?.values
  if (!values || !Object.hasOwn(values, kid)) throw new Error('Unknown signing key')
  return importX509(values[kid], 'RS256')
}

export async function verifyUser(token: string, project: string) {
  const header = decodeProtectedHeader(token)
  if (header.alg !== 'RS256' || !header.kid || !/^[a-f0-9]{40}$/i.test(header.kid)) throw new Error('Invalid token header')
  const result = await jwtVerify(token, await getCertificate(header.kid), {
    issuer: `https://securetoken.google.com/${project}`,
    audience: project,
    algorithms: ['RS256'],
    requiredClaims: ['exp', 'iat', 'sub', 'auth_time'],
  })
  const { sub, iat, auth_time: authTime } = result.payload
  const now = Date.now() / 1000
  if (!sub || sub.length > 128 || typeof iat !== 'number' || iat > now ||
      typeof authTime !== 'number' || authTime > now) throw new Error('Invalid token claims')
  return sub
}

export async function checkSeat(database: string, token: string, room: string, seat: Seat, uid: string) {
  const member = await readRoomPath<{ uid?: string }>(database, token, room, `seats/${seat}`)
  return member?.uid === uid
}

export async function readMediaRoom(database: string, token: string, room: string) {
  const [roster, presenter] = await Promise.all([
    readRoomPath<Roster>(database, token, room, 'seats'),
    readRoomPath<Presenter>(database, token, room, 'presenter'),
  ])
  return { roster: roster ?? {}, presenter: presenter && roster?.[presenter.seat]?.uid === presenter.uid ? presenter.uid : undefined }
}

async function readRoomPath<T>(database: string, token: string, room: string, path: string) {
  const endpoint = new URL(database)
  if (endpoint.protocol !== 'https:' || !/\.(firebaseio\.com|firebasedatabase\.app)$/.test(endpoint.hostname)) {
    throw new Error('database-url')
  }
  endpoint.pathname = `/rooms/${room}/${path}.json`
  endpoint.searchParams.set('auth', token)
  let response: Response
  try {
    response = await fetch(endpoint.toString(), { redirect: 'manual', signal: AbortSignal.timeout(5000) })
  } catch {
    throw new Error('database-fetch')
  }
  if (response.status === 401 || response.status === 403) return null
  if (!response.ok) throw new Error(`database-http-${response.status}`)
  return await response.json() as T | null
}
