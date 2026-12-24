import { describe, expect, it } from 'vitest'
import { candidateKind, candidateKindFromLine, IceDiagnostics, iceDiagnosticLines, turnixRegion } from '../../src/webrtc/iceDiagnostics'

describe('ICE diagnostics', () => {
  it('reports only a public Turnix region, without credentials or arbitrary hosts', () => {
    expect(turnixRegion([{ urls: ['stun:stun.turnix.io:3478', 'turns:eu-central.turnix.io:443?transport=tcp'],
      username: 'private', credential: 'secret' }])).toBe('eu-central')
    expect(turnixRegion([{ urls: 'turn:192.168.1.5:3478' }, { urls: 'turn:private.example:3478' }])).toBeUndefined()
  })
  it('classifies candidates without retaining their addresses', () => {
    expect(candidateKindFromLine('candidate:1 1 udp 123 192.168.1.5 1234 typ host')).toBe('host')
    expect(candidateKindFromLine('candidate:2 1 udp 123 secret.local 1234 typ srflx')).toBe('srflx')
    expect(candidateKindFromLine('invalid')).toBe('unknown')
    expect(candidateKind('192.168.1.5')).toBe('unknown')
  })

  it('reports observed failed direct types and selected relay without addresses or IDs', () => {
    const ice = new IceDiagnostics()
    ice.record('gathered', 'host')
    ice.record('received', 'srflx')
    ice.record('rejected', 'srflx')
    ice.error('Add candidate OperationError')
    ice.error('secret.example/credential')
    ice.restart()
    const stats = new Map<string, object>([
      ['private-local', { id: 'private-local', type: 'local-candidate', candidateType: 'host', protocol: 'udp', address: '192.168.1.5' }],
      ['private-remote', { id: 'private-remote', type: 'remote-candidate', candidateType: 'srflx', address: '203.0.113.5' }],
      ['private-relay', { id: 'private-relay', type: 'local-candidate', candidateType: 'relay' }],
      ['private-failed', { id: 'private-failed', type: 'candidate-pair', localCandidateId: 'private-local', remoteCandidateId: 'private-remote', state: 'failed' }],
      ['private-selected', { id: 'private-selected', type: 'candidate-pair', localCandidateId: 'private-relay', remoteCandidateId: 'private-remote', state: 'succeeded', requestsSent: 7, responsesReceived: 5 }],
      ['transport', { id: 'transport', type: 'transport', selectedCandidatePairId: 'private-selected' }],
    ])
    const pc = { iceGatheringState: 'complete', iceConnectionState: 'connected', signalingState: 'stable' } as const
    const snapshot = ice.snapshot(pc, stats as RTCStatsReport)
    expect(snapshot.selected).toMatchObject({ local: 'relay', remote: 'srflx', state: 'succeeded' })
    expect(snapshot.failedDirectTypes).toEqual([{ local: 'host', remote: 'srflx', protocol: 'udp', count: 1 }])
    expect(ice.snapshot(pc, new Map() as RTCStatsReport).observedDirectFailed).toBe(1)
    const report = iceDiagnosticLines(snapshot).join('\n')
    expect(report).toContain('host / srflx / udp=1')
    expect(report).toContain('ICE candidates rejected: srflx=1')
    expect(report).toContain('Add candidate OperationError=1')
    expect(report).not.toMatch(/private-|192\.168|203\.0|secret\.example/)
  })
})
