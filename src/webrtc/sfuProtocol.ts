export const publicationRoles = ['camera', 'mic', 'screen', 'screenAudio'] as const
export type PublicationRole = typeof publicationRoles[number]
export type SfuChannel = 'inputs' | 'screen' | 'receive'
export const publicationsChanged = 'The available tracks have changed'
// Cloudflare's alphabetical preference order runs from highest to lowest quality.
export const cameraRids = ['a', 'b', 'c'] as const
export type CameraRid = typeof cameraRids[number]
export type Publication = { id: string; uid: string; role: PublicationRole; rids?: CameraRid[] }
export type Subscription = Publication & { preferredRid?: CameraRid; pinned?: boolean }
export type CameraLayout = Readonly<Record<string, CameraRid>>
export type CameraDemand = { rid: CameraRid; pinned: boolean }

/** Return the highest-quality CameraRid ('a' > 'b' > 'c') from a list of demanded tiers. */
export function maxCameraRid(rids: readonly (CameraRid | undefined)[]): CameraRid | undefined {
  let bestIndex = Infinity
  for (const rid of rids) {
    if (!rid) continue
    const index = cameraRids.indexOf(rid)
    if (index >= 0 && index < bestIndex) bestIndex = index
  }
  return bestIndex < cameraRids.length ? cameraRids[bestIndex] : undefined
}

export function cameraDemandRank(rid: CameraRid, pinned: boolean): number {
  if (rid === 'a') return pinned ? 0 : 1
  return rid === 'b' ? 2 : 3
}

export type SfuRequest =
  | { action: 'list' | 'leave' }
  | { action: 'publish'; channel: 'inputs' | 'screen'; connection: string; sdp: string; tracks: { mid: string; role: PublicationRole }[] }
  | { action: 'subscribe'; connection: string; ids: string[]; layers?: Record<string, CameraRid>; pinned?: string[] }
  | { action: 'answer'; connection: string; sdp: string }
  | { action: 'ready'; channel: 'inputs' | 'screen'; connection: string }
  | { action: 'close'; channel: SfuChannel; connection: string }

export const rolesForChannel = {
  inputs: ['camera', 'mic'],
  screen: ['screen', 'screenAudio'],
} as const
