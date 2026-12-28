import { afterEach, expect, it, vi } from 'vitest'
import { CallSession, type CallView } from '../../src/call/session'
import { FILE_CHUNK_BYTES } from '../../src/call/chat'

const network = vi.hoisted(() => ({
  clients: new Map<string, {
    chat: (from: string, raw: string, receipt: boolean) => void
    media: (from: string, data: string | ArrayBuffer, receipt: boolean) => void
    receipt: (from: string, id: string) => void
    upload: (mbps: number) => void
  }>(),
  sends: [] as Array<{ from: string; to: readonly string[]; type: string }>,
  dropChunk: true,
}))

vi.mock('../../src/firebase/room', () => ({
  PresenterBusy: class extends Error {},
  RoomFull: class extends Error {},
  RoomConnection: class {
    usesSfu = true
    uid = ''
    async join({ name }: { name: string }) { return this.uid = name }
    watch(roster: (value: unknown) => void) {
      roster(Object.fromEntries(['Alex', 'Bryn', 'Casey'].map((uid, i) =>
        [String(i + 1), { uid, name: uid, mediaTransport: 'sfu', camera: false, mic: false }])))
    }
    async ensureTeamCode() {}
    async leave() {}
  },
}))

vi.mock('../../src/webrtc/sfu', () => ({
  SfuMedia: class {
    constructor(private room: { uid: string }, _relay: unknown, _settings: unknown,
      change: (peers: object, retrying: boolean, stats: { availableMbps: number; video: [] }) => void,
      chat: (from: string, raw: string, receipt: boolean) => void,
      media: (from: string, data: string | ArrayBuffer, receipt: boolean) => void,
      receipt: (from: string, id: string) => void,
    ) {
      network.clients.set(room.uid, { chat, media, receipt, upload: availableMbps => change({}, false, { availableMbps, video: [] }) })
    }
    setTracks() {}
    setSettings() {}
    start() {}
    setRoster() {}
    close() { network.clients.delete(this.room.uid) }
    sendDelivery(type: 'chat' | 'receipt', payload: string, to: readonly string[]) {
      const from = this.room.uid
      network.sends.push({ from, to, type })
      queueMicrotask(() => {
        for (const uid of to) {
          const client = network.clients.get(uid)
          if (type === 'chat') client?.chat(from, payload, true)
          else client?.receipt(from, payload)
        }
      })
      return true
    }
    async sendMedia(data: string | ArrayBuffer, to: readonly string[]) {
      const from = this.room.uid
      network.sends.push({ from, to, type: typeof data === 'string' ? 'control' : 'chunk' })
      for (const uid of to) {
        if (uid === 'Bryn' && typeof data !== 'string' && network.dropChunk) {
          network.dropChunk = false
          continue
        }
        network.clients.get(uid)?.media(from, data, true)
      }
      return true
    }
  },
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  network.clients.clear()
  network.sends.length = 0
  network.dropChunk = true
})

it('confirms chat and retries an incomplete attachment only for the recipient missing it', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('navigator', { onLine: true })
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const views = new Map<string, CallView>()
  const local = { getTracks: () => [], getAudioTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream
  const people = ['Alex', 'Bryn', 'Casey'].map(name =>
    new CallSession('c'.repeat(32), name, local, view => views.set(name, view)))
  const messages = (name: string) => views.get(name)!.messages

  try {
    await Promise.all(people.map(person => person.connect()))
    expect(people[0].sendChat('hello')).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    const message = messages('Alex')[0]
    expect(message.delivery).toMatchObject({ state: 'delivered', received: 2 })
    const original = JSON.stringify({ id: message.id, text: message.text, sentAt: message.sentAt })
    network.clients.get('Casey')!.chat('Alex', original, true)
    expect(messages('Casey')).toHaveLength(1)

    const file = new File([new Uint8Array(FILE_CHUNK_BYTES + 5)], 'sample.png', { type: 'image/png' })
    network.clients.get('Alex')!.upload(0.2)
    await people[0].sendFiles([file])
    await vi.advanceTimersByTimeAsync(500)
    expect(network.sends.filter(frame => frame.type === 'chunk')).toHaveLength(0)
    network.clients.get('Alex')!.upload(10)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(messages('Bryn').filter(m => m.attachment)).toHaveLength(0)
    expect(messages('Casey').filter(m => m.attachment)).toHaveLength(1)
    expect(messages('Alex').at(-1)?.delivery).toMatchObject({ state: 'sending', received: 1, progress: 100 })
    await vi.advanceTimersByTimeAsync(3_150)
    const deliveredFile = messages('Bryn').at(-1)?.attachment
    expect(deliveredFile).toMatchObject({ name: 'sample.png', size: file.size })
    expect(await (await fetch(deliveredFile!.url)).arrayBuffer()).toEqual(await file.arrayBuffer())
    expect(messages('Casey').filter(m => m.attachment)).toHaveLength(1)
    expect(messages('Alex').at(-1)?.delivery).toMatchObject({ state: 'delivered', received: 2, progress: 100 })
    expect(network.sends.filter(frame => frame.type === 'chunk').map(frame => frame.to))
      .toEqual([['Bryn', 'Casey'], ['Bryn', 'Casey'], ['Bryn'], ['Bryn']])
  } finally {
    for (const person of people) person.close()
  }
  expect(revoke).toHaveBeenCalledTimes(3)
})
