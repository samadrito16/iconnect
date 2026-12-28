import type { CameraLayout } from '../webrtc/sfuProtocol'

export function cameraLayoutFor(
  cameras: readonly string[],
  visible: ReadonlySet<string> | undefined,
  prominent: ReadonlySet<string>,
  speaker: string | undefined,
): CameraLayout {
  return Object.fromEntries(cameras.flatMap(uid => {
    if (visible && !visible.has(uid)) return []
    return [[uid, prominent.has(uid) ? 'a' : uid === speaker ? 'b' : 'c']]
  }))
}
