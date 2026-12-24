import { onChildAdded, push, remove, set } from 'firebase/database'
import { validRoom } from '../room'
import type { RoomConnection } from './room'

export const mediaRoles = ['camera', 'mic', 'screen', 'screenAudio'] as const
export type MediaRole = typeof mediaRoles[number]
export type TrackRoles = Partial<Record<string, MediaRole>>
export type Signal =
  | { kind: 'description'; generation: string; description: RTCSessionDescriptionInit; roles: TrackRoles }
  | { kind: 'candidate'; generation: string; candidate: RTCIceCandidateInit }

export function decodeSignal(value: unknown): Signal | undefined {
  if (!value || typeof value !== 'object') return
  const envelope = value as Record<string, unknown>
  if (!validRoom(envelope.generation) || typeof envelope.body !== 'string') return
  try {
    const body = JSON.parse(envelope.body)
    if (envelope.kind === 'description' && body.description &&
        ['offer', 'answer'].includes(body.description.type) &&
        typeof body.description.sdp === 'string' && body.roles && typeof body.roles === 'object') {
      const roles = Object.fromEntries(Object.entries(body.roles).filter(([mid, role]) =>
        /^\d{1,8}$/.test(mid) && mediaRoles.includes(role as MediaRole))) as TrackRoles
      return { kind: envelope.kind, generation: envelope.generation, description: body.description, roles }
    }
    if (envelope.kind === 'candidate' && typeof body.candidate?.candidate === 'string') {
      return { kind: envelope.kind, generation: envelope.generation, candidate: body.candidate }
    }
  } catch {
    // Ignore malformed signaling without interrupting the room.
  }
}

export function pairSignals(room: RoomConnection, local: string, remote: string) {
  return {
    send(message: Signal) {
      const { kind, generation, ...payload } = message
      return set(push(room.at(`signals/${local}/${remote}`)), {
        kind, generation, body: JSON.stringify(payload),
      })
    },
    watch(receive: (message: Signal) => void, failed: (error: Error) => void) {
      return onChildAdded(room.at(`signals/${remote}/${local}`), snapshot => {
        const message = decodeSignal(snapshot.val())
        if (message) receive(message)
        void remove(snapshot.ref).catch(() => {})
      }, failed)
    },
  }
}
