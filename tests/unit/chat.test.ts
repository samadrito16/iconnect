import { describe, expect, it } from 'vitest'
import { decodeChatMessage, encodeChatMessage, formatChatTime, linkifyText, MAX_CHAT_LENGTH } from '../../src/call/chat'

const message = { id: 'msg-1', text: 'Hello\neveryone', sentAt: 1_700_000_000_000 }

describe('chat messages', () => {
  it('encodes only wire fields and trims whitespace around received text', () => {
    const local = { ...message, senderName: 'Alex', senderUid: 'fake', local: true }
    expect(JSON.parse(encodeChatMessage(local))).toEqual(message)
    expect(decodeChatMessage(JSON.stringify({ ...message, text: ` ${message.text} \n` }))).toEqual(message)
  })

  it('accepts up to 1,000 characters including JSON escapes', () => {
    const limit = { ...message, text: '\u0001'.repeat(MAX_CHAT_LENGTH) }
    expect(decodeChatMessage(encodeChatMessage(limit))).toEqual(limit)
    expect(decodeChatMessage(encodeChatMessage({ ...limit, text: `${limit.text}x` }))).toBeUndefined()
  })

  it('rejects invalid payloads, IDs, text and timestamps', () => {
    for (const raw of [undefined, message, new ArrayBuffer(2), '{oops', 'null', '[]', '4', ...[
      { id: '' }, { id: '  ' }, { id: 'x'.repeat(81) }, { id: 5 }, { text: '\n ' }, { text: ['ok'] },
      { sentAt: Infinity }, { sentAt: 1e30 }, { sentAt: String(message.sentAt) },
    ].map(changes => JSON.stringify({ ...message, ...changes }))]) {
      expect(decodeChatMessage(raw)).toBeUndefined()
    }
    expect(decodeChatMessage('{"id":"1","text":"ok","sentAt":1e999}')).toBeUndefined()
  })

  it('formats local time with two-digit hours and minutes', () => {
    expect(formatChatTime(new Date(2026, 1, 2, 0, 5).getTime())).toBe('00:05')
    expect(formatChatTime(new Date(2026, 1, 2, 16, 9).getTime())).toBe('16:09')
  })
})

describe('chat links', () => {
  it('keeps balanced parentheses, stray punctuation and surrounding text intact', () => {
    expect(linkifyText('See (https://example.com/Foo_(bar)), or http://example.org!')).toEqual([
      { type: 'text', value: 'See (' },
      { type: 'link', value: 'https://example.com/Foo_(bar)', href: 'https://example.com/Foo_(bar)' },
      { type: 'text', value: '), or ' },
      { type: 'link', value: 'http://example.org', href: 'http://example.org/' },
      { type: 'text', value: '!' },
    ])
  })

  it('leaves unsafe schemes, HTML and malformed URLs as plain text', () => {
    const value = '<img onerror=alert(1)> javascript:alert(1) javascript:https://example.com https://[invalid ftp://example.com'
    expect(linkifyText(value)).toEqual([{ type: 'text', value }])
  })
})
