export const TILE_COLORS = ['sky', 'mint', 'lavender', 'rose', 'butter', 'peach'] as const
export type TileColor = (typeof TILE_COLORS)[number]

function hashUid(uid: string) {
  let hash = 2166136261
  for (let i = 0; i < uid.length; i++) {
    hash ^= uid.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/** Assign each participant a deterministic pastel color, avoiding duplicates within a call. */
export function assignTileColors(uids: readonly string[]): Record<string, TileColor> {
  const used = new Set<number>()
  const assigned: Record<string, TileColor> = {}
  for (const uid of uids) {
    if (!uid || uid in assigned) continue
    const start = hashUid(uid) % TILE_COLORS.length
    let index = start
    while (used.has(index) && used.size < TILE_COLORS.length) {
      index = (index + 1) % TILE_COLORS.length
    }
    used.add(index)
    assigned[uid] = TILE_COLORS[index]
  }
  return assigned
}
import { seats, type Roster } from '../room'


export function roomTileColors(roster: Roster, localUid: string) {
  const uids = seats.flatMap(seat => roster[seat]?.uid ?? [])
  if (localUid && !uids.includes(localUid)) uids.unshift(localUid)
  return assignTileColors(uids)
}
