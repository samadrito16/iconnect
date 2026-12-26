export const publicationRoles = ['camera', 'mic', 'screen', 'screenAudio'] as const
export type PublicationRole = typeof publicationRoles[number]
export type SfuChannel = 'inputs' | 'screen' | 'receive'
export type Publication = { id: string; uid: string; role: PublicationRole }
export type SfuRequest =
  | { action: 'list' | 'leave' }
  | { action: 'publish'; channel: 'inputs' | 'screen'; connection: string; sdp: string; tracks: { mid: string; role: PublicationRole }[] }
  | { action: 'subscribe'; connection: string; ids: string[] }
  | { action: 'answer'; connection: string; sdp: string }
  | { action: 'ready'; channel: 'inputs' | 'screen'; connection: string }
  | { action: 'close'; channel: SfuChannel; connection: string }

export const rolesForChannel = {
  inputs: ['camera', 'mic'],
  screen: ['screen', 'screenAudio'],
} as const
