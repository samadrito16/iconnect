import type { TrackRoles } from '../firebase/signals'

const SCREEN_AUDIO_BITRATE = 128_000

export async function configureScreenAudio(sender: RTCRtpSender) {
  const parameters = sender.getParameters()
  if (!parameters.encodings?.length) return
  for (const encoding of parameters.encodings) {
    encoding.maxBitrate = SCREEN_AUDIO_BITRATE
    encoding.priority = 'high'
  }
  await sender.setParameters(parameters).catch(() => {})
}

// Opus stereo and maxaveragebitrate describe what this side asks to receive.
export function preferScreenAudio(sdp: string, remoteRoles: TrackRoles) {
  if (!Object.values(remoteRoles).includes('screenAudio')) return sdp
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n'
  return sdp.split(/(?=^m=)/m).map(section => {
    if (!section.startsWith('m=audio ')) return section
    const mid = /^a=mid:(\S+)\s*$/m.exec(section)?.[1]
    if (!mid || remoteRoles[mid] !== 'screenAudio') return section
    const opus = /^a=rtpmap:(\d+) opus\/48000\/2\s*$/im.exec(section)?.[1]
    if (!opus) return section

    const lines = section.split(eol)
    const prefix = `a=fmtp:${opus} `
    const index = lines.findIndex(line => line.startsWith(prefix))
    const parameters = index < 0 ? [] : lines[index].slice(prefix.length).split(';')
      .filter(parameter => !/^\s*(stereo|maxaveragebitrate)\s*=/i.test(parameter))
    parameters.push('stereo=1', `maxaveragebitrate=${SCREEN_AUDIO_BITRATE}`)
    const fmtp = prefix + parameters.join(';')
    if (index >= 0) lines[index] = fmtp
    else lines.splice(lines.findIndex(line => line.startsWith(`a=rtpmap:${opus} `)) + 1, 0, fmtp)
    return lines.join(eol)
  }).join('')
}
