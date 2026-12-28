import { setMaxListeners } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import type { RoomConnection } from '../../src/firebase/room'
import { DEFAULT_SETTINGS } from '../../src/settings'
import type { RelayCredentials } from '../../src/webrtc/ice'
import { SfuMedia } from '../../src/webrtc/sfu'

vi.mock('../../src/config', () => ({ stun: [], turnEndpoint: 'https://worker.test/turn-credentials' }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it('uses socket snapshots, keeps healthy media through socket loss and gives ICE time to recover', async () => {
  vi.useFakeTimers()
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  vi.stubGlobal('window', new EventTarget())
  const sockets: FakeSocket[] = []
  const frames: string[] = []
  class FakeSocket {
    static OPEN = 1
    static CONNECTING = 0
    readyState = FakeSocket.OPEN
    onmessage?: (event: { data: string }) => void
    onclose?: () => void
    constructor() { sockets.push(this) }
    send(frame: string) { frames.push(frame) }
    snapshot(publications: unknown[], delivery = false) {
      this.onmessage?.({ data: JSON.stringify({ type: 'publications', publications, delivery }) })
    }
    close() {
      this.readyState = 3
      this.onclose?.()
    }
  }
  vi.stubGlobal('WebSocket', FakeSocket)
  const connections: FakePeer[] = []
  class FakePeer extends EventTarget {
    connectionState = 'connected'
    iceConnectionState = 'connected'
    iceGatheringState = 'complete'
    localDescription?: RTCSessionDescriptionInit
    constructor() {
      super()
      connections.push(this)
    }
    async setRemoteDescription() {}
    async createAnswer() { return { type: 'answer', sdp: 'v=0\r\n' } as const }
    async setLocalDescription(value: RTCSessionDescriptionInit) { this.localDescription = value }
    async getStats() { return new Map() }
    getTransceivers() { return [] }
    setState(state: string) {
      this.connectionState = state
      this.iceConnectionState = state
      this.dispatchEvent(new Event('connectionstatechange'))
    }
    close() { this.setState('closed') }
  }
  vi.stubGlobal('RTCPeerConnection', FakePeer)
  const track = { id: 'a'.repeat(32), uid: 'alex', role: 'mic' }
  const other = { id: 'b'.repeat(32), uid: 'bryn', role: 'mic' }
  let publications = [track]
  const operations: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string }
    operations.push(action)
    if (action === 'list') return Response.json({ publications })
    if (action === 'subscribe') return Response.json({
      tracks: publications.map((publication, mid) => ({ ...publication, mid: String(mid) })),
      description: { type: 'offer', sdp: 'v=0\r\n' },
    })
    return Response.json({})
  }))
  const room = { roomId: 'c'.repeat(32), seat: '1', getToken: async () => 'token' } as RoomConnection
  const relay = { get: async () => [] } as unknown as RelayCredentials
  const onDeliveryReady = vi.fn()
  const media = new SfuMedia(room, relay, DEFAULT_SETTINGS, () => {}, undefined, undefined, undefined, onDeliveryReady)
  try {
    media.setRoster(['alex', 'bryn'])
    media.start()
    await Promise.resolve()
    sockets[0].snapshot(publications)
    await vi.advanceTimersByTimeAsync(1)
    expect(operations).toEqual(['subscribe', 'answer'])
    expect(media.sendDelivery('chat', 'hello', ['alex'])).toBe(false)
    expect(onDeliveryReady).not.toHaveBeenCalled()
    expect(frames).toHaveLength(0)
    const receiver = connections[0]

    publications = [track, other]
    sockets[0].snapshot(publications, true)
    expect(onDeliveryReady).toHaveBeenCalledTimes(1)
    expect(media.sendDelivery('chat', 'hello', ['alex'])).toBe(true)
    expect(JSON.parse(frames[0])).toEqual({ type: 'chat', payload: 'hello', to: ['alex'] })
    await vi.advanceTimersByTimeAsync(1)
    expect(operations).toEqual(['subscribe', 'answer', 'subscribe', 'answer'])
    expect(connections).toEqual([receiver])

    sockets[0].close()
    await vi.advanceTimersByTimeAsync(2_001)
    expect(operations.at(-1)).toBe('list')
    expect(sockets).toHaveLength(2)
    sockets[1].snapshot(publications)
    receiver.setState('disconnected')
    await vi.advanceTimersByTimeAsync(3_000)
    receiver.setState('connected')
    await vi.advanceTimersByTimeAsync(2_100)
    expect(connections).toEqual([receiver])
    expect(operations).not.toContain('close')

    receiver.setState('disconnected')
    await vi.advanceTimersByTimeAsync(5_001)
    expect(connections).toHaveLength(2)
    expect(operations.slice(-3)).toEqual(['close', 'subscribe', 'answer'])
  } finally {
    media.close()
  }
})

it('keeps 12 clients below the shared source limit while sockets are unavailable', async () => {
  vi.useFakeTimers()
  const window = new EventTarget()
  setMaxListeners(12, window)
  vi.stubGlobal('window', window)
  let sample = 0
  vi.spyOn(Math, 'random').mockImplementation(() => (sample++ % 97) / 97)
  const opened: number[] = []
  class UnavailableSocket {
    static OPEN = 1
    static CONNECTING = 0
    readyState = UnavailableSocket.CONNECTING
    onclose?: () => void
    constructor() {
      opened.push(Date.now())
      setTimeout(() => this.close(), 0)
    }
    close() {
      this.readyState = 3
      this.onclose?.()
    }
  }
  vi.stubGlobal('WebSocket', UnavailableSocket)
  const requests: number[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string }
    if (action === 'list') requests.push(Date.now())
    return Response.json({ publications: [] })
  }))
  const relay = { get: async () => [] } as unknown as RelayCredentials
  const clients = Array.from({ length: 12 }, (_, index) => {
    const room = { roomId: 'c'.repeat(32), seat: String(index + 1), getToken: async () => 'token' } as RoomConnection
    return new SfuMedia(room, relay, DEFAULT_SETTINGS, () => {})
  })

  try {
    for (const client of clients) client.start()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(requests.length).toBeGreaterThan(12)
    expect(new Set(opened).size).toBeGreaterThan(5)
    const traffic = [...opened, ...requests].sort((a, b) => a - b)
    const busiestMinute = Math.max(...traffic.map(start => traffic.filter(time => time >= start && time < start + 60_000).length))
    expect(busiestMinute).toBeLessThan(240)
  } finally {
    for (const client of clients) client.close()
  }
})

it('republishes with a single encoding when the browser rejects simulcast', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('WebSocket', class {
    static OPEN = 1
    static CONNECTING = 0
    readyState = 1
    close() {}
  })
  const attempts: Array<RTCRtpEncodingParameters[]> = []
  class PublishingPeer extends EventTarget {
    connectionState = 'connected'
    iceConnectionState = 'connected'
    iceGatheringState = 'complete'
    localDescription?: RTCSessionDescriptionInit
    addTransceiver(track: MediaStreamTrack, options: RTCRtpTransceiverInit) {
      const encodings = options.sendEncodings!
      attempts.push(encodings)
      if (encodings.length > 1) throw new DOMException('Simulcast unsupported', 'NotSupportedError')
      return { mid: '0', sender: {
        track, getParameters: () => ({ encodings }), setParameters: async () => {},
      } }
    }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' } as const }
    async setLocalDescription(value: RTCSessionDescriptionInit) { this.localDescription = value }
    async setRemoteDescription() {}
    async getStats() { return new Map() }
    getTransceivers() { return [] }
    close() {}
  }
  vi.stubGlobal('RTCPeerConnection', PublishingPeer)
  const operations: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string }
    operations.push(action)
    if (action === 'list') return Response.json({ publications: [] })
    if (action === 'publish') return Response.json({ description: { type: 'answer', sdp: 'v=0\r\n' } })
    return Response.json({})
  }))
  const room = { roomId: 'c'.repeat(32), seat: '1', getToken: async () => 'token' } as RoomConnection
  const relay = { get: async () => [] } as unknown as RelayCredentials
  const media = new SfuMedia(room, relay, DEFAULT_SETTINGS, () => {})
  try {
    media.setTracks({ camera: { readyState: 'live', getSettings: () => ({ width: 1920, height: 1080 }) } as MediaStreamTrack })
    media.start()
    await vi.advanceTimersByTimeAsync(1)
    expect(attempts.map(layers => layers.length)).toEqual([3, 1])
    expect(attempts[1][0]).toMatchObject({ maxBitrate: DEFAULT_SETTINGS.cameraBitrate, scaleResolutionDownBy: 1.5 })
    expect(operations.filter(action => action === 'publish' || action === 'ready')).toEqual(['publish', 'ready'])
  } finally {
    media.close()
  }
})

it('applies camera-demand upgrades immediately and waits 3s before downgrading simulcast layers', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', new EventTarget())
  const sockets: Array<{
    readyState: number
    onmessage?: (event: { data: string }) => void
    close(): void
    emit(frame: unknown): void
  }> = []
  class DemandSocket {
    static OPEN = 1
    static CONNECTING = 0
    readyState = DemandSocket.OPEN
    onmessage?: (event: { data: string }) => void
    constructor() { sockets.push(this) }
    emit(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }) }
    close() { this.readyState = 3 }
  }
  vi.stubGlobal('WebSocket', DemandSocket)
  const parameterUpdates: Array<Array<{ rid?: string; active?: boolean; priority?: string; scale?: number }>> = []
  let currentEncodings: RTCRtpEncodingParameters[] = [
    { rid: 'a', active: true }, { rid: 'b', active: true }, { rid: 'c', active: true },
  ]
  class SimulcastPeer extends EventTarget {
    connectionState = 'connected'
    iceConnectionState = 'connected'
    iceGatheringState = 'complete'
    localDescription?: RTCSessionDescriptionInit
    addTransceiver(track: MediaStreamTrack, options: RTCRtpTransceiverInit) {
      currentEncodings = structuredClone(options.sendEncodings ?? [])
      return {
        mid: '0',
        sender: {
          track,
          getParameters: () => ({ encodings: structuredClone(currentEncodings) }),
          setParameters: async (params: RTCRtpSendParameters) => {
            currentEncodings = structuredClone(params.encodings)
            parameterUpdates.push(currentEncodings.map(({ rid, active, priority, scaleResolutionDownBy }) => ({
              rid, active, priority, scale: scaleResolutionDownBy,
            })))
          },
        },
      }
    }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\n' } as const }
    async setLocalDescription(value: RTCSessionDescriptionInit) { this.localDescription = value }
    async setRemoteDescription() {}
    async getStats() { return new Map() }
    getTransceivers() { return [] }
    close() {}
  }
  vi.stubGlobal('RTCPeerConnection', SimulcastPeer)
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body)) as { action: string }
    if (action === 'list') return Response.json({ publications: [] })
    if (action === 'publish') return Response.json({
      description: { type: 'answer', sdp: 'v=0\r\n' },
      cameraLayers: ['a', 'b', 'c'],
    })
    return Response.json({})
  }))

  const room = { roomId: 'c'.repeat(32), seat: '1', getToken: async () => 'token' } as RoomConnection
  const relay = { get: async () => [] } as unknown as RelayCredentials
  const media = new SfuMedia(room, relay, DEFAULT_SETTINGS, () => {})
  try {
    media.setTracks({ camera: { readyState: 'live', getSettings: () => ({ width: 1920, height: 1080 }) } as MediaStreamTrack })
    media.start()
    await vi.advanceTimersByTimeAsync(1)
    const initialCount = parameterUpdates.length
    // Initial unpinned stream caps layer 'a' at 720p (scale 1.5), never 1080p.
    expect(parameterUpdates.at(-1)?.[0]).toEqual({ rid: 'a', active: true, priority: 'medium', scale: 1.5 })

    // Downgrade to 'c' waits 3s hysteresis; cancelling with immediate 'a' keeps layer 'a' at 720p.
    sockets[0].emit({ type: 'camera-demand', rid: 'c', pinned: false })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(parameterUpdates).toHaveLength(initialCount)
    sockets[0].emit({ type: 'camera-demand', rid: 'a', pinned: false })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(parameterUpdates).toHaveLength(initialCount)

    // Uncancelled downgrade to 'b' fires after 3s and pauses layer 'a'.
    sockets[0].emit({ type: 'camera-demand', rid: 'b', pinned: false })
    await vi.advanceTimersByTimeAsync(2_999)
    expect(parameterUpdates).toHaveLength(initialCount)
    await vi.advanceTimersByTimeAsync(1)
    expect(parameterUpdates.at(-1)).toEqual([
      { rid: 'a', active: false, priority: 'low', scale: 1.5 },
      { rid: 'b', active: true, priority: 'low', scale: 2.25 },
      { rid: 'c', active: true, priority: 'low', scale: 3 },
    ])

    // Pinning upgrades immediately to 1080p (scale 1) with high priority.
    sockets[0].emit({ type: 'camera-demand', rid: 'a', pinned: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(parameterUpdates.at(-1)).toEqual([
      { rid: 'a', active: true, priority: 'high', scale: 1 },
      { rid: 'b', active: true, priority: 'low', scale: 2.25 },
      { rid: 'c', active: true, priority: 'low', scale: 3 },
    ])

    // Unpinning while staying on 'a' (small call) downgrades back to 720p after 3s hysteresis.
    sockets[0].emit({ type: 'camera-demand', rid: 'a', pinned: false })
    await vi.advanceTimersByTimeAsync(2_999)
    expect(parameterUpdates.at(-1)?.[0].scale).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(parameterUpdates.at(-1)?.[0]).toEqual({ rid: 'a', active: true, priority: 'medium', scale: 1.5 })
  } finally {
    media.close()
  }
})
