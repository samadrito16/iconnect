const ttlSeconds = 1200

export async function issueCredentials(keyId: string, secret: string) {
  const expiresAt = Date.now() + ttlSeconds * 1000
  const response = await fetch(
    `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: ttlSeconds }),
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    },
  )
  if (!response.ok) throw new Error('Cloudflare TURN is unavailable')
  const body = await response.json() as { iceServers?: RTCIceServer[] }
  const iceServers = body.iceServers?.flatMap(server => {
    const urls = (typeof server.urls === 'string' ? [server.urls] : server.urls)
      .filter(url => /^turns?:/.test(url))
    return urls.length && server.username && server.credential ?
      [{ urls, username: server.username, credential: server.credential }] : []
  })
  if (!iceServers?.length) throw new Error('No TURN servers returned')
  return { iceServers, expiresAt }
}
