import type { TileColor } from '../media/tileColors'

export const MAX_CHAT_LENGTH = 1000
export const MAX_CHAT_MESSAGES = 500
export const CHAT_CHANNEL_LABEL = 'chat'

export type ChatWireMessage = { id: string; text: string; sentAt: number }
export type ChatMessage = ChatWireMessage & {
  senderUid: string
  senderName: string
  senderColor?: TileColor
  local: boolean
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

const chatTime = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

export function formatChatTime(sentAt: number): string {
  return chatTime.format(sentAt)
}
