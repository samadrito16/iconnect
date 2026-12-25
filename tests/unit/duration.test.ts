import { describe, expect, it } from 'vitest'
import { formatMeetingDuration } from '../../src/call/duration'

describe('formatMeetingDuration', () => {
  it('formats durations under an hour as MM:SS and clamps negatives', () => {
    expect(formatMeetingDuration(-5)).toBe('00:00')
    expect(formatMeetingDuration(0)).toBe('00:00')
    expect(formatMeetingDuration(9)).toBe('00:09')
    expect(formatMeetingDuration(59.9)).toBe('00:59')
    expect(formatMeetingDuration(60)).toBe('01:00')
    expect(formatMeetingDuration(3599)).toBe('59:59')
  })

  it('formats durations of an hour or more as H:MM:SS', () => {
    expect(formatMeetingDuration(3600)).toBe('1:00:00')
    expect(formatMeetingDuration(3665)).toBe('1:01:05')
    expect(formatMeetingDuration(36000)).toBe('10:00:00')
  })
})
