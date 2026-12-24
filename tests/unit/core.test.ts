import { describe, expect, it } from 'vitest'
import { decodeSignal } from '../../src/firebase/signals'
import { newRoom, validRoom } from '../../src/room'
import { initialQuality, nextQuality } from '../../src/webrtc/quality'
import { bitrate, readStats } from '../../src/webrtc/stats'

describe('room IDs', () => {
  it('creates valid, distinct invite IDs and rejects path characters', () => {
    const first = newRoom()
    expect(validRoom(first)).toBe(true)
    expect(newRoom()).not.toBe(first)
    expect(validRoom(`${first}/`)).toBe(false)
  })
})

describe('signaling envelopes', () => {
  it('rejects malformed envelopes and filters unsupported media role names', () => {
    const generation = newRoom()
    expect(decodeSignal({ kind: 'candidate', generation, body: 'x' })).toBeUndefined()
    expect(decodeSignal({ kind: 'description', generation, body: JSON.stringify({
      description: { type: 'offer', sdp: 'v=0' },
      roles: { 0: 'screen', invalid: 'mic', 1: 'unknown' },
    }) })).toMatchObject({ roles: { 0: 'screen' } })
  })
})

it('requires sustained pressure and recovers more slowly', () => {
  let quality = initialQuality()
  for (let i = 0; i < 2; i++) quality = nextQuality(quality, true)
  expect(quality.level).toBe(0)
  quality = nextQuality(quality, true)
  expect(quality.level).toBe(1)
  for (let i = 0; i < 4; i++) quality = nextQuality(quality, false)
  expect(quality.level).toBe(1)
  expect(nextQuality(quality, false).level).toBe(0)
})

it('derives bitrate from counters and leaves missing metrics unavailable', () => {
  expect(bitrate({ bytes: 126_000, time: 2000 }, { bytes: 1000, time: 1000 })).toBe(1)
  expect(bitrate({ bytes: 10, time: 2000 }, { bytes: 150, time: 1000 })).toBeUndefined()
  const report = new Map([
    ['transport', { type: 'transport', selectedCandidatePairId: 'pair' }],
    ['pair', { currentRoundTripTime: .046, localCandidateId: 'local' }],
    ['local', { candidateType: 'relay' }],
  ]) as RTCStatsReport
  expect(readStats(report, new Map())).toEqual({ rtt: 46, route: 'Relay', video: [] })
})
