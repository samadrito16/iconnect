const env = import.meta.env
declare const __ICONNECT_DESKTOP_CONFIG__: {
  firebase: { apiKey: string; authDomain: string; databaseURL: string; projectId: string; appId: string }
  webInviteUrl: string
  turnEndpoint?: string
}
const desktop = typeof __ICONNECT_DESKTOP_CONFIG__ === 'undefined' ? undefined : __ICONNECT_DESKTOP_CONFIG__
export const desktopApp = Boolean(desktop)
export const desktopWebInvite = desktop?.webInviteUrl
export const emulator = env.MODE === 'emulator'
export const firebaseConfig = emulator ? {
  apiKey: 'local-emulator',
  projectId: 'demo-iconnect',
  databaseURL: 'https://demo-iconnect-default-rtdb.firebaseio.com',
} : desktop?.firebase ?? {
  apiKey: env.VITE_FIREBASE_API_KEY,
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN,
  databaseURL: env.VITE_FIREBASE_DATABASE_URL,
  projectId: env.VITE_FIREBASE_PROJECT_ID,
  appId: env.VITE_FIREBASE_APP_ID,
}

export const stun: RTCIceServer[] = emulator ? [] : [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
]

export const turnEndpoint: string | undefined = emulator ? undefined : desktop?.turnEndpoint || env.VITE_TURN_ENDPOINT
export const linkPreviewEndpoint: string | undefined = turnEndpoint ? new URL('/link-preview', turnEndpoint).href : undefined
export const teamCodeEndpoint: string | undefined = emulator ? '/__emulator/team-code' : turnEndpoint ? new URL('/team-code', turnEndpoint).href : undefined

export function setupError() {
  if (!firebaseConfig.apiKey || !firebaseConfig.projectId || !firebaseConfig.databaseURL) {
    return 'Firebase configuration is missing. Follow the README to set up this app.'
  }
  if (!emulator && !turnEndpoint) {
    return 'The Cloudflare Worker endpoint is missing. Follow the README to set up this app.'
  }
  if (turnEndpoint) {
    let url: URL
    try { url = new URL(turnEndpoint) } catch { return 'The TURN credential endpoint must be a valid URL.' }
    const localDev = env.DEV && !desktop && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)
    if ((!localDev && url.protocol !== 'https:') || url.username || url.password ||
        url.pathname !== '/turn-credentials' || url.search || url.hash) {
      return 'The TURN credential endpoint must be an HTTPS /turn-credentials URL.'
    }
  }
  return undefined
}
