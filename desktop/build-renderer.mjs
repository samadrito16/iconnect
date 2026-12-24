import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

const root = fileURLToPath(new URL('../', import.meta.url))
const configPath = process.argv[2] ?? new URL('./renderer-config.json', import.meta.url)
const outDir = process.argv[3] ?? fileURLToPath(new URL('./app/renderer/', import.meta.url))

function httpsUrl(value, field) {
  let url
  try { url = new URL(value) } catch { throw new Error(`Set ${field} to a valid HTTPS URL.`) }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error(`Set ${field} to an HTTPS URL without credentials, a query or a fragment.`)
  }
  return url
}

const config = JSON.parse(await readFile(configPath, 'utf8'))
const firebase = {}
for (const key of ['apiKey', 'authDomain', 'databaseURL', 'projectId', 'appId']) {
  const value = config.firebase?.[key]
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Set firebase.${key} in the desktop configuration.`)
  firebase[key] = value.trim()
}
const database = httpsUrl(firebase.databaseURL, 'firebase.databaseURL')
if (!/\.(firebaseio\.com|firebasedatabase\.app)$/.test(database.hostname) || database.port || database.pathname !== '/') {
  throw new Error('Set firebase.databaseURL to the root URL of the Firebase Realtime Database.')
}
// The desktop content policy allows the SDK's WebSocket transport and blocks JSONP.
database.protocol = 'wss:'
firebase.databaseURL = database.href
const webInviteUrl = config.webInviteUrl ? httpsUrl(config.webInviteUrl, 'webInviteUrl').href : ''
const turnEndpoint = config.turnEndpoint ? httpsUrl(config.turnEndpoint, 'turnEndpoint').href : ''
if (turnEndpoint && new URL(turnEndpoint).pathname !== '/turn-credentials') {
  throw new Error('Set turnEndpoint to the Worker /turn-credentials URL.')
}

await build({
  root,
  configFile: false,
  envFile: false,
  envPrefix: [],
  base: './',
  plugins: [react(), tailwindcss()],
  define: {
    __ICONNECT_DESKTOP_CONFIG__: JSON.stringify({ firebase, webInviteUrl, turnEndpoint }),
  },
  build: { outDir, emptyOutDir: true },
})
await writeFile(join(outDir, 'turn-endpoint.json'), JSON.stringify({ turnEndpoint }))
