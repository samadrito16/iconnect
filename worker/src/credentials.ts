import { preferredTurnixRegion, type GeoPoint, type RegionChoice } from './regions'

const ttlSeconds = 3600

export class TurnixError extends Error {
  constructor(public readonly status: number) {
    super(status === 429 ? 'TURN usage limit reached' : 'Turnix is unavailable')
  }
}

export async function issueCredentials(token: string, context: { source: string; room: string; uid: string; location?: GeoPoint }) {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  }
  if (context.source !== 'unknown' && /^[0-9a-fA-F:.]+$/.test(context.source)) {
    headers['X-TURN-CLIENT-IP'] = context.source
  }
  let routing: RegionChoice = context.location
    ? await preferredTurnixRegion(token, context.location) : { status: 'no-location' }
  const region = routing.region
  const requestCredentials = (preferredRegion?: string) => fetch('https://turnix.io/api/v1/credentials/ice', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ttl: ttlSeconds,
      room: context.room,
      ...(preferredRegion ? { preferred_region: preferredRegion } : {}),
      ...(/^[A-Za-z0-9_-]{1,64}$/.test(context.uid) ? { initiator_client: context.uid } : {}),
    }),
    redirect: 'manual',
    signal: AbortSignal.timeout(preferredRegion ? 4000 : 6000),
  })
  let response = await requestCredentials(region)
  if (region && response.status === 422) {
    await response.body?.cancel().catch(() => {})
    response = await requestCredentials()
    routing = { status: 'provider-fallback', region }
  }
  if (!response.ok) throw new TurnixError(response.status)
  const body = await response.json() as { iceServers?: RTCIceServer[]; expiresAt?: string }
  const expiresAt = Date.parse(body.expiresAt ?? '')
  if (!Array.isArray(body.iceServers) || !Number.isFinite(expiresAt) || expiresAt <= Date.now() + 60_000) {
    throw new TurnixError(502)
  }
  const iceServers: RTCIceServer[] = []
  let hasTurn = false
  for (const server of body.iceServers) {
    const urls = (Array.isArray(server.urls) ? server.urls : [server.urls])
      .filter(url => typeof url === 'string' && /^(stun|stuns|turn|turns):[^\s]+$/i.test(url))
    if (!urls.length) continue
    const turn = urls.some(url => /^turns?:/i.test(url))
    if (turn && (typeof server.username !== 'string' || typeof server.credential !== 'string')) continue
    hasTurn ||= turn
    iceServers.push(turn ? { urls, username: server.username, credential: server.credential } : { urls })
  }
  if (!hasTurn) throw new TurnixError(502)
  return { iceServers, expiresAt, routing }
}
