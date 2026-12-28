import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { TeamCodeDirectory } from './worker/src/teamCodes'

function emulatorTeamCodePlugin(): Plugin {
  const store = new Map<string, unknown>()
  let alarm: number | null = null
  const directory = new TeamCodeDirectory({
    storage: {
      get: async <T>(key: string) => store.get(key) as T | undefined,
      put: async <T>(key: string, value: T) => { store.set(key, value) },
      delete: async (key: string) => store.delete(key),
      list: async <T>({ prefix = '' }: { prefix?: string } = {}) => {
        const result = new Map<string, T>()
        for (const [key, value] of store) {
          if (key.startsWith(prefix)) result.set(key, value as T)
        }
        return result
      },
      getAlarm: async () => alarm,
      setAlarm: async value => { alarm = value },
    },
  })
  return {
    name: 'iconnect-emulator-team-code',
    configureServer(server) {
      server.middlewares.use('/__emulator/team-code', (req, res, next) => {
        if (req.method !== 'POST') return next()
        const chunks: Buffer[] = []
        req.on('data', chunk => chunks.push(chunk as Buffer))
        req.on('end', () => {
          void (async () => {
            try {
              const input = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
                action?: unknown; code?: unknown; room?: unknown; uid?: unknown
              }
              const payload = input.action === 'issue'
                ? { action: 'issue', room: input.room, uid: typeof input.uid === 'string' && input.uid ? input.uid : 'emulator' }
                : input
              const response = await directory.fetch(new Request('https://emulator.local/team-code', {
                method: 'POST',
                body: JSON.stringify(payload),
              }))
              res.statusCode = response.status
              res.setHeader('Content-Type', 'application/json')
              res.end(await response.text())
            } catch {
              res.statusCode = 400
              res.setHeader('Content-Type', 'application/json')
              res.end(JSON.stringify({ error: 'Invalid team-code request' }))
            }
          })()
        })
      })
    },
  }
}

export default defineConfig(({ command, mode }) => ({
  plugins: [react(), tailwindcss(), ...(command === 'serve' && mode === 'emulator' ? [emulatorTeamCodePlugin()] : [])],
  envPrefix: ['VITE_FIREBASE_', 'VITE_TURN_ENDPOINT'],
}))
