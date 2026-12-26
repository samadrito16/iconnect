# iConnect desktop

The desktop app bundles the same iConnect interface and WebRTC implementation as the website in a local Electron window. It has no local web server. An internet connection and a shared Firebase project still handle room membership and call signaling. The desktop app and website can call each other when they use the same Firebase project.

## Configure a build

1. Use Node.js 22.12 or later and npm. Use macOS to build the DMG and Windows to build the NSIS installer.
2. Set up Firebase Anonymous Auth and deploy the database rules as described in the [project README](../README.md#connect-a-firebase-project). Copy `desktop/renderer-config.example.json` to `desktop/renderer-config.json`. Fill in the five fields from the Firebase web app and Realtime Database, and set `turnEndpoint` to the Worker URL ending in `/turn-credentials`. These values go into the app bundle. Supply public web configuration only, with no service account files, private keys, or TURN credentials. The desktop renderer builder does not load dotenv files.
3. Optionally set `webInviteUrl` to the HTTPS address of an iConnect web deployment that uses the same Firebase project. Leave it blank for desktop-only invitations. If a Firebase API key has website referrer restrictions, verify that anonymous sign-in works in the packaged desktop app. It does not originate from the hosted website.

From the repository root, once dependency downloads are allowed:

```sh
npm ci
npm ci --prefix desktop
npm --prefix desktop run fetch:electron
npm --prefix desktop run build:renderer
npm --prefix desktop start
```

The separate desktop package locks **Electron 45.8.2**, **electron-builder 26.18.0**, and their dependencies. The first build can download Electron and the platform packaging tools. The source launch can check the window and media controls, but test operating-system invite registration from an installed build.

## Package locally

Run the appropriate command after building the renderer. These commands create artifacts under `desktop/release/`.

| Target | Command | Output |
| --- | --- | --- |
| macOS Apple Silicon | `npm --prefix desktop run package:mac -- --arm64` | DMG |
| macOS Intel | `npm --prefix desktop run package:mac -- --x64` | DMG |
| Windows x64 | `npm --prefix desktop run package:win -- --x64` | NSIS setup EXE |
| Windows ARM64 | `npm --prefix desktop run package:win -- --arm64` | NSIS setup EXE |

Use macOS 13 or later or a supported 64-bit Windows 10/11 installation. These targets do not cover 32-bit Windows. Distributing a macOS download outside the App Store typically requires Developer ID Application signing, Apple notarization credentials, and the Xcode command-line tools. Windows signing requires a suitable code-signing certificate or service. Unsigned or unnotarized builds can trigger OS trust prompts or be blocked by managed devices. See [Electron system support](https://www.electronjs.org/docs/latest/breaking-changes/), [macOS packaging](https://www.electron.build/v26/docs/mac/), and [NSIS packaging](https://www.electron.build/v26/docs/nsis/).

For a local Apple Silicon build without a signing certificate, run `CSC_IDENTITY_AUTO_DISCOVERY=false npm --prefix desktop run package:mac -- --arm64 --config.mac.identity=- --config.mac.notarize=false --config.mac.hardenedRuntime=false`. This produces an ad hoc signed DMG for local checks. The local override lets macOS load the Electron framework under the ad hoc signature. Use the default hardened runtime with Developer ID signing and notarization for distribution.

Without a Windows computer, build on a Windows CI runner with the same commands and retain `desktop/release/*.exe` as a build artifact. Packaging does not verify installation, invite registration, or media permissions on Windows.

The **Windows desktop x64** GitHub Actions workflow is manually triggered. Once reviewed and committed to the default branch, it can be started from the Actions tab. It installs the locked dependencies, reads the five public Firebase web fields from the deployed site, builds the renderer and uploads the NSIS installer as `iConnect-windows-x64`. It uses no repository secrets or signing credentials. If the site's bundle format changes or the fields fail validation, the build stops. Windows signing and installation checks remain separate.

## Invitations and media

- Use **Copy invite** in a call (or share the 4-digit **Team ID** from **Settings → Meeting**). Builds with a web invite URL copy an HTTPS link that guests can open in their browser. A valid web invite shows **Open in desktop app**. Without a web URL, the desktop app copies an `iconnect://join?room=…` link. Some messaging apps only make HTTPS links clickable. Guests can enter the 4-digit Team code in the desktop lobby or open the invite link directly.
- An installed app can open an invite whether the app is closed or already running. Opening a different invite prompts before replacing a room already on screen. Opening a link brings up the lobby and still requires the guest to join.
- Camera and microphone follow OS privacy permissions. macOS also requires Screen Recording or Screen & System Audio Recording permission for sharing windows and displays. If permission is granted after launch, macOS may ask you to restart the app.
- In the desktop picker, choose a display or window. On Windows, **Include system audio** is optional and shares system output, which can include other app sounds. The macOS picker shares video only. The microphone remains a separate call control on both platforms. The desktop picker handles displays and windows. To pick a single browser tab, present from the website in a browser with tab sharing.
- The desktop build uses WebRTC and connects to Firebase Realtime Database over WebSocket. Set `turnEndpoint` in `desktop/renderer-config.json` to the deployed Worker URL ending in `/turn-credentials`. It enables Cloudflare SFU media and TURN relay fallback. Keep provider secrets on the Worker. Networks that block WebSockets can prevent calls. [Cloudflare setup](../README.md#cloudflare-realtime)

Before distributing artifacts, install them on each target OS. Verify cold and warm invite opening, clipboard or pasted invites, a call between desktop and web users, camera and mic permission prompts, and screen sharing with cancellation and stop. Check Windows system audio and test signed artifacts separately.
