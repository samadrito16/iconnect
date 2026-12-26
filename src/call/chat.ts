import type { TileColor } from '../media/tileColors'

export const MAX_CHAT_LENGTH = 1000
export const MAX_CHAT_MESSAGES = 500
export const CHAT_CHANNEL_LABEL = 'chat'
export const MEDIA_CHANNEL_LABEL = 'media'
export const MAX_FILE_BYTES = 10 * 1024 * 1024
export const FILE_CHUNK_BYTES = 32 * 1024
export const MAX_FILES_PER_DROP = 10

export type ChatAttachment = {
  id: string
  name: string
  mime: string
  size: number
  url: string
}

export type ChatLinkPreview = {
  url: string
  title?: string
  description?: string
  siteName?: string
  image?: string
}

export type ChatWireMessage = { id: string; text: string; sentAt: number }
export type ChatMessage = ChatWireMessage & {
  senderUid: string
  senderName: string
  senderColor?: TileColor
  local: boolean
  attachment?: ChatAttachment
  preview?: ChatLinkPreview
}

export function encodeChatMessage(message: ChatWireMessage): string {
  const { id, text, sentAt } = message
  return JSON.stringify({ id, text, sentAt })
}

export function decodeChatMessage(raw: unknown): ChatWireMessage | undefined {
  // Leave room for JSON escapes while bounding the work done for each incoming message.
  if (typeof raw !== 'string' || raw.length > 8192) return
  try {
    const message: unknown = JSON.parse(raw)
    if (!message || typeof message !== 'object' || Array.isArray(message)) return
    const { id, text, sentAt } = message as Partial<ChatWireMessage>
    if (typeof id !== 'string' || !id.trim() || id.length > 80 || typeof text !== 'string' ||
        typeof sentAt !== 'number' || !Number.isFinite(new Date(sentAt).getTime())) return
    const trimmed = text.trim()
    if (trimmed && trimmed.length <= MAX_CHAT_LENGTH) return { id, text: trimmed, sentAt }
  } catch {
    return
  }
}

type TextSegment = { type: 'text'; value: string } | { type: 'link'; value: string; href: string }

export function linkifyText(text: string): TextSegment[] {
  const segments: TextSegment[] = []
  let offset = 0
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"']+/gi)) {
    const start = match.index
    // A URL immediately after a colon may belong to a different scheme (e.g. javascript:).
    if (start > 0 && text[start - 1] === ':') continue
    let value = match[0]
    let balance = 0
    for (const char of value) {
      if (char === '(') balance++
      if (char === ')') balance--
    }
    while (/[.,!?;:]$/.test(value) || (balance < 0 && value.endsWith(')'))) {
      if (value.endsWith(')')) balance++
      value = value.slice(0, -1)
    }
    try {
      const url = new URL(value)
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue
      if (offset < start) segments.push({ type: 'text', value: text.slice(offset, start) })
      segments.push({ type: 'link', value, href: url.href })
      offset = start + value.length
    } catch {
      // Keep malformed URLs in the surrounding text.
    }
  }
  if (offset < text.length) segments.push({ type: 'text', value: text.slice(offset) })
  return segments
}

export function firstLinkUrl(text: string): string | undefined {
  return linkifyText(text).find((segment): segment is { type: 'link'; value: string; href: string } => segment.type === 'link')?.href
}

export type ChatPreviewUpdate = { kind: 'preview'; id: string; preview: ChatLinkPreview }

export function encodeChatPreview(update: ChatPreviewUpdate): string {
  return JSON.stringify(update)
}

function validHttpUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  try {
    const parsed = new URL(value)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function sanitizeLinkPreview(raw: unknown): ChatLinkPreview | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return
  const candidate = raw as Record<string, unknown>
  if (!validHttpUrl(candidate.url)) return
  const title = typeof candidate.title === 'string' && candidate.title.trim() ? candidate.title.trim().slice(0, 160) : undefined
  const description = typeof candidate.description === 'string' && candidate.description.trim()
    ? candidate.description.trim().slice(0, 280) : undefined
  const siteName = typeof candidate.siteName === 'string' && candidate.siteName.trim()
    ? candidate.siteName.trim().slice(0, 80) : undefined
  const image = validHttpUrl(candidate.image) ? candidate.image : undefined
  if (!title && !description && !image) return
  return {
    url: candidate.url,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(siteName ? { siteName } : {}),
    ...(image ? { image } : {}),
  }
}

export function decodeChatPreview(raw: unknown): ChatPreviewUpdate | undefined {
  if (typeof raw !== 'string' || raw.length > 8192) return
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const msg = parsed as Record<string, unknown>
    if (msg.kind !== 'preview' || typeof msg.id !== 'string' || !msg.id.trim() || msg.id.length > 80) return
    const preview = sanitizeLinkPreview(msg.preview)
    if (!preview) return
    return { kind: 'preview', id: msg.id, preview }
  } catch {
    return
  }
}

const chatTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function formatChatTime(sentAt: number): string {
  return chatTime.format(sentAt)
}

export type FileStartMessage = {
  kind: 'file-start'
  id: string
  name: string
  mime: string
  size: number
  sentAt: number
}

export type FileEndMessage = {
  kind: 'file-end'
  id: string
}

export type FileControlMessage = FileStartMessage | FileEndMessage

export function encodeFileControl(message: FileControlMessage): string {
  return JSON.stringify(message)
}

export function decodeFileControl(raw: unknown): FileControlMessage | undefined {
  if (typeof raw !== 'string' || raw.length > 4096) return
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const msg = parsed as Record<string, unknown>
    if (typeof msg.id !== 'string' || !msg.id.trim() || msg.id.length > 80) return
    if (msg.kind === 'file-end') return { kind: 'file-end', id: msg.id }
    if (msg.kind === 'file-start') {
      if (typeof msg.name !== 'string' || !msg.name.trim() || msg.name.length > 255) return
      if (typeof msg.mime !== 'string' || msg.mime.length > 150) return
      if (typeof msg.size !== 'number' || !Number.isInteger(msg.size) || msg.size < 0 || msg.size > MAX_FILE_BYTES) return
      if (typeof msg.sentAt !== 'number' || !Number.isFinite(new Date(msg.sentAt).getTime())) return
      return { kind: 'file-start', id: msg.id, name: msg.name, mime: msg.mime || 'application/octet-stream', size: msg.size, sentAt: msg.sentAt }
    }
  } catch {
    return
  }
}

export function encodeFileChunk(id: string, data: Uint8Array): ArrayBuffer {
  const idBytes = new TextEncoder().encode(id)
  if (idBytes.length === 0 || idBytes.length > 255) throw new Error('Invalid file chunk id')
  const out = new Uint8Array(1 + idBytes.length + data.byteLength)
  out[0] = idBytes.length
  out.set(idBytes, 1)
  out.set(data, 1 + idBytes.length)
  return out.buffer
}

export function decodeFileChunk(buffer: ArrayBuffer): { id: string; data: Uint8Array } | undefined {
  const bytes = new Uint8Array(buffer)
  if (bytes.byteLength < 2) return
  const idLen = bytes[0]
  if (idLen === 0 || 1 + idLen > bytes.byteLength) return
  const id = new TextDecoder().decode(bytes.subarray(1, 1 + idLen))
  return { id, data: bytes.slice(1 + idLen) }
}

export function mediaKindForMime(mime: string, name: string): 'image' | 'video' | 'audio' | 'file' {
  const lowerMime = mime.toLowerCase()
  if (lowerMime.startsWith('image/')) return 'image'
  if (lowerMime.startsWith('video/')) return 'video'
  if (lowerMime.startsWith('audio/')) return 'audio'
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'heic'].includes(ext)) return 'image'
  if (['mp4', 'webm', 'mov', 'm4v', 'ogv'].includes(ext)) return 'video'
  if (['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac', 'opus'].includes(ext)) return 'audio'
  return 'file'
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
