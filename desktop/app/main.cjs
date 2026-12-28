const { app, BrowserWindow, desktopCapturer, dialog, ipcMain, net, protocol, session, systemPreferences } = require('electron')
const { join } = require('node:path')
const { readFileSync } = require('node:fs')
const { pathToFileURL } = require('node:url')
const { roomFromLink } = require('./links.cjs')

const origin = 'iconnect-app://local'
const home = `${origin}/`
const renderer = join(__dirname, 'renderer')
let turnOrigin = ''
let turnWsOrigin = ''
try {
  const { turnEndpoint } = JSON.parse(readFileSync(join(renderer, 'turn-endpoint.json'), 'utf8'))
  const url = new URL(turnEndpoint)
  if (url.protocol === 'https:' && !url.username && !url.password && url.pathname === '/turn-credentials' &&
      !url.search && !url.hash) {
    turnOrigin = url.origin
    turnWsOrigin = url.origin.replace(/^https:/, 'wss:')
  }
} catch { /* No relay endpoint configured. */ }
let mainWindow
let pendingRoom = process.argv.map(roomFromLink).find(Boolean)
let openingInvite = false
let picker
let ready = false

protocol.registerSchemesAsPrivileged([
  { scheme: 'iconnect-app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])

function localPage(url) {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'iconnect-app:' && parsed.host === 'local' &&
      !parsed.username && !parsed.password && parsed.pathname === '/'
  } catch {
    return false
  }
}

async function serveLocal(request) {
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.host !== 'local') return new Response(null, { status: 404 })
  const paths = {
    '/': join(renderer, 'index.html'),
    '/iconnect-logo.svg': join(renderer, 'iconnect-logo.svg'),
    '/picker.html': join(__dirname, 'picker.html'),
    '/picker.js': join(__dirname, 'picker.js'),
  }
  const file = Object.hasOwn(paths, url.pathname) ? paths[url.pathname] :
    /^\/assets\/[\w.-]+\.(?:js|css|svg|png|jpg|webp|woff2)$/.test(url.pathname) ||
    /^\/mediapipe\/[\w.-]+\.(?:js|wasm|tflite)$/.test(url.pathname)
      ? join(renderer, url.pathname.slice(1)) : undefined
  if (!file) return new Response(null, { status: 404 })

  const response = await net.fetch(pathToFileURL(file).href).catch(() => null)
  if (!response) return new Response(null, { status: 404 })
  const headers = new Headers(response.headers)
  if (url.pathname.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm')
  else if (url.pathname.endsWith('.js')) headers.set('Content-Type', 'text/javascript; charset=utf-8')
  else if (url.pathname.endsWith('.tflite')) headers.set('Content-Type', 'application/octet-stream')
  headers.set('Content-Security-Policy', [
    "default-src 'none'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "media-src 'self' blob:",
    `connect-src 'self' https://identitytoolkit.googleapis.com https://securetoken.googleapis.com wss://*.firebaseio.com wss://*.firebasedatabase.app ${turnOrigin} ${turnWsOrigin}`,
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "form-action 'none'",
  ].join('; '))
  headers.set('Referrer-Policy', 'no-referrer')
  return new Response(response.body, { status: response.status, headers })
}

function restrictNavigation(window) {
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
    window.webContents.on(event, navigation => navigation.preventDefault())
  }
}

function trustedMain(contents, url) {
  return contents === mainWindow?.webContents && localPage(url)
}

async function grantPermission(contents, permission, details) {
  if (details.isMainFrame === false || !trustedMain(contents, details.requestingUrl ?? contents?.getURL())) return false
  if (permission === 'clipboard-sanitized-write' || permission === 'display-capture') return true
  const media = details.mediaTypes ?? []
  if (permission !== 'media' || !media.length || media.some(type => type !== 'audio' && type !== 'video')) return false
  if (process.platform !== 'darwin') return true
  for (const type of media) {
    if (!await systemPreferences.askForMediaAccess(type === 'audio' ? 'microphone' : 'camera')) return false
  }
  return true
}

function setupPermissions() {
  const local = session.defaultSession
  local.setPermissionCheckHandler((contents, permission, _origin, details) => {
    if (!trustedMain(contents, details.requestingUrl ?? contents?.getURL()) || details.isMainFrame === false) return false
    if (permission === 'media' && process.platform === 'darwin') {
      if (details.mediaType === 'video') return systemPreferences.getMediaAccessStatus('camera') === 'granted'
      if (details.mediaType === 'audio') return systemPreferences.getMediaAccessStatus('microphone') === 'granted'
    }
    return permission === 'media' || permission === 'display-capture' || permission === 'clipboard-sanitized-write'
  })
  local.setPermissionRequestHandler((contents, permission, callback, details) => {
    void grantPermission(contents, permission, details).then(callback, () => callback(false))
  })
  local.setDisplayMediaRequestHandler((request, callback) => {
    const parent = mainWindow
    if (!parent || request.frame !== parent.webContents.mainFrame || !localPage(request.frame?.url) ||
        !request.videoRequested || !request.userGesture || picker) {
      callback(null)
      return
    }
    void chooseSource(parent, request.audioRequested).then(streams => {
      if (request.frame && !parent.isDestroyed()) callback(streams)
    }).catch(() => {
      try { callback(null) } catch { /* The request may have closed with its window. */ }
    })
  })
}

async function chooseSource(parent, audioRequested) {
  const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 240, height: 135 } })
  if (parent.isDestroyed() || !sources.length || picker) return null
  const window = new BrowserWindow({
    parent, modal: true, width: 650, height: 540, minWidth: 390, minHeight: 350,
    title: 'Choose what to share', backgroundColor: '#fff3e7', autoHideMenuBar: true,
    webPreferences: { preload: join(__dirname, 'picker-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  restrictNavigation(window)
  return new Promise(resolve => {
    picker = { window, sources, audioRequested, selection: null }
    window.once('closed', () => {
      const selection = picker?.selection ?? null
      picker = undefined
      resolve(selection)
    })
    void window.loadURL(`${origin}/picker.html`).catch(() => { if (!window.isDestroyed()) window.close() })
  })
}

function activePicker(event) {
  if (!picker || event.sender !== picker.window.webContents || event.senderFrame?.url !== `${origin}/picker.html`) {
    throw new Error('Invalid capture picker sender')
  }
  return picker
}

function setupPicker() {
  ipcMain.handle('capture:list', event => {
    const { sources, audioRequested } = activePicker(event)
    return {
      systemAudio: process.platform === 'win32' && audioRequested,
      sources: sources.map(({ name, thumbnail }) => ({ name, thumbnail: thumbnail.isEmpty() ? '' : thumbnail.toDataURL() })),
    }
  })
  ipcMain.on('capture:select', (event, index, includeAudio) => {
    let state
    try { state = activePicker(event) } catch { return }
    const source = Number.isInteger(index) ? state.sources[index] : undefined
    if (source) {
      state.selection = { video: source }
      if (includeAudio === true && process.platform === 'win32' && state.audioRequested) state.selection.audio = 'loopback'
    }
    state.window.close()
  })
}

function roomUrl(room) {
  const url = new URL(home)
  if (room) url.searchParams.set('room', room)
  return url.href
}

function createWindow() {
  const window = new BrowserWindow({
    title: 'iConnect', width: 1140, height: 810, minWidth: 360, minHeight: 550,
    backgroundColor: '#fff3e7', autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  mainWindow = window
  restrictNavigation(window)
  window.on('closed', () => { if (window === mainWindow) mainWindow = undefined })
  const room = pendingRoom
  pendingRoom = undefined
  void window.loadURL(roomUrl(room)).then(deliverInvite).catch(() => {
    if (!window.isDestroyed()) dialog.showErrorBox('iConnect could not open', 'Build the desktop renderer before launching iConnect.')
  })
}

async function deliverInvite() {
  if (!ready || openingInvite) return
  if (!mainWindow) {
    createWindow()
    return
  }
  const window = mainWindow
  if (window.isMinimized()) window.restore()
  window.focus()
  if (!pendingRoom || !localPage(window.webContents.getURL())) return

  const room = pendingRoom
  pendingRoom = undefined
  const current = new URL(window.webContents.getURL()).searchParams.get('room')
  if (room === current) return
  openingInvite = true
  try {
    if (current) {
      const result = await dialog.showMessageBox(window, {
        type: 'question', message: 'Open a different room?',
        detail: 'If you are in a call, opening this invitation will leave it.',
        buttons: ['Open invite', 'Cancel'], defaultId: 1, cancelId: 1,
      })
      if (result.response !== 0) return
    }
    if (!window.isDestroyed()) await window.loadURL(roomUrl(room))
  } finally {
    openingInvite = false
    if (pendingRoom) queueInvite(pendingRoom)
  }
}

function queueInvite(room) {
  if (room) pendingRoom = room
  void deliverInvite().catch(() => {})
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('open-url', (event, url) => {
    event.preventDefault()
    const room = roomFromLink(url)
    if (room) queueInvite(room)
  })
  app.on('second-instance', (_event, argv) => queueInvite(argv.map(roomFromLink).find(Boolean)))
  app.on('activate', () => { if (!mainWindow) queueInvite() })
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
  void app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('io.iconnect.desktop')
    protocol.handle('iconnect-app', serveLocal)
    setupPermissions()
    setupPicker()
    ready = true
    createWindow()
  })
}
