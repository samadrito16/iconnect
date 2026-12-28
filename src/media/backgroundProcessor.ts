import { FilesetResolver, ImageSegmenter, type ImageSegmenterResult } from '@mediapipe/tasks-vision'
import type { CallSettings, CameraResolution } from '../settings'
import { findCameraBackground, type CameraBackgroundId } from './backgrounds'

const VIRTUAL_BG_MAX_FPS = 30
const MASK_FBO_WIDTH = 256
const MASK_FBO_HEIGHT = 256

const cameraDimensions: Record<CameraResolution, { width: number; height: number }> = {
  '480p': { width: 854, height: 480 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
}

const VERTEX_SHADER = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

const TEMPORAL_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_currMask;
uniform sampler2D u_prevMask;
uniform float u_maskFlipY;
uniform float u_hasPrev;
out vec4 outColor;

void main() {
  vec2 maskUv = vec2(v_uv.x, mix(v_uv.y, 1.0 - v_uv.y, u_maskFlipY));
  float curr = clamp(texture(u_currMask, maskUv).r, 0.0, 1.0);
  if (u_hasPrev < 0.5) {
    outColor = vec4(curr, curr, curr, 1.0);
    return;
  }
  float prev = texture(u_prevMask, v_uv).r;
  float delta = abs(curr - prev);
  // Adapt blend weight: suppress shimmer on still edges, react fast to motion.
  float weight = mix(0.42, 0.88, smoothstep(0.08, 0.35, delta));
  float blended = mix(prev, curr, weight);
  outColor = vec4(blended, blended, blended, 1.0);
}
`

const COMPOSITE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_video;
uniform sampler2D u_bg;
uniform sampler2D u_mask;
uniform vec2 u_bgScale;
uniform vec2 u_maskTexel;
out vec4 outColor;

float sampleMask(vec2 uv) {
  return texture(u_mask, clamp(uv, vec2(0.0), vec2(1.0))).r;
}

void main() {
  // 9-tap soft spatial filter on the temporally smoothed mask for clean hair/shoulder edges.
  float c = sampleMask(v_uv) * 0.24;
  float cardinal = (
    sampleMask(v_uv + vec2(u_maskTexel.x, 0.0)) +
    sampleMask(v_uv - vec2(u_maskTexel.x, 0.0)) +
    sampleMask(v_uv + vec2(0.0, u_maskTexel.y)) +
    sampleMask(v_uv - vec2(0.0, u_maskTexel.y))
  ) * 0.12;
  float diagonal = (
    sampleMask(v_uv + vec2(u_maskTexel.x, u_maskTexel.y)) +
    sampleMask(v_uv + vec2(-u_maskTexel.x, u_maskTexel.y)) +
    sampleMask(v_uv + vec2(u_maskTexel.x, -u_maskTexel.y)) +
    sampleMask(v_uv - vec2(u_maskTexel.x, u_maskTexel.y))
  ) * 0.07;
  float rawAlpha = c + cardinal + diagonal;
  float alpha = smoothstep(0.32, 0.72, rawAlpha);

  vec4 fg = texture(u_video, v_uv);
  vec2 bgUv = (v_uv - 0.5) * u_bgScale + 0.5;
  vec4 bg = texture(u_bg, clamp(bgUv, vec2(0.0), vec2(1.0)));

  // Subtle ambient edge wrap on semi-transparent boundary pixels avoids harsh cutout halos.
  float edge = alpha * (1.0 - alpha) * 4.0;
  vec3 fgSoft = mix(fg.rgb, bg.rgb, edge * 0.12);
  outColor = vec4(mix(bg.rgb, fgSoft, alpha), 1.0);
}
`

type SegmenterBundle = {
  segmenter: ImageSegmenter
  delegate: 'GPU' | 'CPU'
}

type GlResources = {
  gl: WebGL2RenderingContext
  vao: WebGLVertexArrayObject
  temporalProgram: WebGLProgram
  compositeProgram: WebGLProgram
  videoTexture: WebGLTexture
  bgTexture: WebGLTexture
  cpuMaskTexture: WebGLTexture
  fbo: WebGLFramebuffer
  maskTextures: [WebGLTexture, WebGLTexture]
  temporalLocs: {
    currMask: WebGLUniformLocation | null
    prevMask: WebGLUniformLocation | null
    maskFlipY: WebGLUniformLocation | null
    hasPrev: WebGLUniformLocation | null
  }
  compositeLocs: {
    video: WebGLUniformLocation | null
    bg: WebGLUniformLocation | null
    mask: WebGLUniformLocation | null
    bgScale: WebGLUniformLocation | null
    maskTexel: WebGLUniformLocation | null
  }
}

let sharedCanvas: HTMLCanvasElement | undefined
let sharedGl: GlResources | undefined
let sharedSegmenterPromise: Promise<SegmenterBundle> | undefined
let activeEngineOwner: object | undefined
const loadedImages = new Map<string, Promise<HTMLImageElement>>()

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)
  if (!shader) throw new Error('Could not create WebGL shader.')
  gl.shaderSource(shader, source)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? 'Shader compilation failed'
    gl.deleteShader(shader)
    throw new Error(log)
  }
  return shader
}

function linkProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource)
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource)
  const program = gl.createProgram()
  if (!program) {
    gl.deleteShader(vertex)
    gl.deleteShader(fragment)
    throw new Error('Could not create WebGL program.')
  }
  gl.attachShader(program, vertex)
  gl.attachShader(program, fragment)
  gl.linkProgram(program)
  gl.deleteShader(vertex)
  gl.deleteShader(fragment)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? 'Program link failed'
    gl.deleteProgram(program)
    throw new Error(log)
  }
  return program
}

function createLinearTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture()
  if (!texture) throw new Error('Could not allocate WebGL texture.')
  gl.bindTexture(gl.TEXTURE_2D, texture)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  return texture
}

function initSharedGl(): { canvas: HTMLCanvasElement; resources: GlResources } {
  if (sharedCanvas && sharedGl) return { canvas: sharedCanvas, resources: sharedGl }

  const canvas = document.createElement('canvas')
  canvas.width = 1280
  canvas.height = 720
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  })
  if (!gl) throw new Error('WebGL2 is unavailable on this device.')

  const temporalProgram = linkProgram(gl, VERTEX_SHADER, TEMPORAL_FRAGMENT_SHADER)
  const compositeProgram = linkProgram(gl, VERTEX_SHADER, COMPOSITE_FRAGMENT_SHADER)

  const vao = gl.createVertexArray()
  const vbo = gl.createBuffer()
  if (!vao || !vbo) throw new Error('Could not allocate WebGL vertex buffer.')
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo)
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)

  for (const program of [temporalProgram, compositeProgram]) {
    const loc = gl.getAttribLocation(program, 'a_pos')
    gl.enableVertexAttribArray(loc)
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0)
  }
  gl.bindVertexArray(null)

  const videoTexture = createLinearTexture(gl)
  const bgTexture = createLinearTexture(gl)
  const cpuMaskTexture = createLinearTexture(gl)
  const maskTexA = createLinearTexture(gl)
  const maskTexB = createLinearTexture(gl)
  for (const tex of [maskTexA, maskTexB]) {
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, MASK_FBO_WIDTH, MASK_FBO_HEIGHT, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
  }
  const fbo = gl.createFramebuffer()
  if (!fbo) throw new Error('Could not allocate WebGL framebuffer.')

  const resources: GlResources = {
    gl,
    vao,
    temporalProgram,
    compositeProgram,
    videoTexture,
    bgTexture,
    cpuMaskTexture,
    fbo,
    maskTextures: [maskTexA, maskTexB],
    temporalLocs: {
      currMask: gl.getUniformLocation(temporalProgram, 'u_currMask'),
      prevMask: gl.getUniformLocation(temporalProgram, 'u_prevMask'),
      maskFlipY: gl.getUniformLocation(temporalProgram, 'u_maskFlipY'),
      hasPrev: gl.getUniformLocation(temporalProgram, 'u_hasPrev'),
    },
    compositeLocs: {
      video: gl.getUniformLocation(compositeProgram, 'u_video'),
      bg: gl.getUniformLocation(compositeProgram, 'u_bg'),
      mask: gl.getUniformLocation(compositeProgram, 'u_mask'),
      bgScale: gl.getUniformLocation(compositeProgram, 'u_bgScale'),
      maskTexel: gl.getUniformLocation(compositeProgram, 'u_maskTexel'),
    },
  }
  sharedCanvas = canvas
  sharedGl = resources
  return { canvas, resources }
}

async function getSegmenter(canvas: HTMLCanvasElement): Promise<SegmenterBundle> {
  if (!sharedSegmenterPromise) {
    sharedSegmenterPromise = (async () => {
      const base = import.meta.env.BASE_URL ?? '/'
      const wasmBase = `${base}mediapipe`
      const modelAssetPath = `${base}mediapipe/selfie_segmenter_landscape.tflite`
      const vision = await FilesetResolver.forVisionTasks(wasmBase)
      try {
        const segmenter = await ImageSegmenter.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate: 'GPU' },
          runningMode: 'VIDEO',
          outputConfidenceMasks: true,
          outputCategoryMask: false,
          canvas,
        })
        return { segmenter, delegate: 'GPU' as const }
      } catch {
        const segmenter = await ImageSegmenter.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate: 'CPU' },
          runningMode: 'VIDEO',
          outputConfidenceMasks: true,
          outputCategoryMask: false,
        })
        return { segmenter, delegate: 'CPU' as const }
      }
    })().catch(error => {
      sharedSegmenterPromise = undefined
      throw error
    })
  }
  return sharedSegmenterPromise
}

function loadBackgroundImage(src: string): Promise<HTMLImageElement> {
  const existing = loadedImages.get(src)
  if (existing) return existing
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.decoding = 'async'
    img.onload = () => resolve(img)
    img.onerror = () => {
      loadedImages.delete(src)
      reject(new Error('Could not load studio background image.'))
    }
    img.src = src
  })
  loadedImages.set(src, promise)
  return promise
}

export function computeOutputSize(
  rawWidth: number,
  rawHeight: number,
  resolution: CameraResolution,
): { width: number; height: number } {
  const safeW = Math.max(2, rawWidth || 1280)
  const safeH = Math.max(2, rawHeight || 720)
  const max = cameraDimensions[resolution]
  const scale = Math.min(1, max.width / safeW, max.height / safeH)
  const width = Math.max(2, Math.round((safeW * scale) / 2) * 2)
  const height = Math.max(2, Math.round((safeH * scale) / 2) * 2)
  return { width, height }
}

export function computeCoverScale(canvasWidth: number, canvasHeight: number, imageWidth: number, imageHeight: number): [number, number] {
  const canvasAspect = canvasWidth / Math.max(1, canvasHeight)
  const imageAspect = imageWidth / Math.max(1, imageHeight)
  if (imageAspect > canvasAspect) {
    return [canvasAspect / imageAspect, 1]
  }
  return [1, imageAspect / canvasAspect]
}

class VirtualBackgroundEngine {
  private readonly video: HTMLVideoElement
  private readonly canvas: HTMLCanvasElement
  private readonly glResources: GlResources
  private readonly outputTrack: MediaStreamTrack
  private readonly segmenter: ImageSegmenter
  private readonly delegate: 'GPU' | 'CPU'

  private bgImage?: HTMLImageElement
  private bgUploadedSrc?: string
  private maskIndex = 0
  private hasPrevMask = false
  private lastTimestamp = 0
  private lastRenderAt = 0
  private rafId = 0
  private timerId = 0
  private vfcId = 0
  private destroyed = false
  private paused = false
  private resolution: CameraResolution
  private cpuMaskBuffer?: Uint8Array
  private cpuMaskWidth = 0
  private cpuMaskHeight = 0

  private constructor(
    private rawTrack: MediaStreamTrack,
    resolution: CameraResolution,
    canvas: HTMLCanvasElement,
    glResources: GlResources,
    bundle: SegmenterBundle,
    initialBg: HTMLImageElement,
    initialBgSrc: string,
    private onFatalError: (error: unknown) => void,
  ) {
    this.resolution = resolution
    this.canvas = canvas
    this.glResources = glResources
    this.segmenter = bundle.segmenter
    this.delegate = bundle.delegate
    this.bgImage = initialBg
    this.bgUploadedSrc = undefined

    this.video = document.createElement('video')
    this.video.muted = true
    this.video.playsInline = true
    this.video.autoplay = true
    this.video.srcObject = new MediaStream([rawTrack])

    const stream = canvas.captureStream(VIRTUAL_BG_MAX_FPS)
    const [track] = stream.getVideoTracks()
    if (!track) throw new Error('Browser did not produce a canvas video track.')
    if ('contentHint' in track) track.contentHint = 'motion'
    track.enabled = rawTrack.enabled
    this.outputTrack = track

    void this.video.play().catch(() => {})
    this.setBackgroundImage(initialBg, initialBgSrc)
    this.syncCanvasSize()
    this.startLoop()
    document.addEventListener('visibilitychange', this.onVisibilityChange)
  }

  static async create(
    owner: object,
    rawTrack: MediaStreamTrack,
    backgroundId: Exclude<CameraBackgroundId, 'none'>,
    resolution: CameraResolution,
    onFatalError: (error: unknown) => void,
  ): Promise<VirtualBackgroundEngine> {
    const bgOption = findCameraBackground(backgroundId)
    if (!bgOption) throw new Error(`Unknown background: ${backgroundId}`)
    const { canvas, resources } = initSharedGl()
    const [bundle, bgImage] = await Promise.all([
      getSegmenter(canvas),
      loadBackgroundImage(bgOption.src),
    ])
    activeEngineOwner = owner
    const engine = new VirtualBackgroundEngine(
      rawTrack, resolution, canvas, resources, bundle, bgImage, bgOption.src, onFatalError,
    )
    await engine.waitForFirstFrame()
    return engine
  }

  get track(): MediaStreamTrack {
    return this.outputTrack
  }

  setResolution(resolution: CameraResolution) {
    this.resolution = resolution
    this.syncCanvasSize()
  }

  setPaused(paused: boolean) {
    this.paused = paused
    this.outputTrack.enabled = !paused
    if (!paused) this.hasPrevMask = false
  }

  async setBackground(backgroundId: Exclude<CameraBackgroundId, 'none'>) {
    const bgOption = findCameraBackground(backgroundId)
    if (!bgOption || this.destroyed) return
    const image = await loadBackgroundImage(bgOption.src)
    if (this.destroyed) return
    this.setBackgroundImage(image, bgOption.src)
  }

  setRawTrack(rawTrack: MediaStreamTrack) {
    if (this.destroyed || this.rawTrack === rawTrack) return
    this.rawTrack = rawTrack
    this.hasPrevMask = false
    this.video.srcObject = new MediaStream([rawTrack])
    void this.video.play().catch(() => {})
    this.syncCanvasSize()
  }

  dispose(owner: object) {
    if (this.destroyed) return
    this.destroyed = true
    document.removeEventListener('visibilitychange', this.onVisibilityChange)
    this.stopScheduled()
    this.video.pause()
    this.video.srcObject = null
    this.outputTrack.stop()
    if (activeEngineOwner === owner) activeEngineOwner = undefined
  }

  private async waitForFirstFrame() {
    if (this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && this.video.videoWidth > 0) {
      this.syncCanvasSize()
      this.processFrame()
      return
    }
    await new Promise<void>(resolve => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(timeout)
        this.video.removeEventListener('loadeddata', onReady)
        this.video.removeEventListener('playing', onReady)
        resolve()
      }
      const onReady = () => {
        if (this.video.videoWidth > 0) finish()
      }
      const timeout = setTimeout(finish, 1500)
      this.video.addEventListener('loadeddata', onReady)
      this.video.addEventListener('playing', onReady)
    })
    if (!this.destroyed && this.video.videoWidth > 0) {
      this.syncCanvasSize()
      this.processFrame()
    }
  }

  private setBackgroundImage(image: HTMLImageElement, src: string) {
    this.bgImage = image
    if (this.bgUploadedSrc === src) return
    const { gl, bgTexture } = this.glResources
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, bgTexture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    this.bgUploadedSrc = src
  }

  private syncCanvasSize() {
    const settings = this.rawTrack.getSettings()
    const rawW = this.video.videoWidth || settings.width || 1280
    const rawH = this.video.videoHeight || settings.height || 720
    const { width, height } = computeOutputSize(rawW, rawH, this.resolution)
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
    }
  }

  private onVisibilityChange = () => {
    if (this.destroyed) return
    this.stopScheduled()
    this.startLoop()
  }

  private stopScheduled() {
    if (this.rafId) cancelAnimationFrame(this.rafId)
    if (this.timerId) clearInterval(this.timerId)
    const videoWithVfc = this.video as HTMLVideoElement & { cancelVideoFrameCallback?: (id: number) => void }
    if (this.vfcId && typeof videoWithVfc.cancelVideoFrameCallback === 'function') {
      videoWithVfc.cancelVideoFrameCallback(this.vfcId)
    }
    this.rafId = 0
    this.timerId = 0
    this.vfcId = 0
  }

  private startLoop() {
    if (this.destroyed) return
    if (document.hidden) {
      this.timerId = window.setInterval(() => this.tick(), Math.round(1000 / VIRTUAL_BG_MAX_FPS))
      return
    }
    const videoWithVfc = this.video as HTMLVideoElement & {
      requestVideoFrameCallback?: (cb: () => void) => number
    }
    if (typeof videoWithVfc.requestVideoFrameCallback === 'function') {
      const onVideoFrame = () => {
        if (this.destroyed || document.hidden) return
        this.tick()
        this.vfcId = videoWithVfc.requestVideoFrameCallback(onVideoFrame)
      }
      this.vfcId = videoWithVfc.requestVideoFrameCallback(onVideoFrame)
      return
    }
    const onRaf = () => {
      if (this.destroyed || document.hidden) return
      this.tick()
      this.rafId = requestAnimationFrame(onRaf)
    }
    this.rafId = requestAnimationFrame(onRaf)
  }

  private tick() {
    if (this.destroyed || this.paused) return
    const now = performance.now()
    if (now - this.lastRenderAt < 1000 / VIRTUAL_BG_MAX_FPS - 2) return
    this.lastRenderAt = now
    this.processFrame()
  }

  private processFrame() {
    if (this.destroyed || this.paused || this.rawTrack.readyState !== 'live') return
    if (this.video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !this.video.videoWidth || !this.bgImage) return
    this.syncCanvasSize()

    const nowMs = Math.max(this.lastTimestamp + 1, Math.round(performance.now()))
    this.lastTimestamp = nowMs

    try {
      this.segmenter.segmentForVideo(this.video, nowMs, result => {
        this.renderSegmentedFrame(result)
      })
    } catch (error) {
      this.onFatalError(error)
    }
  }

  private renderSegmentedFrame(result: ImageSegmenterResult) {
    const mask = result.confidenceMasks?.[0]
    if (!mask || !this.bgImage) return

    const { gl, vao, temporalProgram, compositeProgram, videoTexture, bgTexture, cpuMaskTexture, fbo, maskTextures } = this.glResources
    let maskTex: WebGLTexture | undefined
    let flipMaskY = 1

    if (this.delegate === 'GPU' && mask.hasWebGLTexture()) {
      maskTex = mask.getAsWebGLTexture()
      flipMaskY = 1
    } else {
      const floatData = mask.getAsFloat32Array()
      const count = mask.width * mask.height
      if (!this.cpuMaskBuffer || this.cpuMaskBuffer.length !== count) {
        this.cpuMaskBuffer = new Uint8Array(count)
      }
      for (let i = 0; i < count; i++) {
        const v = floatData[i]
        this.cpuMaskBuffer[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255)
      }
      gl.activeTexture(gl.TEXTURE2)
      gl.bindTexture(gl.TEXTURE_2D, cpuMaskTexture)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
      if (this.cpuMaskWidth !== mask.width || this.cpuMaskHeight !== mask.height) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, mask.width, mask.height, 0, gl.RED, gl.UNSIGNED_BYTE, this.cpuMaskBuffer)
        this.cpuMaskWidth = mask.width
        this.cpuMaskHeight = mask.height
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, mask.width, mask.height, gl.RED, gl.UNSIGNED_BYTE, this.cpuMaskBuffer)
      }
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
      maskTex = cpuMaskTexture
      flipMaskY = 0
    }

    if (!maskTex) return

    // Reset GL state explicitly because MediaPipe mutates bindings/blend/flip during inference.
    gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.SCISSOR_TEST)
    gl.bindVertexArray(vao)

    // Pass 1: Temporal smoothing into ping-pong mask FBO.
    const nextIdx = (this.maskIndex + 1) % 2
    const targetMaskTex = maskTextures[nextIdx]
    const prevMaskTex = maskTextures[this.maskIndex]

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, targetMaskTex, 0)
    gl.viewport(0, 0, MASK_FBO_WIDTH, MASK_FBO_HEIGHT)
    gl.useProgram(temporalProgram)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, maskTex)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, prevMaskTex)

    gl.uniform1i(this.glResources.temporalLocs.currMask, 0)
    gl.uniform1i(this.glResources.temporalLocs.prevMask, 1)
    gl.uniform1f(this.glResources.temporalLocs.maskFlipY, flipMaskY)
    gl.uniform1f(this.glResources.temporalLocs.hasPrev, this.hasPrevMask ? 1 : 0)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    this.maskIndex = nextIdx
    this.hasPrevMask = true

    // Upload current video frame with upright Y orientation.
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, videoTexture)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.video)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)

    // Pass 2: Composite foreground, smoothed mask, and cover-cropped studio background.
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.useProgram(compositeProgram)

    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, videoTexture)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, bgTexture)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, targetMaskTex)

    const [scaleX, scaleY] = computeCoverScale(
      this.canvas.width,
      this.canvas.height,
      this.bgImage.naturalWidth || this.bgImage.width,
      this.bgImage.naturalHeight || this.bgImage.height,
    )
    gl.uniform1i(this.glResources.compositeLocs.video, 0)
    gl.uniform1i(this.glResources.compositeLocs.bg, 1)
    gl.uniform1i(this.glResources.compositeLocs.mask, 2)
    gl.uniform2f(this.glResources.compositeLocs.bgScale, scaleX, scaleY)
    gl.uniform2f(this.glResources.compositeLocs.maskTexel, 1 / MASK_FBO_WIDTH, 1 / MASK_FBO_HEIGHT)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    gl.bindVertexArray(null)
  }
}

export class CameraBackgroundController {
  private rawTrack?: MediaStreamTrack
  private engine?: VirtualBackgroundEngine
  private settings: CallSettings
  private disposed = false
  private revision = 0
  private pendingSync = Promise.resolve()

  constructor(
    settings: CallSettings,
    private onTrackChange: (track: MediaStreamTrack | undefined) => void,
    private onError: (message: string) => void,
  ) {
    this.settings = settings
  }

  get sourceTrack(): MediaStreamTrack | undefined {
    return this.rawTrack
  }

  get currentTrack(): MediaStreamTrack | undefined {
    return this.engine?.track ?? this.rawTrack
  }

  setCallbacks(onTrackChange: (track: MediaStreamTrack | undefined) => void, onError: (message: string) => void) {
    this.onTrackChange = onTrackChange
    this.onError = onError
  }

  adoptRawTrack(track: MediaStreamTrack | undefined) {
    if (this.disposed || this.rawTrack === track) return
    this.rawTrack?.removeEventListener('ended', this.onRawEnded)
    this.rawTrack = track
    if (track && track.readyState === 'live') {
      track.addEventListener('ended', this.onRawEnded, { once: true })
    }
  }

  async setSourceTrack(track: MediaStreamTrack | undefined): Promise<MediaStreamTrack | undefined> {
    if (this.disposed) return undefined
    if (this.rawTrack && this.rawTrack !== track) {
      this.rawTrack.removeEventListener('ended', this.onRawEnded)
      this.rawTrack.stop()
    }
    this.rawTrack = track
    if (!track || track.readyState !== 'live') {
      this.teardownEngine()
      return undefined
    }
    track.addEventListener('ended', this.onRawEnded, { once: true })
    await this.sync(false)
    return this.currentTrack
  }

  private onRawEnded = () => {
    if (this.disposed) return
    this.teardownEngine()
    this.rawTrack = undefined
    this.onTrackChange(undefined)
  }

  clearSourceWithoutStopping() {
    this.rawTrack?.removeEventListener('ended', this.onRawEnded)
    this.rawTrack = undefined
    this.teardownEngine()
  }

  setPaused(paused: boolean) {
    if (this.rawTrack) this.rawTrack.enabled = !paused
    this.engine?.setPaused(paused)
  }

  updateSettings(next: CallSettings): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const prev = this.settings
    this.settings = next
    if (prev.cameraResolution !== next.cameraResolution) {
      this.engine?.setResolution(next.cameraResolution)
    }
    if (prev.cameraBackground !== next.cameraBackground) {
      return this.sync(true)
    }
    return Promise.resolve()
  }

  sync(emitTrackChange = true): Promise<void> {
    const rev = ++this.revision
    this.pendingSync = this.pendingSync.then(() => this.applySync(rev, emitTrackChange))
    return this.pendingSync
  }

  private async applySync(rev: number, emitTrackChange: boolean) {
    if (this.disposed || rev !== this.revision) return
    const raw = this.rawTrack
    const bgId = this.settings.cameraBackground
    if (!raw || raw.readyState !== 'live' || bgId === 'none') {
      const hadEngine = Boolean(this.engine)
      this.teardownEngine()
      if (emitTrackChange && hadEngine && raw?.readyState === 'live') {
        this.onTrackChange(raw)
      }
      return
    }

    if (this.engine) {
      try {
        this.engine.setRawTrack(raw)
        this.engine.setResolution(this.settings.cameraResolution)
        this.engine.setPaused(!raw.enabled)
        await this.engine.setBackground(bgId)
        return
      } catch {
        this.fallbackToRaw('Could not switch virtual background. Showing your raw camera.', emitTrackChange)
        return
      }
    }

    try {
      const engine = await VirtualBackgroundEngine.create(
        this,
        raw,
        bgId,
        this.settings.cameraResolution,
        () => {
          this.fallbackToRaw('Virtual background processing stopped unexpectedly. Showing your raw camera.', true)
        },
      )
      if (this.disposed || rev !== this.revision || this.rawTrack !== raw || this.settings.cameraBackground !== bgId) {
        engine.dispose(this)
        return
      }
      engine.setPaused(!raw.enabled)
      this.engine = engine
      if (emitTrackChange) this.onTrackChange(engine.track)
    } catch {
      if (this.disposed || rev !== this.revision) return
      this.fallbackToRaw('Virtual backgrounds require WebGL2 support. Showing your raw camera.', emitTrackChange)
    }
  }

  private fallbackToRaw(message: string, emitTrackChange = true) {
    this.teardownEngine()
    if (emitTrackChange && this.rawTrack?.readyState === 'live') {
      this.onTrackChange(this.rawTrack)
    }
    this.onError(message)
  }

  private teardownEngine() {
    if (!this.engine) return
    this.engine.dispose(this)
    this.engine = undefined
  }

  dispose(stopRaw = true) {
    if (this.disposed) return
    this.disposed = true
    this.revision++
    this.rawTrack?.removeEventListener('ended', this.onRawEnded)
    this.teardownEngine()
    if (stopRaw) {
      this.rawTrack?.stop()
    }
    this.rawTrack = undefined
  }
}

const handedOffControllers = new WeakMap<MediaStream, CameraBackgroundController>()

export function handoffCameraController(stream: MediaStream, controller: CameraBackgroundController) {
  handedOffControllers.set(stream, controller)
}

export function claimCameraController(stream: MediaStream): CameraBackgroundController | undefined {
  const controller = handedOffControllers.get(stream)
  if (controller) handedOffControllers.delete(stream)
  return controller
}
