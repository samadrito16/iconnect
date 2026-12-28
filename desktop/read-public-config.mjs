import { writeFile } from 'node:fs/promises'

const site = 'https://samadrito16.github.io/iconnect/'
const response = await fetch(site)
if (!response.ok) throw new Error('Public site unavailable')
const html = await response.text()
const script = html.match(/<script[^>]+src="([^"]+\.js)"/)?.[1]
if (!script) throw new Error('Public bundle not found')
const asset = new URL(script, site)
if (asset.origin !== new URL(site).origin || !asset.pathname.startsWith('/iconnect/assets/')) {
  throw new Error('Unexpected bundle location')
}
const bundle = await fetch(asset)
if (!bundle.ok) throw new Error('Public bundle unavailable')
const source = await bundle.text()
const fields = {
  apiKey: 'VITE_FIREBASE_API_KEY',
  authDomain: 'VITE_FIREBASE_AUTH_DOMAIN',
  databaseURL: 'VITE_FIREBASE_DATABASE_URL',
  projectId: 'VITE_FIREBASE_PROJECT_ID',
  appId: 'VITE_FIREBASE_APP_ID',
}
const firebase = {}
for (const [field, name] of Object.entries(fields)) {
  const envValue = process.env[name]
  if (envValue) {
    firebase[field] = envValue
  } else {
    const match = source.match(new RegExp('(?:^|[,\\x7b])' + name + ':("(?:[^"\\\\]|\\\\.)*")'))
    if (!match) throw new Error('Public Firebase field unavailable: ' + field)
    firebase[field] = JSON.parse(match[1])
  }
}
if (!/^AIza[\w-]{30,}$/.test(firebase.apiKey) ||
    !/^[a-z0-9-]+\.firebaseapp\.com$/.test(firebase.authDomain) ||
    !/^https:\/\/[a-z0-9.-]+\.(firebaseio\.com|firebasedatabase\.app)\/?$/.test(firebase.databaseURL) ||
    !/^[a-z0-9-]+$/.test(firebase.projectId) ||
    !/^1:\d+:web:[0-9a-f]+$/.test(firebase.appId)) {
  throw new Error('Public Firebase configuration failed validation')
}
const turnEndpoint = process.env.ICONNECT_TURN_ENDPOINT || ''
if (turnEndpoint) {
  const url = new URL(turnEndpoint)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/turn-credentials') throw new Error('Invalid public TURN endpoint URL')
}
const output = process.argv[2] ?? new URL('./renderer-config.json', import.meta.url)
await writeFile(output, JSON.stringify({ firebase, webInviteUrl: site, turnEndpoint }), { mode: 0o600 })
console.log('Prepared desktop configuration from the public site.')
