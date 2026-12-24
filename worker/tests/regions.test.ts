import { afterEach, expect, it, vi } from 'vitest'
import { createRegionLookup, nearestRegion, requestLocation } from '../src/regions'

const india = { latitude: 19, longitude: 73 }
const regions = [
  { slug: 'eu-central', lat: 49, lon: 8, is_online: true, is_operational: true },
  { slug: 'singapore', lat: 1.3, lon: 103.8, is_online: true, is_operational: true },
  { slug: 'offline', lat: 19, lon: 73, is_online: false, is_operational: true },
  { slug: 'unavailable', lat: 19, lon: 73, is_online: true, is_operational: false },
]
afterEach(() => vi.unstubAllGlobals())

it('selects the nearest operational region across longitudes and ignores invalid entries', () => {
  expect(nearestRegion(india, regions)).toBe('singapore')
  expect(nearestRegion({ latitude: 49, longitude: 8 }, regions)).toBe('eu-central')
  expect(nearestRegion(india, [{ ...regions[0], slug: 'bad/host' }, { ...regions[1], lat: null }])).toBeUndefined()
  expect(nearestRegion(india, null)).toBeUndefined()
})

it('uses only valid Cloudflare request coordinates', () => {
  const request = new Request('https://example.com')
  expect(requestLocation(request)).toBeUndefined()
  Object.defineProperty(request, 'cf', { value: { latitude: '19.1', longitude: '73.2' } })
  expect(requestLocation(request)).toEqual({ latitude: 19.1, longitude: 73.2 })
  expect(requestLocation(Object.assign(new Request('https://example.com'), { cf: { latitude: null, longitude: '' } }))).toBeUndefined()
})

it('caches eligible regions and falls back to provider routing when lookup fails', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(regions)).mockRejectedValueOnce(new Error('offline'))
  vi.stubGlobal('fetch', fetch)
  const lookup = createRegionLookup()
  expect(await lookup('token', india)).toEqual({ status: 'preferred', region: 'singapore' })
  expect(await lookup('token', { latitude: 49, longitude: 8 })).toEqual({ status: 'preferred', region: 'eu-central' })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0]).toMatchObject([
    'https://turnix.io/api/v1/regions?for_org=1', { headers: { Authorization: 'Bearer token' } },
  ])
  const failedLookup = createRegionLookup()
  expect(await failedLookup('token', india)).toEqual({ status: 'lookup-unavailable' })
})
