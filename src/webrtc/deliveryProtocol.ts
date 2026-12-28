export type DeliveryFrameType = 'chat' | 'media-control' | 'receipt'

export function validRecipients(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 11 &&
    value.every(uid => typeof uid === 'string' && uid.length > 0 && uid.length <= 128)
}

// Legacy chunks begin with a nonzero file ID length. Zero marks a targeted chunk.
export function encodeTargetedChunk(payload: ArrayBuffer, recipients: readonly string[]): ArrayBuffer {
  const header = new TextEncoder().encode(JSON.stringify(recipients))
  const frame = new Uint8Array(3 + header.length + payload.byteLength)
  new DataView(frame.buffer).setUint16(1, header.length)
  frame.set(header, 3)
  frame.set(new Uint8Array(payload), 3 + header.length)
  return frame.buffer
}

export function decodeTargetedChunk(bytes: Uint8Array) {
  if (bytes.length < 4 || bytes[0] !== 0) return
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(1)
  if (!length || length > 17_000 || 3 + length >= bytes.length) return
  try {
    const recipients: unknown = JSON.parse(new TextDecoder().decode(bytes.subarray(3, 3 + length)))
    if (validRecipients(recipients)) return { recipients, bytes: bytes.subarray(3 + length) }
  } catch { /* Ignore malformed frames. */ }
}
