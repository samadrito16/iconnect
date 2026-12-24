const env = import.meta.env
declare const __ICONNECT_DESKTOP_CONFIG__: {
  firebase: { apiKey: string; authDomain: string; databaseURL: string; projectId: string; appId: string }
  webInviteUrl: string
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

export const stun: RTCIceServer[] = emulator ? [] : [{ urls: 'stun:stun.l.google.com:19302' }]

const turn = [env.VITE_TURN_URL, env.VITE_TURN_USERNAME, env.VITE_TURN_CREDENTIAL]
export const manualTurn: RTCIceServer[] = !emulator && !desktop && turn.every(Boolean) ?
  [{ urls: turn[0], username: turn[1], credential: turn[2] }] : []
export const turnEndpoint: string | undefined = emulator || desktop ? undefined : env.VITE_TURN_ENDPOINT

export function setupError() {
  if (!firebaseConfig.apiKey || !firebaseConfig.projectId || !firebaseConfig.databaseURL) {
    return 'Firebase configuration is missing. Follow the README to set up this app.'
  }
  if (!emulator && !desktop && turn.some(Boolean) && !turn.every(Boolean)) {
    return 'Provide all three manual TURN settings or leave them blank.'
  }
  if (turnEndpoint && !/^https:\/\//.test(turnEndpoint)) {
    return 'The TURN credential endpoint must use HTTPS.'
  }
  if (manualTurn.length && !/^turns?:/.test(turn[0])) {
    return 'The manual TURN URL must begin with turn: or turns:.'
  }
  return undefined
}
