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
