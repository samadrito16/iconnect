# iConnect Codebase Audit: Scalability, Security & Code Polish

**Audit scope:** Static review of `src/`, `worker/`, `desktop/`, `database.rules.json`, `public/_headers`, `firebase.json`, and `.github/workflows/`, plus local execution of `npm run lint`, `npm run typecheck`, and `npm test` (`8` test files, `55/55` tests passing).

> [!NOTE]
> **Verification boundaries:** `npm audit --audit-level=high` could not reach `registry.npmjs.org` in the offline sandbox, and `npm run test:rules` / `npm run test:e2e` (which require Firebase Auth/Database emulators and Playwright) were not executed in this session.

---

## Executive Summary

**Overall assessment:** For its current target—**4-person rooms** with small-scale usage—the codebase is clean, well-typed, well-tested, and unusually disciplined on input validation and Electron hardening. However, **if you try to scale either room size (>4 participants) or total concurrent rooms/users**, several architectural bottlenecks and one high-priority security/privacy gap (4-digit Team code enumeration + redirect-following SSRF in link previews) will break or expose rooms.

---

## 1. What Breaks When You Scale

### 1.1 Hard-Coded 4-Seat Ceiling Across 4 Layers
Scaling past 4 participants per room requires coordinated changes across the client, database rules, and Worker:
- **Client room model:** `seats = ['1', '2', '3', '4']` is hard-coded in [src/room.ts](file:///Users/samadrito/software/iconnect/src/room.ts#L1).
- **Database rules:** [database.rules.json](file:///Users/samadrito/software/iconnect/database.rules.json#L6-L99) duplicates identical `.write`/`.validate` rules for seats `"1"`–`"4"` and hard-codes `child('1')..child('4')` inside `presenter`, `signals`, and `teamCodes`.
- **SFU track limit:** `parseSfuRequest` in [worker/src/sfu.ts](file:///Users/samadrito/software/iconnect/worker/src/sfu.ts#L48) rejects any `subscribe` request with `ids.length > 8`. Eight tracks only covers 3 remote peers (camera + mic each) + 1 screen + 1 screen audio. A 5th person exceeds 8 incoming tracks.
- **Full receiver teardown on track changes:** `SfuMedia.syncReceiver` in [src/webrtc/sfu.ts](file:///Users/samadrito/software/iconnect/src/webrtc/sfu.ts#L193-L220) calls `drop('receive')` and tears down/recreates the entire receiving `RTCPeerConnection` and SFU session whenever `wanted` track IDs change. In larger rooms where joins, leaves, or camera/screen toggles happen frequently, every change interrupts all remote audio and video.

### 1.2 Hidden $O(N^2)$ Full-Mesh Peer Connections Alongside the SFU
Even when `room.usesSfu` is `true`, `CallSession.setRoster` in [src/call/session.ts](file:///Users/samadrito/software/iconnect/src/call/session.ts#L465-L496) still opens a direct WebRTC `RTCPeerConnection` (`Peer`) to **every** other participant solely for the `chat` and `media` DataChannels:
- **Connection & timer fanout:** At 12 participants, each client maintains 11 P2P connections (66 total pairs), each running a 2-second `getStats()` loop ([src/webrtc/peer.ts](file:///Users/samadrito/software/iconnect/src/webrtc/peer.ts#L99)) and a 60-second TURN renewal interval ([src/webrtc/peer.ts](file:///Users/samadrito/software/iconnect/src/webrtc/peer.ts#L107)), plus ICE candidate signaling through Firebase RTDB.
- **File transfer amplification:** `CallSession.sendFiles` in [src/call/session.ts](file:///Users/samadrito/software/iconnect/src/call/session.ts#L360-L394) buffers the whole file in memory (`file.arrayBuffer()`) and uploads it independently to every peer. Sending a 10 MB file in a 12-person room requires ~110 MB of sender upload bandwidth and contends directly with audio/video.

### 1.3 Polling & Worker/Firebase Fanout Under Shared NATs
- **3-second `list` polling:** `SfuMedia.tick` in [src/webrtc/sfu.ts](file:///Users/samadrito/software/iconnect/src/webrtc/sfu.ts#L91-L118) reschedules itself every `3000 ms` (`20` `POST /sfu` requests/min per client).
- **2 RTDB reads per SFU request:** On every `/sfu` call (including every 3s `list` poll), [worker/src/index.ts](file:///Users/samadrito/software/iconnect/worker/src/index.ts#L91) calls `readMediaRoom`, which performs 2 Firebase RTDB REST `fetch` calls (`seats.json` + `presenter.json` in [worker/src/membership.ts](file:///Users/samadrito/software/iconnect/worker/src/membership.ts#L43-L49)).
- **Shared-office rate-limit ceiling:** `SFU_SOURCE_LIMIT` in [worker/wrangler.jsonc](file:///Users/samadrito/software/iconnect/worker/wrangler.jsonc#L19) is `240` requests per 60s per `CF-Connecting-IP`. Just **13 participants behind one office/university NAT** (even across separate 4-person rooms) will hit HTTP `429` from steady-state polling alone.
- **Durable Object head-of-line blocking & storage churn:** `SfuRoom` in [worker/src/sfu.ts](file:///Users/samadrito/software/iconnect/worker/src/sfu.ts#L63-L137) serializes every request in `this.queue`—including external 6s-timeout `fetch` calls to `rtc.live.cloudflare.com`—and writes the full `members` object to DO storage (`put('members', members)`) on every `list` poll even when nothing changed.

### 1.4 4-Digit Team Code Exhaustion & Firebase Connection/Auth Churn
- **Global 10,000-code space:** `newTeamCode()` in [src/room.ts](file:///Users/samadrito/software/iconnect/src/room.ts#L11-L14) maps rooms to global keys `/teamCodes/0000`–`9999`. Beyond a few hundred concurrent rooms, birthday-paradox collisions spike and `ensureTeamCode()` ([src/firebase/room.ts](file:///Users/samadrito/software/iconnect/src/firebase/room.ts#L107-L119)) retries up to 20 times.
- **New anonymous account per join/lookup:** `openFirebase()` in [src/firebase/client.ts](file:///Users/samadrito/software/iconnect/src/firebase/client.ts#L6-L8) creates a fresh app instance with `inMemoryPersistence` and signs in anonymously on every join, reconnect, and `resolveTeamCode()` call. This accumulates orphan anonymous Auth accounts, triggers Firebase Auth sign-up rate limits faster, and changes the user's `uid` on every page reload (causing stale-seat lockouts until `onDisconnect` expires).
- **Single RTDB instance limits:** Firebase RTDB Spark caps at 100 simultaneous connections; Blaze caps at 200,000 per database before requiring database sharding.

### 1.5 Unbounded Video Bitrates & Egress Cost
[src/settings.ts](file:///Users/samadrito/software/iconnect/src/settings.ts#L34-L37) defaults to **15 Mbps** screen share and **5 Mbps / 1080p** camera without SFU simulcast/SVC layer selection per viewer. Scaling room size multiplies per-viewer downlink requirements and rapidly consumes Cloudflare Realtime's 1,000 GB/month combined SFU + TURN allowance.

---

## 2. Security Review (OWASP & Platform Hardening)

### What Is Already Strong
- **JWT verification ([worker/src/membership.ts](file:///Users/samadrito/software/iconnect/worker/src/membership.ts#L23-L36)):** Verifies `RS256`, `kid` format, `iss`, `aud`, `exp`, `iat`, `auth_time`, and `sub` against Google's x509 certs.
- **RTDB rules ([database.rules.json](file:///Users/samadrito/software/iconnect/database.rules.json)):** Denies root read/write, prevents UID spoofing and duplicate seats, strictly validates field types/sizes, and rejects unexpected keys (`"$other": { ".validate": false }`).
- **Worker body bounds ([worker/src/index.ts](file:///Users/samadrito/software/iconnect/worker/src/index.ts#L57-L74)):** Streams request bodies with strict per-endpoint byte caps (`512` / `4096` / `64_000`) and cancels oversized streams.
- **No DOM XSS sinks:** Static scan of `src/`, `worker/`, and `desktop/` found zero uses of `dangerouslySetInnerHTML`, `innerHTML`, `outerHTML`, `document.write`, or `eval`.
- **Electron hardening ([desktop/app/main.cjs](file:///Users/samadrito/software/iconnect/desktop/app/main.cjs)):** Enables `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict CSP, navigation/new-window blocking, and IPC sender/frame URL verification.

### Security Findings & Gaps

| Severity | Category | Location | Issue & Impact |
| --- | --- | --- | --- |
| **High** | A01 Broken Access Control | [database.rules.json](file:///Users/samadrito/software/iconnect/database.rules.json#L144-L160) | Any `auth != null` user (obtainable via anonymous sign-in) can read `/teamCodes/$code` (`0000`–`9999`) and `/rooms/$room/seats`. An attacker can enumerate all 10,000 codes in seconds, harvest active room IDs, read participant names/UIDs, and join meetings uninvited. |
| **Medium–High** | A10 SSRF | [worker/src/linkPreview.ts](file:///Users/samadrito/software/iconnect/worker/src/linkPreview.ts#L89-L105) | `fetchLinkPreview` uses `redirect: 'follow'` and only checks `isPublicHttpUrl(response.url)` *after* redirects complete. A malicious URL can 302-redirect the Worker to internal/metadata endpoints before the final URL check runs. Regex host checks also do not guard against DNS rebinding. |
| **Medium** | A05 Security Misconfiguration | [public/_headers](file:///Users/samadrito/software/iconnect/public/_headers), [.github/workflows/pages.yml](file:///Users/samadrito/software/iconnect/.github/workflows/pages.yml) | Production web hosting uses GitHub Pages, which **ignores** Cloudflare Pages' `public/_headers` file. Consequently `X-Frame-Options`, `X-Content-Type-Options`, and `Permissions-Policy` are not sent on `samadrito16.github.io`, and neither `public/_headers` nor `firebase.json` defines a web `Content-Security-Policy`. |
| **Medium** | Privacy / IP Leak | [src/components/ChatPanel.tsx](file:///Users/samadrito/software/iconnect/src/components/ChatPanel.tsx#L231), [src/call/chat.ts](file:///Users/samadrito/software/iconnect/src/call/chat.ts#L106-L125) | Peer-sent `preview.image` URLs are rendered directly in `<img src={preview.image}>`. Any room participant can craft a `preview` frame pointing to a tracking server to harvest all other participants' real IP addresses (bypassing TURN). |
| **Low–Medium** | A08 Supply Chain / CI | [desktop/read-public-config.mjs](file:///Users/samadrito/software/iconnect/desktop/read-public-config.mjs), [.github/workflows/windows-desktop.yml](file:///Users/samadrito/software/iconnect/.github/workflows/windows-desktop.yml) | The Windows desktop build scrapes `VITE_FIREBASE_*` config from the live GitHub Pages JS bundle via regex instead of reading directly from CI variables/config. |
| **Low** | A01 / Orphan State | [database.rules.json](file:///Users/samadrito/software/iconnect/database.rules.json#L116-L120) | Any seated member can overwrite `rooms/$room/teamCode` with any 4 digits without atomically cleaning up or verifying ownership of the previous `/teamCodes/$code` mapping. |

---

## 3. Code Polish, Bugs & Maintainability

1. **State update during render in [src/screens/CallRoom.tsx](file:///Users/samadrito/software/iconnect/src/screens/CallRoom.tsx#L38-L39):**
   `if (pinnedUid && !pinnedMember) setPinnedUid(null)` runs synchronously inside the render body. Prefer deriving `const activePin = pinnedMember ? pinnedUid : null` instead of mutating state during render.
2. **Blob URL memory leak over long calls ([src/call/session.ts](file:///Users/samadrito/software/iconnect/src/call/session.ts#L368), [L405](file:///Users/samadrito/software/iconnect/src/call/session.ts#L405), [L456](file:///Users/samadrito/software/iconnect/src/call/session.ts#L456)):**
   `this.objectUrls` stores every sent/received attachment URL until `CallSession.close()`. When `messages` exceeds `MAX_CHAT_MESSAGES` (`500`) and older messages are sliced off in `appendChat()`, their `blob:` URLs remain pinned in memory.
3. **Unbounded incomplete file transfers ([src/call/session.ts](file:///Users/samadrito/software/iconnect/src/call/session.ts#L399-L420)):**
   `this.incomingFiles` caps each individual transfer at `MAX_FILE_BYTES` (10 MB) but has no cap on the number of concurrent/abandoned `file-start` entries or total buffered bytes, nor cleanup when a sender leaves the roster.
4. **Outbound SFU stats piggybacked onto the first remote peer ([src/webrtc/sfu.ts](file:///Users/samadrito/software/iconnect/src/webrtc/sfu.ts#L302)):**
   `publishViews()` attaches local sent video stats onto `index === 0` of the remote peer views so `ConnectionStats` can render them. If you are alone in a room (`roster` empty), outbound stats disappear. Separating `localStats` from `peers` in `CallView` is cleaner.
5. **Unnecessary DO writes on read-only `list` polls ([worker/src/sfu.ts](file:///Users/samadrito/software/iconnect/worker/src/sfu.ts#L114-L137)):**
   `execute()` calls `save(members)` in `finally` even when `action === 'list'` only updated `expires` or made no structural changes. Moving `expires` tracking to a lighter heartbeat or persisting only on dirty state reduces DO SQLite writes substantially.
6. **Dual media implementations (`SfuMedia` vs `Peer`):**
   [src/webrtc/peer.ts](file:///Users/samadrito/software/iconnect/src/webrtc/peer.ts) still carries full video/audio track negotiation, codec fallback, and screen-stall logic used only in emulator mode (`!room.usesSfu`), while production runs [src/webrtc/sfu.ts](file:///Users/samadrito/software/iconnect/src/webrtc/sfu.ts). Consequently, `npm run test:e2e` in emulator mode does not exercise the SFU state machine used in production.

---

## 4. Recommended Roadmap (Prioritized)

### Immediate (Security & Correctness — Low Effort)
1. **Fix SSRF in `worker/src/linkPreview.ts`:** Set `redirect: 'manual'`, follow up to 3 hops manually while validating `isPublicHttpUrl` on every `Location` header, and optionally proxy `preview.image` or disable remote preview images to close the peer IP-leak vector.
2. **Protect Team Codes:** Move `/teamCodes` lookup behind a rate-limited Worker endpoint (using a larger alphanumeric/6–8 char code or meeting PIN + host admission), and remove public `.read` on `/teamCodes` in `database.rules.json`.
3. **Fix React render-time `setState` & Blob/Transfer cleanup:** Clean up `CallRoom.tsx` line 39, revoke evicted attachment `objectUrls`, and prune `incomingFiles` when a sender leaves or transfers stall.
4. **Add Web CSP & Enforceable Hosting:** Host the production web app on Cloudflare Pages (where `public/_headers` actually takes effect) or add a strict `Content-Security-Policy` to `public/_headers` and `firebase.json`, and configure `windows-desktop.yml` to read `vars.VITE_FIREBASE_*` before falling back to bundle scraping.

### Medium-Term (Scaling Beyond 4 People & High Concurrency)
5. **Replace 3s `list` polling with event-driven signaling:** Use a Durable Object WebSocket (with Hibernation API) or Firebase RTDB watch for publication state changes, removing 95%+ of `/sfu` polls and RTDB REST calls.
6. **Incremental SFU subscriptions:** Update `SfuMedia.syncReceiver` and `worker/src/sfu.ts` to add/remove tracks via `/sessions/:id/tracks/new` and `/tracks/close` on the existing receiver session instead of tearing down the whole `RTCPeerConnection` (protects audio continuity).
7. **Consolidate Chat/Files off full-mesh `Peer`s:** Route chat and small/bounded file sharing through Cloudflare Realtime DataChannels or a room WebSocket/relay so 12 participants don't open 66 P2P connections.
8. **Enable SFU Simulcast & Lower Default Bitrates:** Publish 2–3 spatial layers (`low`/`mid`/`high`) so viewers only receive thumbnails for off-focus participants, keeping downlink bandwidth and Cloudflare egress predictable.

---

## Verification Observed in This Session

| Check | Command | Result |
| --- | --- | --- |
| Lint | `npm run lint` | **PASS** (exit 0) |
| Typecheck | `npm run typecheck` | **PASS** (`tsc --noEmit`, exit 0) |
| Unit & Worker tests | `npm test` | **PASS** (`8` files, `55/55` tests) |
| Dependency audit | `npm audit --audit-level=high` | **NOT VERIFIED** (offline sandbox: `ENOTFOUND registry.npmjs.org`) |
| Rules & E2E tests | `npm run test:rules`, `npm run test:e2e` | **NOT RUN** (requires Firebase emulators / Playwright) |
