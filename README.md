<p align="center">
  <img src="public/iconnect-logo.svg" alt="iConnect logo" width="112" height="112" />
</p>

<h1 align="center">iConnect</h1>

iConnect is a browser-based room for up to four people. Share an invite link, join with a camera and microphone, and present one screen while everyone's cameras remain available. Firebase exchanges signaling data. Browsers send media over WebRTC in a full mesh. The app has no recording feature.

## Appearance

The interface uses a light, translucent glass style on macOS and Windows in browsers that support backdrop blur. Browsers without blur support, and browsers that expose a reduced transparency preference, use an opaque surface automatically. The effect is drawn with web styles and does not require a native desktop app.

## Desktop app

See the [desktop build guide](desktop/README.md) for the macOS DMG and Windows installer, room links, and media permissions.

## Run locally

Use Node.js 22.12+ with npm. For the Firebase emulators, install JDK 25+ and point your shell's Java installation at it. Node 22 or 24 is recommended for Firebase CLI compatibility.

```sh
npm ci
npm run emulators
```

In a second terminal, run:

```sh
npm run dev:emulator
```

Open the localhost URL printed by Vite. Create a room and use its invite link in another browser or an incognito window. The emulator mode uses the local Auth and Realtime Database emulators. It does not require a Firebase account. External STUN and TURN are disabled in emulator mode.

## Connect a Firebase project

1. Create a Firebase project on the Spark plan and register a web app.
2. Enable the **Anonymous** sign-in provider under Authentication.
3. Create a Realtime Database in locked mode. Copy the exact database URL for its region.
4. Copy `.env.example` to `.env.local`. Fill in the five Firebase values using the web app configuration and the database URL. Leave the TURN endpoint empty until the private Worker is deployed.
5. Authenticate the Firebase CLI and deploy the rules to your project. Replace `YOUR_PROJECT_ID` with the project ID you configured.

```sh
npx firebase login
npx firebase deploy --only database --project YOUR_PROJECT_ID
npm run dev
```

Firebase's web configuration is public. The included rules control access. Invite links grant admission to anyone who has the link, subject to the four-person limit. Treat links as private. An empty room link can start a fresh call. Generate a new link when the group changes.

## Host over HTTPS

Run `npm run build` to create `dist/`. For Cloudflare Pages, use `npm run build` as the build command, `dist` as the output directory, and set the same Firebase web values in the site's build variables. Any static HTTPS host works. The included `public/_headers` file configures basic headers on Cloudflare Pages.

Open the HTTPS site on the laptop and send the invite link to the phone. A phone cannot use its camera or microphone from an ordinary HTTP address on your LAN. Localhost is a secure-context exception on the device that serves the app. See the [browser media capture requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia).

## Turnix relay

iConnect uses [Turnix](https://turnix.io/docs/getting-started/quickstart) for STUN and temporary TURN credentials. New peers first try direct ICE. If that attempt does not connect within about five seconds, the app installs TURN and restarts ICE. A failed ICE state can trigger fallback sooner. Restricted networks may need the relay. Without a configured credential endpoint, the app can still attempt direct connections. Reload both peers to use the same connection behavior.

The Cloudflare Worker in `worker/` hosts the private credential endpoint. It verifies the Firebase identity and room seat, rate-limits requests and calls Turnix from the server. The Turnix API token must stay in a Worker secret. Never put it in a Vite variable, desktop configuration or GitHub.

1. Set `APP_ORIGIN`, `FIREBASE_PROJECT_ID` and `FIREBASE_DATABASE_URL` in `worker/wrangler.jsonc` to match your deployment. Use distinct rate-limit namespace IDs within the Cloudflare account.
2. Sign in and deploy the Worker. Enter the Turnix project API token when prompted for the secret.

```sh
npx wrangler login
npx wrangler deploy --config worker/wrangler.jsonc
npx wrangler secret put TURNIX_API_TOKEN --config worker/wrangler.jsonc
```

3. Set `VITE_TURN_ENDPOINT` to the Worker HTTPS URL ending in `/turn-credentials`, then rebuild. For GitHub Pages, set the URL as the repository Actions variable `VITE_TURN_ENDPOINT` and run the Pages workflow. The URL is public and contains no secret.
4. For a desktop build, set `turnEndpoint` in the local `desktop/renderer-config.json` to the same URL. The Worker accepts the desktop app origin as well as the configured web origin.

The Worker issues one-hour credentials. The app refreshes them when needed. If the usage limit is reached, relay issuance stops until the provider allows it again. Check the [Turnix plan limits](https://turnix.io/docs/concepts/usage-limits) and monitor usage. A connection using the relay shows **Relay** in the `?stats=1` overlay.

For local Worker testing, put `TURNIX_API_TOKEN` in the ignored `worker/.dev.vars` file. Run the Worker with `npx wrangler dev --config worker/wrangler.jsonc --var APP_ORIGIN:http://localhost:5173`. Set `VITE_TURN_ENDPOINT=http://localhost:8787/turn-credentials` in `.env.local` and run `npm run dev`. Use a real Firebase project for this test. Emulator mode does not call the Worker.

**Cost.** Firebase and Worker hosting have their own plan limits. Check the [Firebase pricing](https://firebase.google.com/pricing), [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and Turnix dashboard before enabling paid plans. Rate limits restrict credential issuance and do not cap relay traffic.

## Call behavior

- Join after checking your selected devices. You can turn the camera or microphone on from a room if you joined without enabling them.
- Select **Share screen** to pick a tab, window, or display. Enable the browser’s **Share audio** option when offered. Sharing a browser tab is usually the most reliable way to include its sound. System audio can include other call participants and notifications. Your camera and microphone stay separate. Phones can watch and may lack the capability to present.
- Screen sharing requests text detail and asks the encoder to preserve resolution (`maintain-resolution`). The default target is 30 FPS, Auto resolution (1440p on a MacBook) and a 6 Mbps bitrate ceiling per peer; **Auto** scales the MacBook capture down to 1440p and **Native (source size)** keeps the full source size. Fixed sizes preserve the source aspect ratio and scale down at the sender when needed. Under sustained packet loss the sender lowers its resolution, frame-rate and bitrate ceiling adaptively and restores them after the path recovers. Changing any screen setting or codec resets that adaptation. A four-person room can send the screen to three peers.
- Browsers adapt the actual resolution and frame rate to the capture source, encoder and network. A speed test measures a different path from the WebRTC connection. The **WebRTC path estimate** covers outgoing RTP on the selected peer connection and can differ from the speed test. A slow relay may need a different network or a connection retry. Use the zoom control on the shared screen to enlarge text and scroll to pan. Some browsers require stopping and restarting sharing to apply capture changes.

### Share connection diagnostics

1. Join a call and select **Share screen**. Keep the shared content moving or scroll a document for several seconds.
2. Select **Show stats** at the top of the call. You can also enable **Settings → Codec & diagnostics → Show connection stats**.
3. Select **Copy diagnostics** in the Connection stats panel and paste the report into chat. If clipboard access is unavailable, select and copy the displayed report manually.
4. Ask the viewer to do the same if the received picture is blurry. Select **Hide stats** to close the panel.

Reports omit room links, participant names and network addresses. They include the current screen settings, selected route, RTT, path estimate, stream dimensions, FPS, bitrate, codec and available encoder and limitation information. Open **ICE connection details** to see candidate types gathered, sent, received, applied or rejected, along with browser-reported direct and relay pair states. Failed direct types are grouped by local type, remote type and protocol when the browser exposes them. Errors include ICE server codes and candidate application error names without addresses or credentials. Browser support varies, and failed checks may be omitted from browser stats. The `stats=1` URL parameter also opens the panel.

For a relay investigation, copy diagnostics from both devices while they are in the same call. The counters cover the current peer connection. Candidate counts can include multiple gathering rounds after an ICE restart.
- Leaving stops local tracks immediately. Firebase disconnect cleanup releases the room seat after the service detects a lost tab.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Could not join | Confirm Anonymous Auth is enabled, the database URL is correct and the rules were deployed to the same project. |
| Room full | Wait for a free seat or create another room. An abrupt disconnect can take time to detect. |
| The phone cannot connect to a specific peer | Retry that peer. Test another Wi-Fi network or configure the optional TURN endpoint for restricted networks. |
| No camera or mic | Open the app over HTTPS and check site permissions. Use the lobby to pick a different device. |
| Camera is blurry | Check available upload bandwidth and camera settings. Small rooms and reliable uplinks reduce pressure on the device. |
| Share button unavailable | Wait for the presenter to finish or open the room in a desktop browser with display capture support. |
| No shared audio | Stop sharing and select a browser tab with its audio option enabled. Window and system audio depend on the browser and operating system. If playback is blocked, select **Play shared audio** on the viewer. |
| Screen text is blurry | Check capture and sent resolution, the WebRTC limit and relay latency in `?stats=1`. A constrained relay can reduce frame rate or image quality. The bitrate setting is a ceiling. |
| TURN unavailable | Check the Worker origin, Firebase project, database URL and Turnix Worker secret configuration. |

## Verification

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run test:rules
npx playwright install chromium
npm run test:e2e
```

Tests start their own emulators. Stop the development emulators first. Set `ICONNECT_CHROMIUM_PATH` to use an existing Chromium executable. The browser tests simulate capture and require no devices or cloud accounts. Use the [device checklist](tests/device-checklist.md) for phone, native picker and real relay checks.
