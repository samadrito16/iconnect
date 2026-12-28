export const publicationRoles = ['camera', 'mic', 'screen', 'screenAudio'] as const
export type PublicationRole = typeof publicationRoles[number]
export type SfuChannel = 'inputs' | 'screen' | 'receive'
export const publicationsChanged = 'The available tracks have changed'
// Cloudflare's alphabetical preference order runs from highest to lowest quality.
export const cameraRids = ['a', 'b', 'c'] as const
export type CameraRid = typeof cameraRids[number]
export type Publication = { id: string; uid: string; role: PublicationRole; rids?: CameraRid[] }
export type Subscription = Publication & { preferredRid?: CameraRid }
export type CameraLayout = Readonly<Record<string, CameraRid>>

export type SfuRequest =
  | { action: 'list' | 'leave' }
  | { action: 'publish'; channel: 'inputs' | 'screen'; connection: string; sdp: string; tracks: { mid: string; role: PublicationRole }[] }
  | { action: 'subscribe'; connection: string; ids: string[]; layers?: Record<string, CameraRid> }
  | { action: 'answer'; connection: string; sdp: string }
  | { action: 'ready'; channel: 'inputs' | 'screen'; connection: string }
  | { action: 'close'; channel: SfuChannel; connection: string }

export const rolesForChannel = {
  inputs: ['camera', 'mic'],
  screen: ['screen', 'screenAudio'],
} as const
