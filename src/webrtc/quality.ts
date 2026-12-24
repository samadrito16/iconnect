export const MAX_VIDEO_BITRATE = 3_500_000

export type Quality = { level: number; constrained: number; healthy: number }
export const initialQuality = (): Quality => ({ level: 0, constrained: 0, healthy: 0 })

export function nextQuality(previous: Quality, pressure: boolean): Quality {
  const next = { ...previous }
  next.constrained = pressure ? next.constrained + 1 : 0
  next.healthy = pressure ? 0 : next.healthy + 1
  if (next.constrained >= 3 && next.level < 3) return { level: next.level + 1, constrained: 0, healthy: 0 }
  if (next.healthy >= 5 && next.level > 0) return { level: next.level - 1, constrained: 0, healthy: 0 }
  return next
}

const cameraProfiles = [[60, 1], [20, 1], [15, 1.5], [12, 2]]
const screenProfiles = [[30, 1], [15, 1], [8, 1], [8, 1.5]]

export async function tuneSender(sender: RTCRtpSender, level: number, screen: boolean) {
  const parameters = sender.getParameters()
  if (!parameters.encodings?.length) return
  const [maxFramerate, scaleResolutionDownBy] = (screen ? screenProfiles : cameraProfiles)[level]
  for (const encoding of parameters.encodings) {
    encoding.maxBitrate = MAX_VIDEO_BITRATE
    encoding.maxFramerate = maxFramerate
    encoding.scaleResolutionDownBy = scaleResolutionDownBy
  }
  parameters.degradationPreference = 'maintain-resolution'
  try { await sender.setParameters(parameters) }
  catch {
    // Some engines support a bitrate cap even when other controls are unavailable.
    const fallback = sender.getParameters()
    for (const encoding of fallback.encodings ?? []) encoding.maxBitrate = MAX_VIDEO_BITRATE
    if (fallback.encodings?.length) await sender.setParameters(fallback).catch(() => {})
  }
}
