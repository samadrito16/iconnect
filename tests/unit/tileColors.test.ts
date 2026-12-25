import { describe, expect, it } from 'vitest'
import { assignTileColors, TILE_COLORS } from '../../src/media/tileColors'

describe('assignTileColors', () => {
  it('assigns a unique pastel color to every participant even on hash collisions', () => {
    const ids = ['user-1', 'user-2', 'user-3', 'user-4', 'user-5', 'user-6']
    const colors = assignTileColors(ids)
    expect(Object.keys(colors)).toEqual(ids)
    expect(new Set(Object.values(colors)).size).toBe(ids.length)
    for (const color of Object.values(colors)) {
      expect(TILE_COLORS).toContain(color)
    }
  })

  it('is deterministic for identical participant lists and skips empty IDs', () => {
    const first = assignTileColors(['', 'alpha', 'bravo', 'alpha', 'charlie', 'delta'])
    const second = assignTileColors(['alpha', 'bravo', 'charlie', 'delta'])
    expect(first).toEqual(second)
    expect(new Set(Object.values(first)).size).toBe(4)
  })
})
