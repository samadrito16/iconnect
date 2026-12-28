import { initializeApp, type FirebaseApp } from 'firebase/app'
import { browserSessionPersistence, connectAuthEmulator, initializeAuth, type Auth } from 'firebase/auth'
import { connectDatabaseEmulator, getDatabase, goOffline, goOnline, type Database } from 'firebase/database'
import { emulator, firebaseConfig } from '../config'

const TAB_APP_KEY = 'iconnect-firebase-app'
let activeService: { key: string; app: FirebaseApp; auth: Auth; db: Database; refs: number } | undefined

function tabAppName() {
  if (typeof sessionStorage === 'undefined') return crypto.randomUUID()
  let appName = sessionStorage.getItem(TAB_APP_KEY)
  if (!appName) {
    appName = crypto.randomUUID()
    sessionStorage.setItem(TAB_APP_KEY, appName)
  }
  return appName
}

export function openFirebase() {
  const key = JSON.stringify(firebaseConfig)
  if (!activeService || activeService.key !== key) {
    const app = initializeApp(firebaseConfig, tabAppName())
    const auth = initializeAuth(app, { persistence: browserSessionPersistence })
    const db = getDatabase(app)
    if (emulator) {
      connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
      connectDatabaseEmulator(db, '127.0.0.1', 9000)
    }
    activeService = { key, app, auth, db, refs: 0 }
  }
  const current = activeService
  if (current.refs === 0) goOnline(current.db)
  current.refs += 1
  let closed = false
  return {
    auth: current.auth,
    db: current.db,
    close() {
      if (closed) return
      closed = true
      current.refs = Math.max(0, current.refs - 1)
      if (current.refs === 0) goOffline(current.db)
    },
  }
}
