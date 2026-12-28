import { describe, expect, it } from 'vitest'
import { CAMERA_BACKGROUND_IDS, CAMERA_BACKGROUNDS, findCameraBackground } from '../../src/media/backgrounds'
import { computeCoverScale, computeOutputSize } from '../../src/media/backgroundProcessor'
import { DEFAULT_SETTINGS, sanitizeSettings } from '../../src/settings'

describe('camera backgrounds', () => {
  it('registers all 17 studio backgrounds with unique IDs, labels, and assets', () => {
    expect(CAMERA_BACKGROUNDS).toHaveLength(17)
    expect(CAMERA_BACKGROUND_IDS).toHaveLength(18)
    expect(CAMERA_BACKGROUND_IDS[0]).toBe('none')
    expect(new Set(CAMERA_BACKGROUNDS.map(bg => bg.id)).size).toBe(17)
    expect(new Set(CAMERA_BACKGROUNDS.map(bg => bg.label)).size).toBe(17)
    for (const bg of CAMERA_BACKGROUNDS) {
      expect(bg.src).toBeTruthy()
      expect(bg.thumbSrc).toBeTruthy()
      expect(findCameraBackground(bg.id)).toEqual(bg)
    }
    expect(findCameraBackground('none')).toBeUndefined()
  })

  it('sanitizes cameraBackground settings safely', () => {
    expect(DEFAULT_SETTINGS.cameraBackground).toBe('none')
    expect(sanitizeSettings({ cameraBackground: 'emerald-desk' }).cameraBackground).toBe('emerald-desk')
    expect(sanitizeSettings({ cameraBackground: 'warm-walnut-desk' }).cameraBackground).toBe('warm-walnut-desk')
    expect(sanitizeSettings({ cameraBackground: 'nonexistent-bg' }).cameraBackground).toBe('none')
    expect(sanitizeSettings({ cameraBackground: 123 }).cameraBackground).toBe('none')
  })

  it('computes output dimensions capped to cameraResolution without upscaling', () => {
    expect(computeOutputSize(1920, 1080, '1080p')).toEqual({ width: 1920, height: 1080 })
    expect(computeOutputSize(1920, 1080, '720p')).toEqual({ width: 1280, height: 720 })
    expect(computeOutputSize(1920, 1080, '480p')).toEqual({ width: 854, height: 480 })
    expect(computeOutputSize(1280, 720, '1080p')).toEqual({ width: 1280, height: 720 })
    expect(computeOutputSize(720, 1280, '720p')).toEqual({ width: 406, height: 720 })
  })

  it('computes cover-crop UV scales without aspect distortion', () => {
    expect(computeCoverScale(1920, 1080, 1920, 1080)).toEqual([1, 1])
    // Wider image than canvas crops horizontally (scaleX < 1, scaleY = 1)
    const [wideX, wideY] = computeCoverScale(1280, 960, 1920, 1080)
    expect(wideX).toBeCloseTo((1280 / 960) / (1920 / 1080), 5)
    expect(wideY).toBe(1)
    // Taller image than canvas crops vertically (scaleX = 1, scaleY < 1)
    const [tallX, tallY] = computeCoverScale(1920, 1080, 1080, 1080)
    expect(tallX).toBe(1)
    expect(tallY).toBeCloseTo(1 / (1920 / 1080), 5)
  })
})
