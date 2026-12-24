import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../../src/settings'
import { connectionReport } from '../../src/webrtc/diagnostics'
import { readStats } from '../../src/webrtc/stats'
import type { PeerView } from '../../src/webrtc/peer'

describe('connection diagnostics', () => {
  it('reports screen capture, sender settings and path details without peer identifiers', () => {
    const peer: PeerView = {
      status: 'Connected', tracks: {}, stats: {
        route: 'Relay', relayTransport: 'TCP', rtt: 180, availableMbps: 4.25,
        video: [{
          id: 'private-stream-id', mid: 'private-mid', direction: 'Sent', role: 'screen',
          width: 1920, height: 1080, fps: 24, mbps: 3.2, codec: 'video/VP9', encoder: 'encoder',
          limited: true, limitation: 'bandwidth', capture: { width: 2560, height: 1600, fps: 60 },
          sendSettings: { width: 2560, height: 1600, fps: 60, maxFps: 60, maxMbps: 20, degradationPreference: 'balanced' },
          packetLossPercent: 2.5,
          framesDropped: 512,
          framesDroppedDelta: 18,
        }],
      },
    }
    const report = connectionReport(DEFAULT_SETTINGS, [peer, undefined])
    expect(report).toContain('WebRTC path estimate: 4.25 Mbps')
    expect(report).toContain('Route: Relay (TCP)')
    expect(report).toContain('Sent screen')
    expect(report).toContain('Capture: 2560 x 1600 at 60.0 fps')
    expect(report).toContain('Sender limits: 60 fps, 20 Mbps, balanced')
    expect(report).toContain('Dropped frames (total): 512 (+18 last 2s)')
    expect(report).toContain('Peer 2: Connecting')
    expect(report).not.toContain('private-')
  })

  it('keeps packet loss separate from the browser-reported quality limitation and tracks dropped delta', () => {
    const previous = new Map()
    const first = new Map([['in', { id: 'in', type: 'inbound-rtp', kind: 'video', timestamp: 1000, bytesReceived: 100, packetsReceived: 100, packetsLost: 0, framesDropped: 1 }]])
    const second = new Map([['in', { id: 'in', type: 'inbound-rtp', kind: 'video', timestamp: 2000, bytesReceived: 200, packetsReceived: 190, packetsLost: 10, framesDropped: 5 }]])
    readStats(first as RTCStatsReport, previous)
    const { video } = readStats(second as RTCStatsReport, previous)
    expect(video[0]).toMatchObject({
      limited: false, limitation: undefined, packetLossPercent: 10, framesDropped: 5, framesDroppedDelta: 4, bytesReceived: 200,
    })
  })
})
