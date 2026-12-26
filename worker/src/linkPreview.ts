export type LinkPreview = {
  url: string
  title?: string
  description?: string
  siteName?: string
  image?: string
}

const MAX_HTML_BYTES = 256 * 1024
const FETCH_TIMEOUT_MS = 4_000

const PRIVATE_HOST_RE = /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i
const PRIVATE_IPV4_RE = /^(0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/

export function isPublicHttpUrl(raw: string): URL | undefined {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return undefined
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) return undefined
  const host = url.hostname.toLowerCase()
  if (!host || PRIVATE_HOST_RE.test(host) || PRIVATE_IPV4_RE.test(host)) return undefined
  if (host.startsWith('[') && (/^\[(::1?|fe80:|fc|fd)/i.test(host) || host.includes('127.0.0.1'))) return undefined
  return url
}

function decodeEntities(text: string): string {
  return text
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&#x0*27;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

function clamp(text: string | undefined, max: number): string | undefined {
  if (!text) return undefined
  const clean = decodeEntities(text)
  if (!clean) return undefined
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function parseMetaTags(html: string): Map<string, string> {
  const meta = new Map<string, string>()
  const tagRe = /<meta\b[^>]*>/gi
  const attrRe = /([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
  for (const match of html.matchAll(tagRe)) {
    let key = ''
    let content = ''
    for (const attr of match[0].matchAll(attrRe)) {
      const name = attr[1].toLowerCase()
      const value = attr[2] ?? attr[3] ?? attr[4] ?? ''
      if (name === 'property' || name === 'name') key = value.toLowerCase()
      else if (name === 'content') content = value
    }
    if (key && content && !meta.has(key)) meta.set(key, content)
  }
  return meta
}

export function extractLinkPreview(html: string, baseUrl: string): LinkPreview | undefined {
  const meta = parseMetaTags(html)
  const titleMatch = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)
  const title = clamp(meta.get('og:title') ?? meta.get('twitter:title') ?? titleMatch?.[1], 160)
  const description = clamp(meta.get('og:description') ?? meta.get('twitter:description') ?? meta.get('description'), 280)
  const rawImage = meta.get('og:image') ?? meta.get('twitter:image') ?? meta.get('twitter:image:src')
  let image: string | undefined
  if (rawImage) {
    try {
      const resolved = new URL(decodeEntities(rawImage), baseUrl)
      if (isPublicHttpUrl(resolved.href)) image = resolved.href
    } catch {
      image = undefined
    }
  }
  if (!title && !description && !image) return undefined
  let hostname = ''
  try { hostname = new URL(baseUrl).hostname.replace(/^www\./i, '') } catch { /* ignore */ }
  const siteName = clamp(meta.get('og:site_name') ?? hostname, 80)
  return {
    url: baseUrl,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(siteName ? { siteName } : {}),
    ...(image ? { image } : {}),
  }
}

export async function fetchLinkPreview(rawUrl: string): Promise<LinkPreview | undefined> {
  const target = isPublicHttpUrl(rawUrl)
  if (!target) return undefined
  const response = await fetch(target.href, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      'User-Agent': 'iConnectLinkPreview/1.0',
      Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
    },
  })
  if (!response.ok) return undefined
  const finalUrl = isPublicHttpUrl(response.url || target.href)
  if (!finalUrl) return undefined
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (!contentType.includes('text/html') && !contentType.includes('application/xhtml+xml')) return undefined

  const reader = response.body?.getReader()
  if (!reader) return undefined
  const chunks: Uint8Array[] = []
  let total = 0
  while (total < MAX_HTML_BYTES) {
    const { done, value } = await reader.read()
    if (done) break
    const slice = total + value.byteLength > MAX_HTML_BYTES
      ? value.subarray(0, MAX_HTML_BYTES - total)
      : value
    chunks.push(slice)
    total += slice.byteLength
    if (total >= MAX_HTML_BYTES) {
      void reader.cancel().catch(() => {})
      break
    }
  }
  const combined = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    combined.set(chunk, offset)
    offset += chunk.byteLength
  }
  const html = new TextDecoder().decode(combined)
  return extractLinkPreview(html, finalUrl.href)
}
