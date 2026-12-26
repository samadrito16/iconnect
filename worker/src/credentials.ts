const ttlSeconds = 14_400
const udpTurn = /^turn:[^?#\s]+(?:\?transport=udp)?$/i
const tlsTurn = /^turns:(?:\[[^\]\s]+\]|[^:[\]?#/\s]+)(?::(?:443|5349))?(?:\?transport=tcp)?$/i

function orderedTurnUrls(urls: string[]) {
  return [...urls.filter(url => udpTurn.test(url)), ...urls.filter(url => tlsTurn.test(url))]
}

export class CloudflareTurnError extends Error {
  constructor(readonly stage: 'fetch' | 'http' | 'response' | 'static', readonly status?: number) {
    super('Cloudflare TURN is unavailable')
  }
}

export function expandTurnUrls(rawUrl: string) {
  const urls = rawUrl.split(',').map(item => item.trim()).filter(Boolean)
    .map(item => /^turns?:/i.test(item) ? item : `turn:${item}`)
    .map(url => /^turn:/i.test(url) && !url.includes('?') ? `${url}?transport=udp` : url)
  return orderedTurnUrls(urls)
}

export function issueStaticCredentials(rawUrl: string, username: string, credential: string) {
  const urls = expandTurnUrls(rawUrl)
  if (!urls.length || !username || !credential) throw new CloudflareTurnError('static')
  return {
    iceServers: [{ urls, username, credential }] as RTCIceServer[],
    expiresAt: Date.now() + ttlSeconds * 1000,
  }
}

export async function issueCloudflareCredentials(keyId: string, token: string) {
  const expiresAt = Date.now() + ttlSeconds * 1000
  const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: ttlSeconds, customIdentifier: 'iconnect' }),
    redirect: 'manual',
    signal: AbortSignal.timeout(6000),
  }).catch(() => { throw new CloudflareTurnError('fetch') })
  if (!response.ok) throw new CloudflareTurnError('http', response.status)
  try {
    const body = await response.json() as { iceServers?: RTCIceServer[] }
    return sanitizeCredentials(body.iceServers, expiresAt)
  } catch (error) {
    if (error instanceof CloudflareTurnError) throw error
    throw new CloudflareTurnError('response')
  }
}

function sanitizeCredentials(servers: RTCIceServer[] | undefined, expiresAt: number) {
  if (!Array.isArray(servers) || !Number.isFinite(expiresAt) || expiresAt <= Date.now() + 60_000) {
    throw new CloudflareTurnError('response')
  }
  const iceServers: RTCIceServer[] = []
  let hasTurn = false
  for (const server of servers) {
    if (!server || typeof server !== 'object') continue
    const candidates = (Array.isArray(server.urls) ? server.urls : [server.urls])
      .filter(url => typeof url === 'string')
    const relays = orderedTurnUrls(candidates)
    const urls = [...relays, ...candidates.filter(url => /^stuns?:[^\s]+$/i.test(url))]
    if (!urls.length) continue
    const turn = relays.length > 0
    if (turn && (typeof server.username !== 'string' || !server.username || typeof server.credential !== 'string' || !server.credential)) continue
    hasTurn ||= turn
    iceServers.push(turn ? { urls, username: server.username, credential: server.credential } : { urls })
  }
  if (!hasTurn) throw new CloudflareTurnError('response')
  return { iceServers, expiresAt }
}
