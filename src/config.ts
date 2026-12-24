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

export const stun: RTCIceServer[] = emulator ? [] : [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] },
]

const defaultTurn = ['turn:free.expressturn.com:3478', '000000002113479908', 'cDMbIBj3qMsXT1jc5KK4ORy47OQ='] as const
const turn = [env.VITE_TURN_URL, env.VITE_TURN_USERNAME, env.VITE_TURN_CREDENTIAL]

export function expandTurnUrls(rawUrl: string) {
  return rawUrl.split(',').map(item => item.trim()).filter(Boolean).flatMap(url =>
    /^turn:/i.test(url) && !/\?transport=/i.test(url)
      ? [`${url}?transport=udp`, `${url}?transport=tcp`]
      : [url],
  )
}

export function buildManualTurn(url?: string, username?: string, credential?: string): RTCIceServer[] {
  if (!url || !username || !credential) return []
  const urls = expandTurnUrls(url)
  return urls.length ? [{ urls, username, credential }] : []
}

export const turnEndpoint: string | undefined = emulator || desktop ? undefined : env.VITE_TURN_ENDPOINT
export const manualTurn: RTCIceServer[] = emulator
  ? []
  : turn.every(Boolean)
    ? buildManualTurn(turn[0], turn[1], turn[2])
    : !turn.some(Boolean) && !turnEndpoint
      ? buildManualTurn(defaultTurn[0], defaultTurn[1], defaultTurn[2])
      : []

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
  if (turn.every(Boolean) && !expandTurnUrls(turn[0]).every(url => /^turns?:/.test(url))) {
    return 'The manual TURN URL must begin with turn: or turns:.'
  }
  return undefined
}
