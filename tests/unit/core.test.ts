import { describe, expect, it, vi } from 'vitest'
import { stun } from '../../src/config'
import { withStun } from '../../src/webrtc/ice'
import { decodeSignal } from '../../src/firebase/signals'
import {
  applyTrackConstraints, cameraConstraintsFor, captureScreen, macbookScreenConstraints,
  micConstraintsFor, screenConstraints, screenContentHint, standardScreenConstraints,
} from '../../src/media/devices'
import { newRoom, validRoom } from '../../src/room'
import {
  DEFAULT_SETTINGS, loadSettings, presentingCameraCap, sanitizeSettings, saveSettings, SETTINGS_STORAGE_KEY,
} from '../../src/settings'
import {
  CAMERA_CODECS, codecPreferenceFor, initialScreenFallback, initialScreenRate, MAX_VIDEO_BITRATE,
  MUSIC_AUDIO_BITRATE, nextScreenFallback, orderVideoCodecs, preferVideoCodecs,
  PRESENTING_CAMERA_BITRATE, PRESENTING_CAMERA_FPS, presentingCameraScale,
  nextScreenRate, screenScale, SCREEN_CODECS, tuneSender, VOICE_AUDIO_BITRATE,
} from '../../src/webrtc/quality'
import { bitrate, readStats } from '../../src/webrtc/stats'
import { preferScreenAudio } from '../../src/webrtc/screenAudio'

it('requests stereo and a higher Opus bitrate only on the screen audio MID', () => {
  const audio = (mid: number, fmtp: string) => [
    'm=audio 9 UDP/TLS/RTP/SAVPF 111', `a=mid:${mid}`, 'a=rtpmap:111 opus/48000/2', fmtp, '',
  ].join('\r\n')
  const mic = audio(0, 'a=fmtp:111 minptime=10;useinbandfec=1')
  const screen = audio(1, 'a=fmtp:111 useinbandfec=1;stereo=0;maxaveragebitrate=32000')
  const expected = mic + audio(1, 'a=fmtp:111 useinbandfec=1;stereo=1;maxaveragebitrate=128000')
  const roles = { 0: 'mic', 1: 'screenAudio' } as const
  expect(preferScreenAudio(mic + screen, roles)).toBe(expected)
  expect(preferScreenAudio(expected, roles)).toBe(expected)
})

describe('room IDs', () => {
  it('creates valid, distinct invite IDs and rejects path characters', () => {
    const first = newRoom()
    expect(validRoom(first)).toBe(true)
    expect(newRoom()).not.toBe(first)
    expect(validRoom(`${first}/`)).toBe(false)
  })
})

describe('signaling envelopes', () => {
  it('rejects malformed envelopes and filters unsupported media role names', () => {
    const generation = newRoom()
    expect(decodeSignal({ kind: 'candidate', generation, body: 'x' })).toBeUndefined()
    expect(decodeSignal({ kind: 'description', generation, body: JSON.stringify({
      description: { type: 'offer', sdp: 'v=0' },
      roles: { 0: 'screen', invalid: 'mic', 1: 'unknown' },
    }) })).toMatchObject({ roles: { 0: 'screen' } })
  })
})

it('derives bitrate from counters and leaves missing metrics unavailable', () => {
  expect(bitrate({ bytes: 126_000, time: 2000 }, { bytes: 1000, time: 1000 })).toBe(1)
  expect(bitrate({ bytes: 10, time: 2000 }, { bytes: 150, time: 1000 })).toBeUndefined()
  const report = new Map([
    ['transport', { type: 'transport', selectedCandidatePairId: 'pair' }],
    ['pair', { currentRoundTripTime: .046, availableOutgoingBitrate: 5_500_000, localCandidateId: 'local' }],
    ['local', { candidateType: 'relay' }],
  ]) as RTCStatsReport
  expect(readStats(report, new Map())).toEqual({ rtt: 46, availableMbps: 5.5, route: 'Relay', video: [] })
})

it('reads each video codec and the local outbound encoder', () => {
  const report = new Map<string, object>([
    ['vp8', { type: 'codec', mimeType: 'video/VP8' }],
    ['h264', { type: 'codec', mimeType: 'video/H264' }],
    ['source', { type: 'media-source', width: 1920, height: 1080, framesPerSecond: 60 }],
    ['out', { id: 'out', type: 'outbound-rtp', kind: 'video', codecId: 'vp8', encoderImplementation: 'libvpx', mediaSourceId: 'source' }],
    ['in', { id: 'in', type: 'inbound-rtp', kind: 'video', codecId: 'h264' }],
    ['missing', { id: 'missing', type: 'outbound-rtp', kind: 'video', codecId: 'unknown' }],
  ]) as RTCStatsReport
  const { video } = readStats(report, new Map())
  expect(video).toMatchObject([
    { direction: 'Sent', codec: 'video/VP8', encoder: 'libvpx', capture: { width: 1920, height: 1080, fps: 60 } },
    { direction: 'Received', codec: 'video/H264', encoder: undefined },
    { direction: 'Sent', codec: undefined, encoder: undefined },
  ])
})

describe('screen capture constraints', () => {
  it('uses MacBook 2560x1600 on macOS non-16:9 displays and 2K 2560x1440 otherwise', () => {
    expect(screenConstraints({ platform: 'MacIntel', width: 1512, height: 982 })).toEqual(macbookScreenConstraints)
    expect(screenConstraints({ userAgentPlatform: 'macOS', width: 1470, height: 956 })).toEqual(macbookScreenConstraints)
    expect(screenConstraints({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', width: 1440, height: 900 })).toEqual(macbookScreenConstraints)
    expect(screenConstraints({ platform: 'MacIntel', width: 2560, height: 1440 })).toEqual(standardScreenConstraints)
    expect(screenConstraints({ platform: 'MacIntel', width: 1440, height: 2560 })).toEqual(standardScreenConstraints)
    expect(screenConstraints({ platform: 'Win32', width: 1920, height: 1200 })).toEqual(standardScreenConstraints)
    expect(screenConstraints({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', width: 430, height: 932 })).toEqual(standardScreenConstraints)
    expect(screenConstraints({})).toEqual(standardScreenConstraints)
    expect(standardScreenConstraints).toEqual({ width: { ideal: 2560 }, height: { ideal: 1440 }, frameRate: { ideal: 60, max: 60 } })
    expect(macbookScreenConstraints).toEqual({ width: { ideal: 2560 }, height: { ideal: 1600 }, frameRate: { ideal: 60, max: 60 } })
  })
})

describe('sender quality tuning', () => {
  it('honors explicit 60 fps and lowers auto-FPS only under severe congestion (< 1.5 Mbps)', () => {
    const autoSettings = { ...DEFAULT_SETTINGS, screenFps: 'auto' as const }
    const explicit60 = { ...DEFAULT_SETTINGS, screenFps: 60 as const }
    expect(screenContentHint(explicit60)).toBe('text')
    expect(screenContentHint({ ...explicit60, screenPriority: 'motion' })).toBe('motion')

    // Explicit 60 fps is never throttled down to 30 fps.
    expect(nextScreenRate(initialScreenRate(explicit60), explicit60, 0.5, true).fps).toBe(60)
    expect(nextScreenRate(initialScreenRate(explicit60), explicit60, 4, true).fps).toBe(60)

    // Auto FPS stays 60 at 2+ Mbps, and throttles below 1.5 Mbps after 3 samples.
    let rate = initialScreenRate(autoSettings)
    expect(nextScreenRate(rate, autoSettings, 3.0, true).fps).toBe(60)
    rate = nextScreenRate(rate, autoSettings, 0.1, true)
    expect(rate.fps).toBe(60)
    rate = nextScreenRate(rate, autoSettings, 0.1, true)
    rate = nextScreenRate(rate, autoSettings, 0.1, true)
    expect(rate.fps).toBe(2)
    for (let i = 0; i < 4; i++) rate = nextScreenRate(rate, autoSettings, 2.5, false)
    expect(rate.fps).toBe(2)
    rate = nextScreenRate(rate, autoSettings, 2.5, false)
    expect(rate.fps).toBe(60)
    expect(nextScreenRate(initialScreenRate(autoSettings), autoSettings, undefined, true).fps).toBe(60)
    expect(nextScreenRate(rate, { ...autoSettings, screenPriority: 'motion' }, 0.1, true).fps).toBe(60)
  })

  it('scales fixed screen resolutions on the RTP sender without upscaling', async () => {
    const track = { getSettings: () => ({ width: 2560, height: 1664 }) } as MediaStreamTrack
    expect(screenScale(track, '720p')).toBeCloseTo(1664 / 720)
    expect(screenScale(track, '1080p')).toBeCloseTo(1664 / 1080)
    expect(screenScale(track, 'native')).toBe(1)
    expect(screenScale(track, 'auto')).toBe(1)
    expect(screenScale({ getSettings: () => ({ width: 1470, height: 956 }) } as MediaStreamTrack, '720p')).toBeCloseTo(956 / 720)
    expect(screenScale({ getSettings: () => ({ width: 1470, height: 956 }) } as MediaStreamTrack, '1080p')).toBe(1)

    let params: RTCRtpSendParameters = { encodings: [{}], transactionId: '1', codecs: [], headerExtensions: [], rtcp: {} }
    const sender = {
      track, getParameters: () => structuredClone(params),
      setParameters: async (value: RTCRtpSendParameters) => { params = structuredClone(value) },
    } as unknown as RTCRtpSender
    await tuneSender(sender, 'screen', false, { ...DEFAULT_SETTINGS, screenResolution: '720p', screenFps: 60 })
    expect(params.encodings[0].scaleResolutionDownBy).toBeCloseTo(1664 / 720)
    expect(params.encodings[0].maxFramerate).toBe(60)
    await tuneSender(sender, 'screen', false, { ...DEFAULT_SETTINGS, screenResolution: 'native', screenFps: 60 })
    expect(params.encodings[0].scaleResolutionDownBy).toBe(1)
  })

  it('targets 60 fps for screen sharing and leaves camera resolution adaptive', async () => {
    expect(MAX_VIDEO_BITRATE).toBe(10_000_000)
    const applied: RTCRtpSendParameters[] = []
    const sender = {
      getParameters: () => ({ encodings: [{}], transactionId: '1', codecs: [], headerExtensions: [], rtcp: {} }),
      setParameters: async (params: RTCRtpSendParameters) => { applied.push(structuredClone(params)) },
    } as unknown as RTCRtpSender

    await tuneSender(sender, 'camera')
    await tuneSender(sender, 'screen')
    expect(applied.map(({ encodings, degradationPreference }) => ({ encodings, degradationPreference }))).toEqual([
      { encodings: [{ maxBitrate: 10_000_000 }], degradationPreference: 'balanced' },
      { encodings: [{ maxBitrate: 20_000_000, maxFramerate: 60 }], degradationPreference: 'maintain-resolution' },
    ])
  })

  it('keeps the screen frame-rate target when full parameter tuning fails', async () => {
    let calls = 0
    let finalParams: RTCRtpSendParameters | undefined
    const sender = {
      getParameters: () => ({ encodings: [{}], transactionId: '1', codecs: [], headerExtensions: [], rtcp: {} }),
      setParameters: async (params: RTCRtpSendParameters) => {
        calls += 1
        if (calls === 1) throw new Error('unsupported')
        finalParams = structuredClone(params)
      },
    } as unknown as RTCRtpSender

    await tuneSender(sender, 'screen')
    expect(calls).toBe(2)
    expect(finalParams?.encodings[0].maxBitrate).toBe(20_000_000)
    expect(finalParams?.encodings[0].maxFramerate).toBe(60)
  })

  it('scales cameras to 480p and 1 Mbps at 30 fps while presenting, then restores on stop', async () => {
    expect(presentingCameraScale({ getSettings: () => ({ width: 1920, height: 1080 }) } as MediaStreamTrack)).toBe(2.25)
    expect(presentingCameraScale({ getSettings: () => ({ width: 1280, height: 720 }) } as MediaStreamTrack)).toBe(1.5)
    expect(presentingCameraScale({ getSettings: () => ({ width: 1080, height: 1920 }) } as MediaStreamTrack)).toBe(2.25)
    expect(presentingCameraScale({ getSettings: () => ({ width: 640, height: 480 }) } as MediaStreamTrack)).toBe(1)
    expect(presentingCameraScale({ getSettings: () => ({ width: 320, height: 240 }) } as MediaStreamTrack)).toBe(1)
    expect(presentingCameraScale({ getSettings: () => ({}) } as MediaStreamTrack)).toBe(1)
    expect(presentingCameraScale(undefined)).toBe(1)

    let current: RTCRtpSendParameters = { encodings: [{}], transactionId: '1', codecs: [], headerExtensions: [], rtcp: {} }
    const sender = {
      track: { getSettings: () => ({ width: 1920, height: 1080 }) } as MediaStreamTrack,
      getParameters: () => structuredClone(current),
      setParameters: async (params: RTCRtpSendParameters) => { current = structuredClone(params) },
    } as unknown as RTCRtpSender

    await tuneSender(sender, 'camera', true)
    expect(current.encodings[0]).toEqual({
      maxBitrate: PRESENTING_CAMERA_BITRATE,
      maxFramerate: PRESENTING_CAMERA_FPS,
      scaleResolutionDownBy: 2.25,
    })
    expect(current.degradationPreference).toBe('maintain-resolution')

    await tuneSender(sender, 'camera', false)
    expect(current.encodings[0]).toEqual({ maxBitrate: MAX_VIDEO_BITRATE, scaleResolutionDownBy: 1 })
    expect(current.encodings[0].maxFramerate).toBeUndefined()
    expect(current.degradationPreference).toBe('balanced')

    let screenParams: RTCRtpSendParameters = { encodings: [{}], transactionId: '2', codecs: [], headerExtensions: [], rtcp: {} }
    const screenSender = {
      track: { getSettings: () => ({ width: 2560, height: 1600 }) } as MediaStreamTrack,
      getParameters: () => structuredClone(screenParams),
      setParameters: async (params: RTCRtpSendParameters) => { screenParams = structuredClone(params) },
    } as unknown as RTCRtpSender
    await tuneSender(screenSender, 'screen', true)
    expect(screenParams.encodings[0]).toEqual({ maxBitrate: 20_000_000, maxFramerate: 60 })
    expect(screenParams.degradationPreference).toBe('maintain-resolution')
    await tuneSender(screenSender, 'screen', true, { ...DEFAULT_SETTINGS, screenPriority: 'motion' })
    expect(screenParams.degradationPreference).toBe('maintain-framerate')
    await tuneSender(screenSender, 'screen', true, { ...DEFAULT_SETTINGS, screenFps: 30 })
    expect(screenParams.encodings[0].maxFramerate).toBe(30)
    expect(screenParams.degradationPreference).toBe('maintain-resolution')
  })

  it('caps presenting camera fallback bitrate at 1 Mbps when full tuning fails', async () => {
    let calls = 0
    let finalParams: RTCRtpSendParameters | undefined
    const sender = {
      track: { getSettings: () => ({ width: 1920, height: 1080 }) } as MediaStreamTrack,
      getParameters: () => ({ encodings: [{}], transactionId: '1', codecs: [], headerExtensions: [], rtcp: {} }),
      setParameters: async (params: RTCRtpSendParameters) => {
        calls += 1
        if (calls === 1) throw new Error('unsupported')
        finalParams = structuredClone(params)
      },
    } as unknown as RTCRtpSender

    await tuneSender(sender, 'camera', true)
    expect(calls).toBe(2)
    expect(finalParams?.encodings[0].maxBitrate).toBe(1_000_000)
  })
})

it('requests optional screen audio and preserves separate audio and text tracks', async () => {
  const video = { contentHint: '' }
  const audio = { contentHint: '' }
  const stream = { getVideoTracks: () => [video], getAudioTracks: () => [audio] }
  const getDisplayMedia = vi.fn(async () => stream)
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
  try {
    expect(await captureScreen()).toBe(stream)
    expect(getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({
      systemAudio: 'include',
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: { ideal: 2 } },
    }))
    expect(video.contentHint).toBe('text')
    expect(audio.contentHint).toBe('music')
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('call settings and live constraints', () => {
  it('sanitizes, loads, and saves settings safely', () => {
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS)
    expect(sanitizeSettings({
      screenResolution: '4k',
      screenFps: 60,
      screenBitrate: 15_000_000,
      cameraResolution: 'invalid',
      presentingCameraHeight: 'full',
      audioQuality: 'music',
      echoCancellation: false,
      showStats: true,
    })).toEqual({
      ...DEFAULT_SETTINGS,
      screenResolution: '4k',
      screenFps: 60,
      screenBitrate: 15_000_000,
      presentingCameraHeight: 'full',
      audioQuality: 'music',
      echoCancellation: false,
      showStats: true,
    })

    const store = new Map<string, string>()
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value) },
    }
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS)
    const custom = { ...DEFAULT_SETTINGS, cameraResolution: '720p' as const, screenBitrate: 6_000_000 as const }
    saveSettings(custom, storage)
    expect(store.get(SETTINGS_STORAGE_KEY)).toBeTruthy()
    expect(loadSettings(storage)).toEqual(custom)
    store.set(SETTINGS_STORAGE_KEY, '{bad json')
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS)

    expect(presentingCameraCap(360)).toBe(700_000)
    expect(presentingCameraCap(480)).toBe(1_000_000)
    expect(presentingCameraCap(720)).toBe(2_000_000)
    expect(presentingCameraCap('full')).toBeUndefined()
  })

  it('builds camera, mic, and screen constraints from settings and applies live updates', async () => {
    const settings = {
      ...DEFAULT_SETTINGS,
      cameraResolution: '720p' as const,
      cameraFps: 30 as const,
      screenResolution: '4k' as const,
      screenFps: 60 as const,
      echoCancellation: false,
      noiseSuppression: true,
      autoGainControl: false,
    }
    expect(cameraConstraintsFor(settings)).toEqual({
      width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 },
    })
    expect(micConstraintsFor(settings)).toEqual({
      echoCancellation: false, noiseSuppression: true, autoGainControl: false,
    })
    expect(screenConstraints({ platform: 'MacIntel', width: 1512, height: 982 }, settings)).toEqual({
      frameRate: { ideal: 60, max: 60 }, resizeMode: { ideal: 'none' },
    })
    expect(screenConstraints({}, { ...settings, screenResolution: 'native' })).toEqual({
      frameRate: { ideal: 60, max: 60 }, resizeMode: { ideal: 'none' },
    })

    const applied: MediaTrackConstraints[] = []
    const liveTrack = {
      readyState: 'live',
      getSettings: () => ({ frameRate: 60 }),
      applyConstraints: async (c: MediaTrackConstraints) => { applied.push(c) },
    } as unknown as MediaStreamTrack
    const cappedScreenTrack = {
      readyState: 'live',
      getSettings: () => ({ frameRate: 30 }),
      applyConstraints: async () => {},
    } as unknown as MediaStreamTrack
    const endedTrack = {
      readyState: 'ended',
      applyConstraints: async (c: MediaTrackConstraints) => { applied.push(c) },
    } as unknown as MediaStreamTrack
    const stream = {
      getVideoTracks: () => [liveTrack, endedTrack],
      getAudioTracks: () => [liveTrack],
    } as unknown as MediaStream

    applyTrackConstraints(stream, settings, 'camera')
    applyTrackConstraints(stream, settings, 'mic')
    expect(applied).toEqual([cameraConstraintsFor(settings), micConstraintsFor(settings)])
    expect(await applyTrackConstraints({ getVideoTracks: () => [cappedScreenTrack] } as unknown as MediaStream, settings, 'screen')).toBe(false)
    expect(await applyTrackConstraints(stream, settings, 'screen')).toBe(true)
  })

  it('tunes mic bitrate, custom video bitrates, presenting heights, and codec overrides', async () => {
    let micParams: RTCRtpSendParameters = { encodings: [{}], transactionId: '1', codecs: [], headerExtensions: [], rtcp: {} }
    const micSender = {
      getParameters: () => structuredClone(micParams),
      setParameters: async (p: RTCRtpSendParameters) => { micParams = structuredClone(p) },
    } as unknown as RTCRtpSender
    await tuneSender(micSender, 'mic', false, { ...DEFAULT_SETTINGS, audioQuality: 'voice' })
    expect(micParams.encodings[0].maxBitrate).toBe(VOICE_AUDIO_BITRATE)
    await tuneSender(micSender, 'mic', false, { ...DEFAULT_SETTINGS, audioQuality: 'music' })
    expect(micParams.encodings[0].maxBitrate).toBe(MUSIC_AUDIO_BITRATE)

    let camParams: RTCRtpSendParameters = { encodings: [{}], transactionId: '2', codecs: [], headerExtensions: [], rtcp: {} }
    const camSender = {
      track: { getSettings: () => ({ width: 1920, height: 1080 }) } as MediaStreamTrack,
      getParameters: () => structuredClone(camParams),
      setParameters: async (p: RTCRtpSendParameters) => { camParams = structuredClone(p) },
    } as unknown as RTCRtpSender
    await tuneSender(camSender, 'camera', true, {
      ...DEFAULT_SETTINGS, cameraBitrate: 1_000_000, presentingCameraHeight: 720,
    })
    expect(camParams.encodings[0]).toEqual({
      maxBitrate: 1_000_000,
      maxFramerate: PRESENTING_CAMERA_FPS,
      scaleResolutionDownBy: 1.5,
    })

    await tuneSender(camSender, 'camera', true, {
      ...DEFAULT_SETTINGS, cameraBitrate: 5_000_000, presentingCameraHeight: 'full',
    })
    expect(camParams.encodings[0]).toEqual({ maxBitrate: 5_000_000, scaleResolutionDownBy: 1 })
    expect(camParams.degradationPreference).toBe('balanced')

    expect(codecPreferenceFor('screen', 'auto')).toEqual(SCREEN_CODECS)
    expect(codecPreferenceFor('screen', 'auto', 'motion')).toEqual(CAMERA_CODECS)
    expect(codecPreferenceFor('camera', 'auto')).toEqual(CAMERA_CODECS)
    expect(codecPreferenceFor('screen', 'H264')).toEqual(CAMERA_CODECS)
    expect(codecPreferenceFor('camera', 'AV1')[0]).toBe('video/AV1')

    expect(nextScreenFallback({ cpuConstrained: 2, fallenBack: false }, true, 'video/VP9', false)).toEqual({
      state: { cpuConstrained: 2, fallenBack: false }, trigger: false,
    })
  })
})

describe('codec preferences and CPU fallback', () => {
  it('orders camera and screen codecs while preserving profile order and helper codecs', () => {
    const capabilities: RTCRtpCodec[] = [
      { mimeType: 'video/VP8', clockRate: 90000 },
      { mimeType: 'video/rtx', clockRate: 90000 },
      { mimeType: 'video/VP9', clockRate: 90000, sdpFmtpLine: 'profile-id=0' },
      { mimeType: 'video/VP9', clockRate: 90000, sdpFmtpLine: 'profile-id=2' },
      { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=42e01f' },
      { mimeType: 'video/H264', clockRate: 90000, sdpFmtpLine: 'profile-level-id=64001f' },
      { mimeType: 'video/AV1', clockRate: 90000 },
      { mimeType: 'video/red', clockRate: 90000 },
      { mimeType: 'video/ulpfec', clockRate: 90000 },
    ]

    expect(orderVideoCodecs(capabilities, CAMERA_CODECS).map(c => `${c.mimeType}:${c.sdpFmtpLine ?? ''}`)).toEqual([
      'video/H264:profile-level-id=42e01f',
      'video/H264:profile-level-id=64001f',
      'video/VP9:profile-id=0',
      'video/VP9:profile-id=2',
      'video/VP8:',
      'video/AV1:',
      'video/rtx:',
      'video/red:',
      'video/ulpfec:',
    ])

    expect(orderVideoCodecs(capabilities, SCREEN_CODECS).map(c => `${c.mimeType}:${c.sdpFmtpLine ?? ''}`)).toEqual([
      'video/VP9:profile-id=0',
      'video/VP9:profile-id=2',
      'video/AV1:',
      'video/H264:profile-level-id=42e01f',
      'video/H264:profile-level-id=64001f',
      'video/VP8:',
      'video/rtx:',
      'video/red:',
      'video/ulpfec:',
    ])

    let applied: RTCRtpCodec[] = []
    const transceiver = { setCodecPreferences: (codecs: RTCRtpCodec[]) => { applied = codecs } } as unknown as RTCRtpTransceiver
    expect(preferVideoCodecs(transceiver, SCREEN_CODECS, capabilities)).toBe(true)
    expect(applied[0].mimeType).toBe('video/VP9')
    expect(preferVideoCodecs(transceiver, SCREEN_CODECS, [])).toBe(false)
    const throwing = { setCodecPreferences: () => { throw new Error('unsupported') } } as unknown as RTCRtpTransceiver
    expect(preferVideoCodecs(throwing, SCREEN_CODECS, capabilities)).toBe(false)
  })

  it('triggers screen fallback to H.264 after 3 consecutive CPU-limited samples only when not already H.264', () => {
    let state = initialScreenFallback()
    let step = nextScreenFallback(state, true, 'video/VP9')
    expect(step.trigger).toBe(false)
    step = nextScreenFallback(step.state, true, 'video/VP9')
    expect(step.trigger).toBe(false)
    // Non-CPU sample resets the consecutive CPU counter.
    step = nextScreenFallback(step.state, false, 'video/VP9')
    expect(step).toEqual({ state: { cpuConstrained: 0, fallenBack: false }, trigger: false })

    state = step.state
    for (let i = 0; i < 2; i++) {
      step = nextScreenFallback(state, true, 'video/AV1')
      state = step.state
      expect(step.trigger).toBe(false)
    }
    step = nextScreenFallback(state, true, 'video/AV1')
    expect(step.trigger).toBe(true)

    // Never triggers when already using H.264 or after fallback has already happened.
    expect(nextScreenFallback(state, true, 'video/H264')).toEqual({
      state: { cpuConstrained: 0, fallenBack: false }, trigger: false,
    })
    expect(nextScreenFallback({ cpuConstrained: 0, fallenBack: true }, true, 'video/VP9')).toEqual({
      state: { cpuConstrained: 0, fallenBack: true }, trigger: false,
    })
  })

  it('distinguishes CPU and bandwidth limitations in stats', () => {
    const report = new Map<string, object>([
      ['cpu', { id: 'cpu', type: 'outbound-rtp', kind: 'video', qualityLimitationReason: 'cpu' }],
      ['bw', { id: 'bw', type: 'outbound-rtp', kind: 'video', qualityLimitationReason: 'bandwidth' }],
      ['ok', { id: 'ok', type: 'outbound-rtp', kind: 'video', qualityLimitationReason: 'none' }],
    ]) as RTCStatsReport
    expect(readStats(report, new Map()).video).toMatchObject([
      { id: 'cpu', limited: true, limitation: 'cpu' },
      { id: 'bw', limited: true, limitation: 'bandwidth' },
      { id: 'ok', limited: false, limitation: undefined },
    ])
  })
})

describe('TURN and STUN configuration', () => {
  it('prepends fallback STUN servers without duplicating existing URLs', () => {
    const servers: RTCIceServer[] = [
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: ['turn:free.expressturn.com:3478?transport=udp'], username: 'test', credential: 'test' },
    ]
    expect(stun.map(server => server.urls)).toEqual([
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
      'stun:stun.cloudflare.com:3478',
      'stun:free.expressturn.com:3478',
    ])
    expect(withStun(stun)).toEqual(stun)
    expect(withStun(servers.slice(1))).toEqual([...stun, servers[1]])
    expect(withStun(servers)).toEqual([
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:free.expressturn.com:3478' },
      ...servers,
    ])
  })
})
