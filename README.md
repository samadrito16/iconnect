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

Open the localhost URL printed by Vite. Create a room and use its invite link in another browser or an incognito window. The emulator mode uses the local Auth and Realtime Database emulators. It does not require a Firebase account. Google STUN and TURN are disabled in emulator mode.

## Connect a Firebase project

1. Create a Firebase project on the Spark plan and register a web app.
2. Enable the **Anonymous** sign-in provider under Authentication.
3. Create a Realtime Database in locked mode. Copy the exact database URL for its region.
4. Copy `.env.example` to `.env.local`. Fill in the five Firebase values using the web app configuration and the database URL. Leave the TURN fields empty for direct connections.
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

## Optional Cloudflare TURN fallback

The default build attempts direct connectivity with the [Google STUN endpoint](https://webrtc.org/getting-started/peer-connections) `stun:stun.l.google.com:19302`. Some mobile or restricted networks require a relay.

1. Create a Realtime TURN key in Cloudflare and keep the key secret private.
2. Set `APP_ORIGIN` to your frontend's exact HTTPS origin, without a trailing slash. Set `FIREBASE_PROJECT_ID` and `FIREBASE_DATABASE_URL` to the same values used by the frontend in `worker/wrangler.jsonc`. The two rate-limit namespace IDs should be unique within your account.
3. From the project directory, configure Worker secrets and deploy the Worker.

```sh
npx wrangler secret put TURN_KEY_ID --config worker/wrangler.jsonc
npx wrangler secret put TURN_KEY_API_TOKEN --config worker/wrangler.jsonc
npx wrangler deploy --config worker/wrangler.jsonc
```

4. Set `VITE_TURN_ENDPOINT` to the deployed Worker URL with `/turn-credentials` appended, then rebuild the frontend. For GitHub Pages, set it as a repository Actions variable. The Worker verifies the Firebase identity and seat, applies rate limits and issues credentials that last 20 minutes. Connected peers periodically renew credentials when needed.

For a short local test with a provider such as ExpressTURN, save `VITE_TURN_URL`, `VITE_TURN_USERNAME`, and `VITE_TURN_CREDENTIAL` in the gitignored `.env.development.local` file and run `npm run dev`. Include the `turn:` scheme in the URL. The development server exposes those credentials to its browser clients, so keep the server local. A connected call shows **Relay** in the `?stats=1` overlay when it uses TURN. Production builds use `VITE_TURN_ENDPOINT` to obtain credentials at runtime. [Cloudflare credential documentation](https://developers.cloudflare.com/realtime/turn/generate-credentials/)

**Cost.** The default uses static hosting and Firebase signaling within their free-tier limits. Firebase Spark lists 100 concurrent Realtime Database connections, 1 GB stored and 10 GB downloaded per month. Cloudflare's optional relay has a shared 1,000 GB monthly Realtime egress allowance and charges $0.05 per additional GB. Rate limits protect issuance and do not cap egress. Monitor usage if you enable the relay. [Firebase pricing](https://firebase.google.com/pricing). [Cloudflare Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/).

## Call behavior

- Join after checking your selected devices. You can turn the camera or microphone on from a room if you joined without enabling them.
- Select **Share screen** to pick a tab, window, or display. Your camera stays separate. Shared audio depends on the selected source and browser. Phones can watch the screen and may lack the browser capability to present.
- The app requests 1080p at 30 FPS and caps each video sender at 3.5 Mbps where supported. Four participants can require up to 21 Mbps of presenter upload before audio and overhead. Browsers and hardware determine the delivered resolution. The app reduces frame rate first when possible and recovers quality as conditions improve.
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
| No shared audio | Select a source with browser audio support and enable the audio option in the picker when available. |
| TURN unavailable | Check the Worker origin, Firebase project, database URL and key configuration. |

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
