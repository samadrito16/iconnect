<p align="center">
  <img src="public/iconnect-logo.svg" alt="iConnect logo" width="112" height="112" />
</p>

<h1 align="center">iConnect</h1>

iConnect is a browser-based room for up to four people. Share an invite link or 4-digit Team code, join with a camera and microphone, chat with drag-and-drop media sharing and link previews, and present one screen while everyone's cameras remain available. Firebase manages presence and WebRTC signaling. Every call sends camera, microphone, screen video and screen audio through Cloudflare Realtime SFU. Cloudflare TURN provides relay fallback. The app has no recording feature.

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
4. Copy `.env.example` to `.env.local`. Fill in the five Firebase values using the web app configuration and the database URL. Set the Worker endpoint after deploying it.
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

## Cloudflare Realtime

Every new room uses the SFU automatically. Firebase manages the four seats, Team codes and presenter ownership. Peer connections carry chat and files. Room links and Team codes still identify the meeting for participants. No room allowlist or Firebase transport setting is required.

1. Create a Cloudflare Realtime SFU app and TURN key. Set `SFU_APP_ID`, `SFU_APP_SECRET`, `TURN_KEY_ID` and `TURN_KEY_API_TOKEN` as Worker secrets. Keep these values off the client and out of source control. See the [SFU setup](https://developers.cloudflare.com/realtime/sfu/get-started/) and [TURN credential guide](https://developers.cloudflare.com/realtime/turn/generate-credentials/).
2. Set the allowed web origins, Firebase project ID and database URL in `worker/wrangler.jsonc`. Use distinct rate-limit namespace IDs in your Cloudflare account. Deploy the Worker and its Durable Object binding.

```sh
npx wrangler deploy --config worker/wrangler.jsonc
npx wrangler secret put SFU_APP_ID --config worker/wrangler.jsonc
npx wrangler secret put SFU_APP_SECRET --config worker/wrangler.jsonc
npx wrangler secret put TURN_KEY_ID --config worker/wrangler.jsonc
npx wrangler secret put TURN_KEY_API_TOKEN --config worker/wrangler.jsonc
npx firebase deploy --only database --project YOUR_PROJECT_ID
```

3. Set `VITE_TURN_ENDPOINT` to the Worker HTTPS URL ending in `/turn-credentials` and build the web app. Set the desktop `turnEndpoint` to the same URL. Deploy the updated clients. Older clients must update to join new meetings. Existing legacy seats can leave or update their media status while the room drains.
4. Create a room normally and join from another browser. Open `?stats=1` and check **Connection stats** for the SFU route. Test screen video and audio, chat and file transfer. Test a restricted network to confirm TURN relay fallback.

For local Worker testing, put the four secrets in the ignored `worker/.dev.vars` file. Run `npx wrangler dev --config worker/wrangler.jsonc --var APP_ORIGIN:http://localhost:5173` and set `VITE_TURN_ENDPOINT=http://localhost:8787/turn-credentials` in `.env.local`. Use a real Firebase project for this test. Emulator mode uses local peer connections and does not call the Worker.

**Cost.** Cloudflare Realtime shares a 1,000 GB monthly egress allowance across SFU and TURN, with a per-GB charge above it. There is no application spending cutoff. Monitor [Billable Usage](https://developers.cloudflare.com/billing/manage/billable-usage/) and [Realtime pricing](https://developers.cloudflare.com/realtime/sfu/platform/pricing/). Firebase, Workers and Durable Objects have separate limits and pricing.

## Call behavior

- Join after checking your selected devices. Enter a **4-digit Team code** in the Lobby (or open an invite link directly) to join an existing call, or leave it blank to create a new room. When a meeting starts, a 4-digit **Team ID** is generated and shown at the bottom of **Settings → Meeting** with a copy button. You can turn the camera or microphone on from a room if you joined without enabling them.
- Open **Chat** from the call dock to send text messages, share links with automatic WhatsApp-style preview cards (fetched via the Worker `/link-preview` endpoint), or drag and drop any image, video, audio file, or document (up to 10 MB per file) anywhere onto the call window to share it peer-to-peer. Chat history and shared files stay in memory for the call and are discarded when you leave.
- Select **Share screen** to pick a tab, window, or display. Enable the browser’s **Share audio** option when offered. Sharing a browser tab is usually the most reliable way to include its sound. System audio can include other call participants and notifications. Your camera and microphone stay separate. Phones can watch and may lack the capability to present.
- Screen sharing defaults to **Balanced** in **Settings → Screen sharing**. Choose **Text clarity** for crisp VP9 encoding up to 1440p at 30 fps (falling back to H.264 if CPU-constrained). Choose **Motion** for smoother video when the connection permits. The automatic frame-rate target is 60 FPS for Balanced and Motion, and 30 FPS for Text clarity. The shared screen and camera have separate upload limits, each split across viewers. The defaults are 15 Mbps for the shared screen and 5 Mbps for the camera. The **During screen share** camera setting can lower the camera limit, and the shared screen gets higher sender priority. Choose **Native (source size)** or a fixed resolution as needed.
- Browsers adapt the actual resolution and frame rate to the capture source, encoder and network. A speed test measures a different path from the WebRTC connection. Add `?stats=1` and open **Connection stats** in the call header to compare sent and received resolution, FPS, bitrate, codec, route and the browser’s upload estimate. A slow relay may need a different network or a connection retry. Some browsers require stopping and restarting sharing to apply capture changes.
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
| Screen text is blurry | Use **Text clarity**, check sent resolution and relay latency in `?stats=1`, and try another network if the relay is constrained. The bitrate setting is a ceiling. |
| TURN unavailable | Check the Worker origin, Firebase project, database URL and Cloudflare Worker TURN key configuration. |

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
