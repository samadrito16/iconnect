export type GeoPoint = { latitude: number; longitude: number }
type Region = GeoPoint & { slug: string }
export type RegionChoice = {
  status: 'preferred' | 'no-location' | 'lookup-unavailable' | 'no-eligible-region' | 'provider-fallback'
  region?: string
}

function coordinate(value: unknown, limit: number) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return
  const number = Number(value)
  return Number.isFinite(number) && Math.abs(number) <= limit ? number : undefined
}

export function requestLocation(request: Request): GeoPoint | undefined {
  const cf = (request as Request & { cf?: { latitude?: unknown; longitude?: unknown } }).cf
  const latitude = coordinate(cf?.latitude, 90)
  const longitude = coordinate(cf?.longitude, 180)
  if (latitude !== undefined && longitude !== undefined) return { latitude, longitude }
}

export function nearestRegion(location: GeoPoint, data: unknown) {
  if (!Array.isArray(data)) return
  const radians = (degrees: number) => degrees * Math.PI / 180
  const distance = ({ latitude, longitude }: GeoPoint) => {
    const lat = radians(latitude - location.latitude)
    const lon = radians(longitude - location.longitude)
    return Math.sin(lat / 2) ** 2 + Math.cos(radians(location.latitude)) *
      Math.cos(radians(latitude)) * Math.sin(lon / 2) ** 2
  }
  const regions: Region[] = []
  for (const item of data.slice(0, 100)) {
    if (!item || typeof item !== 'object' || item.is_online !== true || item.is_operational !== true ||
        typeof item.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug) || item.slug.length > 32) continue
    const latitude = coordinate(item.lat, 90)
    const longitude = coordinate(item.lon, 180)
    if (latitude !== undefined && longitude !== undefined) regions.push({ slug: item.slug, latitude, longitude })
  }
  return regions.sort((a, b) => distance(a) - distance(b))[0]?.slug
}

// Only request regions available to this organization. If lookup fails, leave
// Turnix's existing client-IP routing in place.
export function createRegionLookup() {
  let cached: { data?: unknown; expires: number } | undefined
  return async (token: string, location: GeoPoint): Promise<RegionChoice> => {
    if (!cached || cached.expires <= Date.now()) {
      try {
        const response = await fetch('https://turnix.io/api/v1/regions?for_org=1', {
          headers: { Authorization: `Bearer ${token}` },
          redirect: 'manual', signal: AbortSignal.timeout(1500),
        })
        if (!response.ok) throw new Error('Region lookup unavailable')
        const data: unknown = await response.json()
        if (!Array.isArray(data)) throw new Error('Invalid region list')
        cached = { data, expires: Date.now() + 300_000 }
      } catch {
        cached = { expires: Date.now() + 30_000 }
      }
    }
    if (!cached?.data) return { status: 'lookup-unavailable' }
    const region = nearestRegion(location, cached.data)
    return region ? { status: 'preferred', region } : { status: 'no-eligible-region' }
  }
}

export const preferredTurnixRegion = createRegionLookup()
