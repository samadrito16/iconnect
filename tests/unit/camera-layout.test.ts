import { expect, it } from 'vitest'
import { cameraLayoutFor } from '../../src/call/cameraLayout'
import type { Publication } from '../../src/webrtc/sfuProtocol'
import { selectSubscriptions } from '../../src/webrtc/sfu'

it('chooses independent layers for two viewers and keeps off-screen audio and shared content', () => {
  const cameras = Array.from({ length: 11 }, (_, index) => `member-${index}`)
  const publications: Publication[] = cameras.flatMap((uid, index) => [
    { id: `cam-${index}`, uid, role: 'camera', rids: ['a', 'b', 'c'] },
    { id: `mic-${index}`, uid, role: 'mic' },
  ])
  publications.push(
    { id: 'screen', uid: cameras[10], role: 'screen' },
    { id: 'screen-audio', uid: cameras[10], role: 'screenAudio' },
  )
  const visible = new Set(cameras.slice(0, 4))
  const left = selectSubscriptions(publications, cameras, cameraLayoutFor(cameras, visible, new Set([cameras[0]]), cameras[2]))
  const right = selectSubscriptions(publications, cameras, cameraLayoutFor(cameras, visible, new Set([cameras[1]]), cameras[2]))
  const layers = (tracks: typeof left) => tracks.filter(track => track.role === 'camera').map(track => track.preferredRid)
  expect(layers(left)).toEqual(['a', 'c', 'b', 'c'])
  expect(layers(right)).toEqual(['c', 'a', 'b', 'c'])
  expect(left.filter(track => track.role === 'mic')).toHaveLength(11)
  expect(left.filter(track => track.role.startsWith('screen')).map(track => track.id)).toEqual(['screen', 'screen-audio'])
  expect(selectSubscriptions(publications, cameras, {}).filter(track => track.role === 'camera')).toEqual([])
})

it('subscribes to older cameras and missing simulcast layers without requesting unsupported RIDs', () => {
  const tracks: Publication[] = [
    { id: 'legacy', uid: 'first', role: 'camera' },
    { id: 'two-layers', uid: 'second', role: 'camera', rids: ['a', 'b'] },
    { id: 'departed', uid: 'left', role: 'mic' },
  ]
  expect(selectSubscriptions(tracks, ['first', 'second'], { first: 'c', second: 'c' })).toEqual([
    tracks[0], { ...tracks[1], preferredRid: 'b' },
  ])
})

it('selects full, gallery (480p), pinned (a/c), and presenting (360p) layers by layout mode', () => {
  const members = Array.from({ length: 11 }, (_, i) => `m-${i}`)
  expect(cameraLayoutFor(members.slice(0, 4), undefined, new Set(), 'm-1', 'full')).toEqual({
    'm-0': 'a', 'm-1': 'a', 'm-2': 'a', 'm-3': 'a',
  })
  expect(cameraLayoutFor(members, undefined, new Set(), 'm-2', 'gallery')).toEqual(
    Object.fromEntries(members.map(uid => [uid, 'b'])),
  )
  // Pinned keeps only pinned at 'a' and all other thumbnails at 'c', ignoring active speaker.
  expect(cameraLayoutFor(members.slice(0, 4), undefined, new Set(['m-1']), 'm-2', 'pinned')).toEqual({
    'm-0': 'c', 'm-1': 'a', 'm-2': 'c', 'm-3': 'c',
  })
  expect(cameraLayoutFor(members.slice(0, 3), undefined, new Set(), 'm-0', 'presenting', 'c')).toEqual({
    'm-0': 'c', 'm-1': 'c', 'm-2': 'c',
  })
  expect(cameraLayoutFor(members.slice(0, 2), undefined, new Set(), 'm-0', 'presenting', 'b')).toEqual({
    'm-0': 'b', 'm-1': 'b',
  })

  const pubs: Publication[] = [
    { id: 'cam-0', uid: 'm-0', role: 'camera', rids: ['a', 'b', 'c'] },
    { id: 'cam-1', uid: 'm-1', role: 'camera', rids: ['a', 'b', 'c'] },
  ]
  expect(selectSubscriptions(pubs, ['m-0', 'm-1'], { 'm-0': 'a', 'm-1': 'a' }, [])).toEqual([
    { ...pubs[0], preferredRid: 'a' },
    { ...pubs[1], preferredRid: 'a' },
  ])
  expect(selectSubscriptions(pubs, ['m-0', 'm-1'], { 'm-0': 'a', 'm-1': 'c' }, ['m-0'])).toEqual([
    { ...pubs[0], preferredRid: 'a', pinned: true },
    { ...pubs[1], preferredRid: 'c' },
  ])
})
