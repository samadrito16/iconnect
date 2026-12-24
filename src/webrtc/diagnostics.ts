import type { CallSettings } from '../settings'
import type { PeerView } from './peer'
import { iceDiagnosticLines } from './iceDiagnostics'

// Keep room links, participant names, addresses and identifiers out of shared reports.
export function connectionReport(settings: CallSettings, peers: Array<PeerView | undefined>) {
  const lines = [
    'iConnect connection diagnostics',
    `Screen settings: ${settings.screenResolution}, ${settings.screenFps === 'auto' ? '60 (auto)' : settings.screenFps} fps, max ${settings.screenBitrate / 1_000_000} Mbps, codec ${settings.videoCodec}`,
  ]
  if (!peers.length) lines.push('No connected peers yet.')
  peers.forEach((peer, index) => {
    lines.push('', `Peer ${index + 1}: ${peer?.status ?? 'Connecting'}`)
    if (!peer) return
    const { route, relayTransport, rtt, availableMbps, video } = peer.stats
    lines.push(`Route: ${route ?? 'unavailable'}${relayTransport ? ` (${relayTransport})` : ''}`)
    lines.push(`RTT: ${rtt === undefined ? 'unavailable' : `${Math.round(rtt)} ms`}`)
    lines.push(`WebRTC path estimate: ${availableMbps === undefined ? 'unavailable' : `${availableMbps.toFixed(2)} Mbps`}`)
    if (peer.stats.ice) lines.push(...iceDiagnosticLines(peer.stats.ice))
    for (const stream of video) {
      lines.push(`${stream.direction} ${stream.role ?? 'video'}`)
      lines.push(`  Resolution: ${stream.width && stream.height ? `${stream.width} x ${stream.height}` : 'unavailable'}`)
      lines.push(`  FPS: ${stream.fps === undefined ? 'unavailable' : stream.fps.toFixed(1)}`)
      lines.push(`  Bitrate: ${stream.mbps === undefined ? 'unavailable' : `${stream.mbps.toFixed(2)} Mbps`}`)
      lines.push(`  Codec: ${stream.codec ?? 'unavailable'}`)
      if (stream.direction === 'Sent') lines.push(`  Encoder: ${stream.encoder ?? 'unavailable'}`)
      if (stream.limitation) lines.push(`  WebRTC limit: ${stream.limitation}`)
      if (stream.packetLossPercent !== undefined) lines.push(`  Packet loss: ${stream.packetLossPercent.toFixed(1)}%`)
      if (stream.framesDropped !== undefined) lines.push(`  Dropped frames (total): ${stream.framesDropped}${stream.framesDroppedDelta ? ` (+${stream.framesDroppedDelta} last 2s)` : ''}`)
      if (stream.capture) lines.push(`  Capture: ${stream.capture.width && stream.capture.height ? `${stream.capture.width} x ${stream.capture.height}` : 'unavailable'}${stream.capture.fps === undefined ? '' : ` at ${stream.capture.fps.toFixed(1)} fps`}`)
      if (stream.sendSettings) {
        const target = stream.sendSettings
        lines.push(`  Track settings: ${target.width && target.height ? `${target.width} x ${target.height}` : 'unavailable'}${target.fps === undefined ? '' : ` at ${target.fps} fps`}`)
        lines.push(`  Sender limits: ${target.maxFps ?? 'unavailable'} fps, ${target.maxMbps ?? 'unavailable'} Mbps, ${target.degradationPreference ?? 'unavailable'}`)
        lines.push(`  Sender resolution scale: ${target.scale === undefined ? 'unavailable' : `${target.scale.toFixed(2)}×`}`)
      }
    }
  })
  return lines.join('\n')
}
