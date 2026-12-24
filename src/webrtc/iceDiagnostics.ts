import type { TurnRouting } from './ice'

type CandidateKind = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown'
type CandidateCounts = Record<CandidateKind, number>
type PairState = 'frozen' | 'waiting' | 'in-progress' | 'failed' | 'succeeded' | 'unknown'
type PairCounts = Record<PairState, number>
type CandidateStage = 'gathered' | 'signaled' | 'received' | 'applied' | 'rejected' | 'ignored' | 'unrouted' | 'sendFailed'
type Protocol = 'udp' | 'tcp' | 'unknown'
const protocol = (value: unknown): Protocol => value === 'udp' || value === 'tcp' ? value : 'unknown'

const kinds = new Set<string>(['host', 'srflx', 'prflx', 'relay'])
const states = new Set<string>(['frozen', 'waiting', 'in-progress', 'failed', 'succeeded'])
const emptyCandidates = (): CandidateCounts => ({ host: 0, srflx: 0, prflx: 0, relay: 0, unknown: 0 })
const emptyPairs = (): PairCounts => ({ frozen: 0, waiting: 0, 'in-progress': 0, failed: 0, succeeded: 0, unknown: 0 })

export function candidateKind(value?: string | null): CandidateKind {
  return value && kinds.has(value) ? value as CandidateKind : 'unknown'
}

export function candidateKindFromLine(candidate?: string | null): CandidateKind {
  return candidateKind(candidate?.match(/(?:^|\s)typ\s+(\w+)/i)?.[1]?.toLowerCase())
}

export function turnixRegion(servers: RTCIceServer[]) {
  for (const server of servers) {
    for (const url of Array.isArray(server.urls) ? server.urls : [server.urls]) {
      const region = /^turns?:([a-z0-9-]{1,32})\.turnix\.io(?::\d+)?(?:\?|$)/i.exec(url)?.[1]
      if (region) return region.toLowerCase()
    }
  }
}

export type IceSnapshot = {
  gathering: string; connection: string; signaling: string
  turn?: 'not configured' | 'waiting for direct connection' | 'enabled' | 'unavailable'
  turnRegion?: string
  turnRouting?: TurnRouting
  candidates: Record<CandidateStage, CandidateCounts>
  localStats: CandidateCounts; remoteStats: CandidateCounts
  directPairs: PairCounts; relayPairs: PairCounts
  observedDirectFailed: number; observedDirectSucceeded: number
  failedDirectTypes: Array<{ local: CandidateKind; remote: CandidateKind; protocol: Protocol; count: number }>
  selected?: { local: CandidateKind; remote: CandidateKind; state: PairState; requestsSent?: number; responsesReceived?: number }
  errors: Array<{ category: string; count: number }>
  restarts: number
}

// Only aggregate types, states and error categories leave this class. SDP, addresses,
// candidate IDs, server URLs and credentials are never included in a snapshot.
export class IceDiagnostics {
  private candidates: IceSnapshot['candidates'] = {
    gathered: emptyCandidates(), signaled: emptyCandidates(), received: emptyCandidates(), applied: emptyCandidates(),
    rejected: emptyCandidates(), ignored: emptyCandidates(), unrouted: emptyCandidates(), sendFailed: emptyCandidates(),
  }
  private errors = new Map<string, number>()
  private directFailed = new Set<string>()
  private directSucceeded = new Set<string>()
  private failedDirectTypes = new Map<string, { local: CandidateKind; remote: CandidateKind; protocol: Protocol; ids: Set<string> }>()
  private restarts = 0

  record(stage: CandidateStage, kind: CandidateKind) { this.candidates[stage][kind] += 1 }

  error(category: string) {
    const safe = /^[a-zA-Z0-9 -]{1,64}$/.test(category) ? category : 'Other error'
    if (this.errors.has(safe) || this.errors.size < 20) this.errors.set(safe, (this.errors.get(safe) ?? 0) + 1)
  }

  restart() { this.restarts += 1 }

  snapshot(pc: Pick<RTCPeerConnection, 'iceGatheringState' | 'iceConnectionState' | 'signalingState'>, report: RTCStatsReport): IceSnapshot {
    const localStats = emptyCandidates()
    const remoteStats = emptyCandidates()
    const directPairs = emptyPairs()
    const relayPairs = emptyPairs()
    let selected: IceSnapshot['selected']
    const selectedIds = new Set<string>()
    report.forEach(stat => {
      if (stat.type === 'transport' && typeof stat.selectedCandidatePairId === 'string') selectedIds.add(stat.selectedCandidatePairId)
      if (stat.type === 'local-candidate') localStats[candidateKind(stat.candidateType)] += 1
      if (stat.type === 'remote-candidate') remoteStats[candidateKind(stat.candidateType)] += 1
    })
    report.forEach(stat => {
      if (stat.type !== 'candidate-pair') return
      const localStat = report.get(stat.localCandidateId)
      const local = candidateKind(localStat?.candidateType)
      const remote = candidateKind(report.get(stat.remoteCandidateId)?.candidateType)
      const state: PairState = states.has(stat.state) ? stat.state as PairState : 'unknown'
      const relay = local === 'relay' || remote === 'relay'
      const direct = !relay && local !== 'unknown' && remote !== 'unknown'
      if (relay || direct) (relay ? relayPairs : directPairs)[state] += 1
      if (direct && state === 'failed' && this.directFailed.size < 256) {
        this.directFailed.add(stat.id)
        const transport = protocol(localStat?.protocol)
        const key = `${local}/${remote}/${transport}`
        const group = this.failedDirectTypes.get(key) ?? { local, remote, protocol: transport, ids: new Set<string>() }
        group.ids.add(stat.id)
        this.failedDirectTypes.set(key, group)
      }
      if (direct && state === 'succeeded' && this.directSucceeded.size < 256) this.directSucceeded.add(stat.id)
      if (selectedIds.has(stat.id)) selected = {
        local, remote, state,
        requestsSent: typeof stat.requestsSent === 'number' ? stat.requestsSent : undefined,
        responsesReceived: typeof stat.responsesReceived === 'number' ? stat.responsesReceived : undefined,
      }
    })
    return {
      gathering: pc.iceGatheringState, connection: pc.iceConnectionState, signaling: pc.signalingState,
      candidates: structuredClone(this.candidates), localStats, remoteStats, directPairs, relayPairs, selected,
      observedDirectFailed: this.directFailed.size, observedDirectSucceeded: this.directSucceeded.size,
      failedDirectTypes: [...this.failedDirectTypes.values()].map(({ local, remote, protocol, ids }) => ({ local, remote, protocol, count: ids.size })),
      errors: [...this.errors].map(([category, count]) => ({ category, count })), restarts: this.restarts,
    }
  }
}

export function iceDiagnosticLines(ice: IceSnapshot) {
  const counts = (values: Record<string, number>) => Object.entries(values).filter(([, n]) => n > 0)
    .map(([key, n]) => `${key}=${n}`).join(', ') || 'none reported'
  const lines = [
    `ICE states: gathering=${ice.gathering}, connection=${ice.connection}, signaling=${ice.signaling}; restarts=${ice.restarts}`,
    `Selected ICE pair: ${ice.selected ? `${ice.selected.local} / ${ice.selected.remote}, ${ice.selected.state}` : 'unavailable'}`,
  ]
  if (ice.turn) lines.push(`ICE TURN: ${ice.turn}`)
  if (ice.turnRegion) lines.push(`Configured Turnix region: ${ice.turnRegion}`)
  if (ice.turnRouting) lines.push(`TURN routing: ${ice.turnRouting.status}${ice.turnRouting.region ? ` (${ice.turnRouting.region})` : ''}`)
  if (ice.selected) lines.push(`ICE selected checks: requests=${ice.selected.requestsSent ?? 'unavailable'}, responses=${ice.selected.responsesReceived ?? 'unavailable'}`)
  for (const [stage, values] of Object.entries(ice.candidates)) lines.push(`ICE candidates ${stage}: ${counts(values)}`)
  lines.push(`ICE stats local: ${counts(ice.localStats)}`, `ICE stats remote: ${counts(ice.remoteStats)}`)
  lines.push(`ICE direct pairs: ${counts(ice.directPairs)}`, `ICE relay pairs: ${counts(ice.relayPairs)}`)
  lines.push(`ICE direct pairs observed: failed=${ice.observedDirectFailed}, succeeded=${ice.observedDirectSucceeded}`)
  lines.push(`ICE failed direct types (local / remote, protocol): ${ice.failedDirectTypes.map(({ local, remote, protocol, count }) => `${local} / ${remote} / ${protocol}=${count}`).join(', ') || 'none reported'}`)
  lines.push(`ICE errors: ${ice.errors.map(({ category, count }) => `${category}=${count}`).join(', ') || 'none recorded'}`)
  lines.push('ICE stats are browser-reported and may omit unsuccessful checks.')
  return lines
}
