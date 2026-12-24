export const seats = ['1', '2', '3', '4'] as const
export type Seat = (typeof seats)[number]
export type Member = { uid: string; name: string; camera: boolean; mic: boolean }
export type Roster = Partial<Record<Seat, Member>>
export type Presenter = { uid: string; seat: Seat; shareId: string }

export const validRoom = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)

export function newRoom() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}
