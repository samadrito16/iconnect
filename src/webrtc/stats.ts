import type { IceSnapshot } from './iceDiagnostics'

export type VideoStat = {
  id: string; mid?: string; direction: 'Sent' | 'Received'; width?: number; height?: number
  fps?: number; mbps?: number; codec?: string; encoder?: string; limited: boolean
  limitation?: 'cpu' | 'bandwidth' | 'other'
  capture?: { width?: number; height?: number; fps?: number }
  sendSettings?: {
    width?: number; height?: number; fps?: number; maxFps?: number; maxMbps?: number; scale?: number; degradationPreference?: string
  }
  packetLossPercent?: number
  framesDropped?: number
  framesDroppedDelta?: number
  bytesReceived?: number
}
export type ConnectionStats = {
  rtt?: number; availableMbps?: number; route?: 'Direct' | 'Relay'; relayTransport?: string; video: VideoStat[]; ice?: IceSnapshot
}
export type Counter = { bytes: number; time: number; frames?: number; lost?: number; packets?: number; dropped?: number }

export function bitrate(current: Counter, previous?: Counter) {
  if (!previous || current.time <= previous.time || current.bytes < previous.bytes) return
  return (current.bytes - previous.bytes) * 8 / (current.time - previous.time) / 1000
}

export function readStats(report: RTCStatsReport, previous: Map<string, Counter>): ConnectionStats {
  const result: ConnectionStats = { video: [] }
  const current = new Map<string, Counter>()
  report.forEach(stat => {
    if (stat.type === 'transport' && stat.selectedCandidatePairId) {
      const pair = report.get(stat.selectedCandidatePairId)
      if (pair) {
        if (typeof pair.currentRoundTripTime === 'number') result.rtt = pair.currentRoundTripTime * 1000
        if (typeof pair.availableOutgoingBitrate === 'number') result.availableMbps = pair.availableOutgoingBitrate / 1_000_000
        const local = report.get(pair.localCandidateId)
        const types = [local?.candidateType, report.get(pair.remoteCandidateId)?.candidateType]
        if (types.some(Boolean)) result.route = types.includes('relay') ? 'Relay' : 'Direct'
        if (local?.candidateType === 'relay' && typeof local.relayProtocol === 'string') {
          result.relayTransport = local.relayProtocol.toUpperCase()
        }
      }
    }
    if ((stat.kind ?? stat.mediaType) !== 'video') return
    if (stat.type !== 'outbound-rtp' && stat.type !== 'inbound-rtp') return
    const outbound = stat.type === 'outbound-rtp'
    const codec = stat.codecId ? report.get(stat.codecId)?.mimeType : undefined
    const source = outbound && stat.mediaSourceId ? report.get(stat.mediaSourceId) : undefined
    const remote = outbound && stat.remoteId ? report.get(stat.remoteId) : undefined
    const counter: Counter = {
      bytes: outbound ? stat.bytesSent : stat.bytesReceived,
      time: stat.timestamp,
      frames: outbound ? stat.framesEncoded : stat.framesDecoded,
      lost: outbound ? remote?.packetsLost : stat.packetsLost,
      packets: outbound ? stat.packetsSent : stat.packetsReceived,
      dropped: !outbound && typeof stat.framesDropped === 'number' ? stat.framesDropped : undefined,
    }
    const prior = previous.get(stat.id)
    current.set(stat.id, counter)
    const frameDelta = counter.frames !== undefined && prior?.frames !== undefined ? counter.frames - prior.frames : -1
    const elapsed = prior ? counter.time - prior.time : 0
    const reason = stat.qualityLimitationReason
    // Loss alone cannot establish that bandwidth is the limiting factor.
    const limitation = reason === 'cpu' || reason === 'bandwidth' || reason === 'other' ? reason : undefined
    const lost = counter.lost !== undefined && prior?.lost !== undefined ? counter.lost - prior.lost : undefined
    const packets = counter.packets !== undefined && prior?.packets !== undefined ? counter.packets - prior.packets : undefined
    const receivedTotal = lost !== undefined && packets !== undefined ? lost + packets : 0
    const fractionLost = outbound ? remote?.fractionLost : lost !== undefined && lost >= 0 && receivedTotal > 0 ? lost / receivedTotal : undefined
    const droppedDelta = counter.dropped !== undefined && prior?.dropped !== undefined && counter.dropped >= prior.dropped
      ? counter.dropped - prior.dropped
      : undefined
    result.video.push({
      id: stat.id,
      mid: stat.mid,
      direction: outbound ? 'Sent' : 'Received',
      width: stat.frameWidth,
      height: stat.frameHeight,
      fps: stat.framesPerSecond ?? (frameDelta >= 0 && elapsed > 0 ? frameDelta * 1000 / elapsed : undefined),
      mbps: bitrate(counter, prior),
      codec,
      encoder: outbound ? stat.encoderImplementation : undefined,
      capture: source ? { width: source.width, height: source.height, fps: source.framesPerSecond } : undefined,
      packetLossPercent: typeof fractionLost === 'number' && fractionLost >= 0 && fractionLost <= 1 ? fractionLost * 100 : undefined,
      framesDropped: counter.dropped,
      framesDroppedDelta: droppedDelta,
      bytesReceived: !outbound && typeof stat.bytesReceived === 'number' ? stat.bytesReceived : undefined,
      limited: Boolean(limitation),
      limitation,
    })
  })
  previous.clear()
  for (const [id, counter] of current) previous.set(id, counter)
  return result
}
