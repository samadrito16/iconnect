import { deleteApp, initializeApp } from 'firebase/app'
import { connectAuthEmulator, initializeAuth, inMemoryPersistence } from 'firebase/auth'
import { connectDatabaseEmulator, getDatabase, goOffline } from 'firebase/database'
import { emulator, firebaseConfig } from '../config'

export function openFirebase() {
  const app = initializeApp(firebaseConfig, crypto.randomUUID())
  const auth = initializeAuth(app, { persistence: inMemoryPersistence })
  const db = getDatabase(app)
  if (emulator) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true })
    connectDatabaseEmulator(db, '127.0.0.1', 9000)
  }
  return {
    auth,
    db,
    close() {
      goOffline(db)
      void deleteApp(app).catch(() => {})
    },
  }
}
