import { describe, expect, it } from 'vitest'
import { createSpeechDetector } from '../../src/media/speaking'

describe('microphone speech activity', () => {
  it('ignores a short spike and stays active through a short pause', () => {
    const detect = createSpeechDetector()
    expect(detect(0.04, 0)).toBe(false)
    expect(detect(0, 60)).toBe(false)
    expect(detect(0.04, 120)).toBe(false)
    expect(detect(0.04, 180)).toBe(true)
    expect(detect(0.014, 240)).toBe(true)
    expect(detect(0, 480)).toBe(true)
    expect(detect(0, 540)).toBe(false)
  })

  it('clears immediately when the microphone goes away and restarts independently', () => {
    const alex = createSpeechDetector()
    const bryn = createSpeechDetector()
    expect(alex(0.04, 0)).toBe(false)
    expect(alex(0.04, 60)).toBe(true)
    expect(bryn(0, 60)).toBe(false)
    expect(bryn(0.04, 120)).toBe(false)
    expect(bryn(0.04, 180)).toBe(true)
    expect(alex(undefined, 180)).toBe(false)
    expect(bryn(0.04, 240)).toBe(true)
    expect(alex(0.04, 240)).toBe(false)
    expect(alex(0.04, 300)).toBe(true)
  })
})
