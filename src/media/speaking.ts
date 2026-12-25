import { useCallback, useEffect, useRef, useState } from 'react'

export function useCallAudioContext() {
  const context = useRef<AudioContext | null>(null)

  useEffect(() => {
    // Retry from a user gesture if the browser suspended the context.
    function resume() {
      const audio = context.current
      if (audio?.state === 'suspended' || audio?.state === 'interrupted') {
        void audio.resume().catch(() => {})
      }
    }

    window.addEventListener('click', resume, true)
    window.addEventListener('keydown', resume, true)
    return () => {
      window.removeEventListener('click', resume, true)
      window.removeEventListener('keydown', resume, true)
      const audio = context.current
      context.current = null
      if (audio) void audio.close().catch(() => {})
    }
  }, [])

  return useCallback(() => {
    if (!context.current) context.current = new AudioContext()
    return context.current
  }, [])
}

const sampleIntervalMs = 60
const releaseMs = 300
const startLevel = 0.018
const sustainLevel = 0.012

export function createSpeechDetector() {
  let speaking = false
  let consecutiveLoudSamples = 0
  let lastAudibleAt = 0

  return (level: number | undefined, now: number) => {
    if (level === undefined) {
      speaking = false
      consecutiveLoudSamples = 0
    } else if (level >= (speaking ? sustainLevel : startLevel)) {
      lastAudibleAt = now
      if (!speaking && ++consecutiveLoudSamples >= 2) speaking = true
    } else {
      consecutiveLoudSamples = 0
      if (now - lastAudibleAt >= releaseMs) speaking = false
    }
    return speaking
  }
}

export function useSpeaking(track: MediaStreamTrack | undefined, getAudioContext: () => AudioContext) {
  const [speakingTrack, setSpeakingTrack] = useState<MediaStreamTrack>()

  useEffect(() => {
    setSpeakingTrack(undefined)
    if (!track || track.readyState === 'ended') return

    let source: MediaStreamAudioSourceNode
    let analyser: AnalyserNode
    try {
      const context = getAudioContext()
      analyser = context.createAnalyser()
      analyser.fftSize = 1024
      source = context.createMediaStreamSource(new MediaStream([track]))
      source.connect(analyser)
    } catch {
      // The call and media playback still work if audio analysis is unavailable.
      return
    }

    const samples = new Float32Array(analyser.fftSize)
    const detectSpeech = createSpeechDetector()
    let speaking = false

    function publish(level?: number) {
      const next = detectSpeech(level, performance.now())
      if (speaking !== next) {
        speaking = next
        setSpeakingTrack(next ? track : undefined)
      }
    }
    const clear = () => publish()

    const timer = window.setInterval(() => {
      if (track.muted || !track.enabled || track.readyState !== 'live' || analyser.context.state !== 'running') {
        clear()
        return
      }

      analyser.getFloatTimeDomainData(samples)
      let sumOfSquares = 0
      for (const sample of samples) sumOfSquares += sample * sample
      publish(Math.sqrt(sumOfSquares / samples.length))
    }, sampleIntervalMs)

    track.addEventListener('mute', clear)
    track.addEventListener('ended', clear)
    return () => {
      window.clearInterval(timer)
      track.removeEventListener('mute', clear)
      track.removeEventListener('ended', clear)
      source.disconnect()
    }
  }, [track, getAudioContext])

  return track !== undefined && speakingTrack === track
}
