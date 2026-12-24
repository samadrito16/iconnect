export const cameraConstraints: MediaTrackConstraints = {
  width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 60 },
}
export const micConstraints: MediaTrackConstraints = {
  echoCancellation: true, noiseSuppression: true, autoGainControl: true,
}

export function captureInput(kind: 'video' | 'audio', deviceId?: string) {
  const options = kind === 'video' ? cameraConstraints : micConstraints
  return navigator.mediaDevices.getUserMedia({
    [kind]: { ...options, ...(deviceId ? { deviceId: { exact: deviceId } } : {}) },
  })
}

export async function captureScreen() {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
    audio: true,
  })
  const [video] = stream.getVideoTracks()
  if (video && 'contentHint' in video) video.contentHint = 'detail'
  return stream
}

export const stopTracks = (stream?: MediaStream) => stream?.getTracks().forEach(track => track.stop())

export function deviceError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError') return 'Access was declined. Check your browser permissions and try again.'
    if (error.name === 'NotFoundError') return 'The selected device is unavailable.'
    if (error.name === 'NotReadableError') return 'The device may be in use by another app.'
  }
  return 'The browser couldn’t start capture. Check your device and try again.'
}
