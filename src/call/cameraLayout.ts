import type { CameraLayout, CameraRid } from '../webrtc/sfuProtocol'

export type CameraLayoutMode = 'full' | 'gallery' | 'pinned' | 'presenting'

export function cameraLayoutFor(
  cameras: readonly string[],
  visible: ReadonlySet<string> | undefined,
  prominent: ReadonlySet<string>,
  speaker: string | undefined,
  mode?: CameraLayoutMode,
  presentingRid: CameraRid = 'c',
): CameraLayout {
  return Object.fromEntries(cameras.flatMap(uid => {
    if (visible && !visible.has(uid)) return []
    if (mode === 'pinned') return [[uid, prominent.has(uid) ? 'a' : 'c']]
    if (mode === 'presenting') return [[uid, presentingRid]]
    if (mode === 'gallery') return [[uid, 'b']]
    if (mode === 'full') return [[uid, 'a']]
    return [[uid, prominent.has(uid) ? 'a' : uid === speaker ? 'b' : 'c']]
  }))
}
