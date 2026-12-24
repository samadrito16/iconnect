import { afterEach, describe, expect, it, vi } from 'vitest'

const { roomMocks } = vi.hoisted(() => ({
  roomMocks: {
    join: vi.fn(async () => 'u1'),
    claimPresenter: vi.fn(async () => ({ uid: 'u1', seat: 'seat1' })),
    releasePresenter: vi.fn(async () => {}),
    watch: vi.fn(() => () => {}),
    updateMedia: vi.fn(async () => {}),
    leave: vi.fn(async () => {}),
  },
}))

vi.mock('../../src/firebase/room', () => ({
  PresenterBusy: class PresenterBusy extends Error {},
  RoomFull: class RoomFull extends Error {},
  RoomConnection: class MockRoomConnection {
    seat = 'seat1'
    constructor(readonly roomId: string) {}
    join = roomMocks.join
    claimPresenter = roomMocks.claimPresenter
    releasePresenter = roomMocks.releasePresenter
    watch = roomMocks.watch
    updateMedia = roomMocks.updateMedia
    leave = roomMocks.leave
  },
}))

import { CallSession } from '../../src/call/session'

function makeTrack(kind: 'video' | 'audio', enabled = true): MediaStreamTrack {
  const track = {
    kind,
    enabled,
    readyState: 'live' as MediaStreamTrackState,
    contentHint: '',
    onended: null,
    stop() { track.readyState = 'ended' },
  }
  return track as unknown as MediaStreamTrack
}

function makeStream(tracks: MediaStreamTrack[]): MediaStream {
  const list = [...tracks]
  return {
    getTracks: () => [...list],
    getVideoTracks: () => list.filter(t => t.kind === 'video'),
    getAudioTracks: () => list.filter(t => t.kind === 'audio'),
    addTrack: (track: MediaStreamTrack) => { list.push(track) },
  } as unknown as MediaStream
}

describe('CallSession screen-share audio and mic defaults', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('auto-captures microphone alongside shared screen audio unless explicitly muted', async () => {
    const micTrack = makeTrack('audio')
    const screenVideo = makeTrack('video')
    const screenAudio = makeTrack('audio')
    const getUserMedia = vi.fn(async () => makeStream([micTrack]))
    const getDisplayMedia = vi.fn(async () => makeStream([screenVideo, screenAudio]))

    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
    vi.stubGlobal('navigator', { onLine: true, mediaDevices: { getUserMedia, getDisplayMedia } })

    const local = makeStream([])
    let latestView: { notice?: string } = {}
    const session = new CallSession('room1', 'Host', local, view => { latestView = view })
    await session.connect()
    await session.share()

    expect(getDisplayMedia).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    expect(local.getAudioTracks()).toEqual([micTrack])
    expect(micTrack.enabled).toBe(true)
    expect(latestView.notice).toBeUndefined()

    // Explicitly muting mic keeps it muted on subsequent screen shares.
    await session.toggle('audio')
    expect(micTrack.enabled).toBe(false)
    await session.stopSharing()
    await session.share()
    expect(micTrack.enabled).toBe(false)
    expect(getUserMedia).toHaveBeenCalledTimes(1)
    session.close()
  })
})
