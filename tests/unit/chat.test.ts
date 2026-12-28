import { describe, expect, it } from 'vitest'
import {
  decodeChatMessage, decodeChatPreview, decodeFileChunk, decodeFileControl,
  encodeChatMessage, encodeChatPreview, encodeFileChunk, encodeFileControl,
  firstLinkUrl, formatChatTime, formatFileSize, linkifyText, MAX_CHAT_LENGTH, MAX_FILE_BYTES, mediaKindForMime,
} from '../../src/call/chat'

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

describe('chat media & file framing', () => {
  it('validates file-start and file-end control messages and enforces the 10 MB cap', () => {
    const start = { kind: 'file-start' as const, id: 'file-1', name: 'demo.png', mime: 'image/png', size: 2048, sentAt: 1_700_000_000_000 }
    expect(decodeFileControl(encodeFileControl(start))).toEqual(start)
    expect(decodeFileControl(encodeFileControl({ kind: 'file-end', id: 'file-1' }))).toEqual({ kind: 'file-end', id: 'file-1' })
    expect(decodeFileControl(encodeFileControl({ ...start, size: MAX_FILE_BYTES + 1 }))).toBeUndefined()
    expect(decodeFileControl(encodeFileControl({ ...start, name: '' }))).toBeUndefined()
  })

  it('round-trips binary file chunks with id framing', () => {
    const payload = new Uint8Array([1, 2, 3, 4, 255])
    const decoded = decodeFileChunk(encodeFileChunk('file-42', payload))
    expect(decoded?.id).toBe('file-42')
    expect(Array.from(decoded!.data)).toEqual([1, 2, 3, 4, 255])
    expect(decodeFileChunk(new ArrayBuffer(1))).toBeUndefined()
  })

  it('detects media kinds by mime type or extension and formats sizes', () => {
    expect(mediaKindForMime('image/webp', 'a.bin')).toBe('image')
    expect(mediaKindForMime('video/mp4', 'a.bin')).toBe('video')
    expect(mediaKindForMime('audio/mpeg', 'a.bin')).toBe('audio')
    expect(mediaKindForMime('application/octet-stream', 'photo.PNG')).toBe('image')
    expect(mediaKindForMime('application/pdf', 'doc.pdf')).toBe('file')
    expect(formatFileSize(512)).toBe('512 B')
    expect(formatFileSize(1536)).toBe('1.5 KB')
    expect(formatFileSize(2 * 1024 * 1024)).toBe('2.0 MB')
  })

  it('extracts the first link URL and validates chat link preview updates', () => {
    expect(firstLinkUrl('Check https://example.com/one and https://example.org/two')).toBe('https://example.com/one')
    expect(firstLinkUrl('No links here')).toBeUndefined()
    const update = {
      kind: 'preview' as const,
      id: 'msg-1',
      preview: { url: 'https://example.com/one', title: 'One', description: 'Desc', siteName: 'example.com', image: 'https://example.com/img.png' },
    }
    expect(decodeChatPreview(encodeChatPreview(update))).toEqual({
      ...update,
      preview: { url: 'https://example.com/one', title: 'One', description: 'Desc', siteName: 'example.com' },
    })
    expect(decodeChatPreview(encodeChatPreview({
      kind: 'preview',
      id: 'msg-1',
      preview: { url: 'javascript:alert(1)', title: 'Bad' },
    }))).toBeUndefined()
  })
})
