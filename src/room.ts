export const MAX_SEATS = 12
export const seats = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] as const
export type Seat = (typeof seats)[number]
export type Member = { uid: string; name: string; camera: boolean; mic: boolean; mediaTransport?: 'sfu' }
export type Roster = Partial<Record<Seat, Member>>
export type Presenter = { uid: string; seat: Seat; shareId: string }

export const validRoom = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)

export const validTeamCode = (code: unknown): code is string =>
  typeof code === 'string' && /^[0-9]{4}$/.test(code)

export function newTeamCode() {
  const value = crypto.getRandomValues(new Uint16Array(1))[0] % 10_000
  return value.toString().padStart(4, '0')
}

export const desktopInvite = (room: string) => `iconnect://join?room=${room}`

export function roomFromInvite(input: string) {
  if (validRoom(input)) return input
  try {
    const url = new URL(input, location.href)
    const room = url.searchParams.get('room')
    if (!validRoom(room)) return undefined
    if (url.protocol === 'https:' || url.protocol === 'http:') return room
    if (url.protocol === 'iconnect:' && url.host === 'join' &&
        (!url.pathname || url.pathname === '/') && !url.username && !url.password && !url.hash &&
        url.searchParams.size === 1) return room
  } catch {
    return undefined
  }
}

export function newRoom() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}
