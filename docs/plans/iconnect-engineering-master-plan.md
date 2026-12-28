# iConnect engineering master plan

Make iConnect the meeting room a small professional team trusts for a client demo, a design review or a working session. **The launch test is a one-hour browser meeting with 12 people.** Everyone should hear the conversation and follow the presentation when someone joins, switches views or loses Wi-Fi.

Start by proving that speech survives a change in the call. That experiment is possible with the four seats available today. It will tell us how much of the media engine needs to change before we expand the room.

This plan reflects the product interview and a source review of commit `bef292e` on 27 December 2026. The product choices below are agreed. Architecture, thresholds, policies, rollout steps and estimates are proposals for review. No live performance, production settings, traffic or billing data were measured.

[Product decisions](#product-decisions) · [Architecture](#proposed-architecture) · [Call quality](#call-quality) · [Release tests](#release-tests) · [Costs](#capacity-and-costs) · [Delivery](#delivery-plan) · [Rollout](#rollout-and-recovery)

## Product decisions

| Area | Agreed behavior |
| --- | --- |
| Audience and capacity | Serve professionals and small teams. Support up to 12 people including the host. Prioritize audio, video and presentation quality. |
| Access | Anyone can host or join an instant meeting without registering. Account holders get reusable rooms, personalized settings and meeting management. |
| Admission | Instant links allow direct entry. Reusable links and four-digit Team codes require approval by default. The host can change the policy. |
| Host recovery | The meeting continues if the host disconnects. Nobody inherits control. Approvals and other host actions wait for the original host to return. |
| Presentations | Start in Focus with the screen, presenter, current speaker and a pinned person. Each viewer can open the full gallery independently. |
| Quality | Adapt sharing to content, device and network. Keep manual controls. Protect speech first, shared content second and cameras third. |
| Delivery | Launch desktop and mobile browsers first. Improve the macOS and Windows apps in parallel and distribute them after separate verification. |

**Proposed launch boundary.** Keep one presenter at a time, temporary chat, file sharing and the current absence of recording. Preserve the familiar visual style. Put new work on recording, AI summaries, native mobile apps or larger rooms through separate scope review so the conferencing release has a clear finish line.

### A design review from invitation to recovery

1. Mira signs in, creates a reusable room and copies its link before joining. A visitor opens it, previews their devices and sees **Waiting for Mira**. The visitor can leave without granting device access.
2. Mira admits the visitor. Admission assigns a seat once, even if the browser retries. The visitor hears the speaker and sees the meeting. An instant meeting link would skip the approval step under the default policy.
3. With 12 people present, Noor shares a design. Focus makes the document large. Theo opens the gallery on his laptop. Nobody else's layout changes, and a person whose camera is hidden can still speak.
4. Theo's Wi-Fi slows. His file transfer pauses, gallery video scales down and the shared document refreshes less often while text stays readable. Other viewers retain their quality if the sender and service remain healthy.
5. Mira drops offline. Noor keeps presenting. A participant leaves and another asks to join. The request waits. When Mira reconnects, she recovers her place and can admit the waiting guest. The room never exceeds 12.
6. Mira ends the meeting. The Team code, admission decisions, media permissions and instant invitations expire. Next week the reusable link starts a separate meeting with its saved defaults.

## What needs to change

| Current source evidence | Consequence for launch |
| --- | --- |
| [Room model](../../src/room.ts), [room connection](../../src/firebase/room.ts) and [database rules](../../database.rules.json) assume four numbered seats. The [Worker](../../worker/src/sfu.ts) allows eight incoming track IDs per request. | A viewer may need 11 voices, 11 cameras, screen video and screen sound. Design for 24 incoming tracks, including when only a few cameras are visible. |
| The [media client](../../src/webrtc/sfu.ts) rebuilds its receiving connection when the track list changes. The Worker replaces its receiving session too. [Camera tiles](../../src/components/Media.tsx) own audio playback. | A join, share or view change can affect speech. Measure the interruption first. Fix both ends of the connection and the browser playback lifecycle. |
| [Statistics](../../src/webrtc/stats.ts) skip audio. [Browser tests](../../playwright.config.ts) run Chromium with fake devices in emulator mode. [Production calls](../../src/call/session.ts) use Cloudflare. | Passing local tests leaves the most important quality claim unverified. Add an isolated environment using the actual service and real devices. |
| [Client polling](../../src/webrtc/sfu.ts) repeats about every three seconds after a successful cycle. [Rate limits](../../worker/wrangler.jsonc) allow 240 media requests per minute per source. The [Worker](../../worker/src/membership.ts) reads roster and presenter on each media request. | Twelve clients on one office connection could approach 240 polls per minute before other operations. Actual volume depends on latency and activity. Send changes as events and measure shared-network behavior. |
| [Guest identity](../../src/firebase/client.ts) is held in memory. The [lobby](../../src/screens/Lobby.tsx) turns a code into the same room ID used by a link. | Preserve how a guest arrived and distinguish a participant from a transient connection. A host needs a verifiable way to resume. |
| [Chat and files](../../src/call/session.ts) use a connection per pair. A local message can appear before [delivery](../../src/webrtc/peer.ts) succeeds. | Twelve people create up to 66 pairs. A 10 MiB file sent to 11 peers requires about 110 MiB of sender data before overhead. Protect speech and show partial delivery. |
| The [web workflow](../../.github/workflows/pages.yml) publishes from main. [Windows packaging](../../.github/workflows/windows-desktop.yml) and [desktop links](../../desktop/app/links.cjs) have separate constraints. | Stage the new protocol, run release checks, and support older installed clients while active rooms finish. |

## Proposed architecture

Keep React, TypeScript, Firebase and Cloudflare. Give **one room coordinator** authority over live membership. Keep the service that moves audio and video separate from the code that decides who is allowed to receive them.

![Proposed meeting architecture showing the browser, Firebase, the Worker, the room coordinator and Cloudflare Realtime](./meeting-architecture.svg)

| Component | Responsibility and boundary |
| --- | --- |
| Browser and Electron client | Preview and capture devices, play sound, render the selected layout, report quality and request streams. The server decides admission and roles. |
| Firebase Authentication and Realtime Database | Identify guests and registered users. Persist user preferences, room ownership, link versions and saved defaults. Keep device identifiers local. Retain legacy room data only for its migration window. |
| Cloudflare Worker | Verify identity, invitation type and protocol version. Handle code lookup and account operations. Route live requests to the correct coordinator. Keep provider credentials server-side. |
| Room coordinator | Extend the existing Durable Object per room. Own the active meeting ID, admission policy, pending requests, 12 places, host, presenter and authorized publications. Persist the minimum state needed for restart. |
| Cloudflare Realtime | Its selective forwarding unit (SFU) sends each viewer the streams they need. TURN relays traffic on networks where the direct route fails. |

Use the existing [Durable Object](https://developers.cloudflare.com/durable-objects/concepts/what-are-durable-objects/) to serialize seat and role decisions. This avoids two independent writers for the same roster. The tradeoff is a new live meeting protocol. Prove it in a separate version alongside existing rooms.

**Example.** A guest following a reusable link gets a waiting request scoped to one meeting. After approval, the coordinator returns a participant ID and a new connection version. The browser can now request the 11 remote voices, visible cameras and presentation. On reconnect the participant ID stays stable while the connection version changes. A delayed leave from the old tab cannot remove the new connection.

### How clients and the server communicate

| Proposed operation | Required behavior |
| --- | --- |
| Create or start | Resolve a reusable room or create an instant one. Return a meeting ID, protocol version, invitation and the host's session. Starting the same room twice must not create competing meetings. |
| Request entry | Verify the submitted link or code on the server. Return waiting, admitted, full, expired or denied. A pending request gets only its own status. |
| Admit or deny | Check the current host, meeting and request. Allocate capacity atomically on approval. Two approvals for the last seat produce one admission. |
| Watch or resume | Send a versioned snapshot and ordered changes. On missing events, request a fresh snapshot. Resume an existing member once and invalidate the superseded connection. |
| Publish or receive | Authorize the current member and the requested tracks. Check presenter ownership for shared content. Return individual track results. Retry only failed work. |
| Leave or end | Release a participant's resources promptly. Ending invalidates the live session for everyone. Repeating either operation is safe. |

Give each change a request ID and meeting version. Reject stale actions from an earlier meeting. Use an authenticated event stream for roster and publication changes, a bounded heartbeat and a slower reconciliation check. During an outage, back off with jitter. Keep healthy media playing while the client restores control and verifies its place.

Keep slow provider calls outside the room's critical admission step. Serialize media changes per connection, then recheck the meeting version before accepting results. Rebuild transient state after a restart and reconcile resource expiry. See [Cloudflare WebSocket behavior](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) and [SFU resources](https://developers.cloudflare.com/realtime/sfu/concepts/sessions-tracks/).

**Migration rule.** For new meetings, route media, relay, preview and peer signaling permissions through the coordinator's membership decision. Keep Firebase seat checks only for legacy rooms. Replace the current poll-driven membership renewal with a tested heartbeat before reducing polling. Otherwise healthy members could expire while a room is quiet.

### Identity, invitations and recovery

- **Guest access.** Reuse one anonymous identity through preview, code lookup, admission and reconnect. Keep an instant host's recovery proof scoped to the meeting and browser session. A display name or copied invite never confers host privileges.
- **Optional accounts.** Start with one supported sign-in method. Use [Firebase account linking](https://firebase.google.com/docs/auth/web/anonymous-auth) to preserve an existing session where appropriate. Handle an already registered account explicitly. Offer saved rooms, rename, rotate link, delete room, sign out and delete account. Sync preferences across browsers without copying device IDs.
- **Admission policy.** Keep four-digit codes as a convenient way to find an active meeting. Resolve them on the server with atomic reservation, expiry and bounded retries. Require host approval by default. Recheck policy and capacity on admission. A temporary override applies only to this meeting unless the owner explicitly saves it.
- **Waiting guests.** Before a reusable meeting starts, show a waiting state. Keep pending guests outside the 12 seats and away from the roster, media, chat, files and relay credentials. Separate the waiting experience from the connection timeout. Show cancellation, denial, expiry and room-full outcomes.
- **Host absence.** Reserve the host's seat while the meeting continues. Honor the existing policy for direct links. Queue approvals and suspend administrative actions. Restore only a verified returning host. If their guest session is lost permanently, nobody is promoted. Let the remaining call finish and expire the empty room after a proposed two-minute reconnect window.
- **Intentional exit.** Give the host distinct **Leave** and **End for everyone** actions. Leaving follows the absence policy. Ending revokes access immediately. A returning host never displaces another participant or creates a duplicate tile.

## Call quality

### Protect speech during change

Move remote audio playback and speaking detection into a stable meeting component keyed by participant and source. Camera tiles consume state from it. Keep microphone and shared audio separate. Never play the same track twice, even during recovery.

Start a staging call with three people and continuous test speech. Add the fourth person, start and stop sharing, switch layouts, pin a person and change devices. Compare the received sound and connection events before and after each change. Repeat with Focus and gallery when available.

Apply new or removed tracks incrementally on both client and Worker. Preserve active voice subscriptions and negotiation state. When replacement is unavoidable, bring up the new receiver before retiring the old one if supported. Switch playback once the replacement is usable. Handle a failed replacement without dropping unrelated speakers.

Use browser echo cancellation, noise suppression and automatic gain control for speech where available. Keep a manual music mode. Test laptop speakers, headsets, Bluetooth reconnection, noise, double talk and autoplay restrictions. Give a clear **Enable sound** action when playback is blocked.

### Adapt quality for each viewer

Use [Cloudflare simulcast](https://developers.cloudflare.com/realtime/sfu/features/simulcast/) where the publisher can afford multiple video encodings. Give thumbnails a low layer, the active speaker a medium layer and an enlarged tile a higher layer. Stop unnecessary camera subscriptions while keeping voices active. Fall back to a single encoding and fewer visible feeds on constrained devices.

The [provider allows up to 64 additions per request](https://developers.cloudflare.com/realtime/sfu/platform/limits/). Set an explicit application limit based on the room contract, validate track ownership, and test actual negotiation and device capacity. Raising the eight-track limit alone cannot deliver a reliable gallery.

| Condition | Proposed response |
| --- | --- |
| Healthy connection | Deliver the visible camera sizes and the best useful screen detail. Avoid decoding offscreen video. |
| One viewer slows down | Pause their file transfers, lower background camera quality, then pause camera video if needed. Preserve the shared screen and voices. |
| More pressure | Refresh text less often before reducing detail. Reduce motion quality in steps. Keep speech usable and show an audio-only fallback if video becomes unsustainable. |
| Presenter's upload or processor is limited | Lower the presenter's camera first, then adjust screen capture or encoding. This can affect everyone. Explain the limitation to the presenter. |
| Conditions improve | Restore the presentation before camera detail and resume transfers last. Require sustained improvement to avoid repeated switching. |

Use short windows of packet loss, decoder freezes, available bandwidth where reported, sender CPU limits and rendered frame rate. Start with three poor samples to step down and five healthy samples to recover. Tune against actual calls. Missing measurements should trigger a conservative fallback.

### Make text and motion look right

Start in Auto. Use capture settings, change rate and encoder statistics to distinguish static detail from motion. Prefer sharp edges for code and documents. Favor consistent frames for animation and demos. Validate the behavior with the same document and video on each browser. Avoid uploading screenshots or analyzing meeting content on a server.

Keep manual **Text clarity**, **Motion**, resolution and frame-rate settings as preferred ceilings. Preserve the user's choice after a temporary downgrade. Changing a preference should leave voice connected. Prompt only when a new capture is necessary.

Target up to 1080p at 30 fps for prominent cameras. Start with a 1440p detail target and test 4K as an optional ceiling. Try 1080p at 60 fps for motion on capable hardware. Measure received quality before advertising any mode. [Screen and system audio availability varies by browser and operating system](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getDisplayMedia). Indicate whether sound is actually being shared.

## Meeting experience

| Moment | What the user should experience |
| --- | --- |
| Open iConnect | Offer **Start meeting**, **Join with a link or code** and an optional sign-in. Preserve the invitation through sign-in. Use **Team code** consistently. |
| Preview | Show camera framing, microphone level and device choices. Give permission help and a way to enter muted with the camera off. Avoid another prompt for an unrelated device. |
| Invite | Put the copyable link, Team code and admission policy together. Label when the link expires and who can enter. Provide a manual copy fallback. |
| Wait | Explain who must approve entry, show a clear denial or timeout and provide a way to leave. Notify the host without covering the screen share. |
| Converse | Use a responsive gallery, up to four columns by three rows on laptops. Page through smaller groups on phones. Preserve pins, names, speaking cues and keyboard focus. |
| Present | Give Focus roughly four fifths of a laptop's width for the screen. Deduplicate speaker, presenter and pins. Leave a visible **Show everyone** action. Keep all voices audible. Restore the previous layout on stop. |
| Recover | Explain **Reconnecting**, **Camera quality reduced**, **Audio only** or **Waiting for host** in plain language. Preserve mute choices and local chat. Show a retry action if recovery stalls. |
| Finish | Stop local devices and sharing immediately. Clear temporary content and pending approvals. Separate leaving from ending the meeting. |

Keep the existing light glass styling, opaque fallback and reduced motion support. Protect text contrast over moving video. Keep controls reachable using keyboard, touch and screen readers. Test visible focus, labels, status announcements, 200% zoom and both phone orientations. Use [WCAG 2.2](https://www.w3.org/TR/WCAG22/) to review the interface and document remaining gaps before making a conformance claim.

### Chat and files

Keep the [existing limits](../../src/call/chat.ts) and temporary content model in the first trial. Show sending, delivered, partial and failed states based on acknowledgments from the intended recipients. Acknowledge receipt separately from reading. Deduplicate retries by message ID. A late joiner should not receive earlier files automatically.

Pace transfers across the whole sender, cap queued bytes and concurrent transfers, and pause before degrading speech. Resume only for current participants. Release buffers and object URLs on cancellation, expiry or departure. Offer files as downloads and restrict inline previews to safe formats.

**Fallback if the 12-person trial fails.** Test one outgoing copy per sender through [Realtime DataChannels](https://developers.cloudflare.com/realtime/sfu/features/datachannels/), with a separate channel per publisher and explicit receipt events. This changes who handles the data. Review privacy, payload limits and billing before adoption. Keep temporary peer transfers if they pass the release tests.

## Security and privacy

These are proposed release requirements. Verify them in controlled test environments before inviting customers.

| Boundary | Control and proof |
| --- | --- |
| Live membership | Validate identity, room, role and meeting version at every decision. Gate media, TURN credentials, chat signaling and previews on active membership. Test waiting, denied, departed and revoked sessions with synthetic accounts. |
| Persistent data | Limit profile, room and preference changes to authorized owners. Prevent clients from assigning themselves a live role or seat. Keep [Firebase rules](https://firebase.google.com/docs/database/security) under version control and run the rules suite before promotion. |
| Invitations | Keep recovery credentials separate from invitations. Avoid logging full URLs, codes or tokens. Bound code lookup, meeting creation, preview fetches and waiting queues. Test a legitimate office network alongside abuse limits. |
| Browser and event stream | Require HTTPS and secure WebSockets. Validate origin, authenticate the stream, recheck expiry, bound messages and enforce permissions on every action. Follow the [OWASP WebSocket guidance](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html). |
| External link previews | The [current preview fetcher](../../worker/src/linkPreview.ts) follows redirects. Enforce a public-destination policy before each fetch, disable automatic redirects and constrain time, size and content types. Use a plain link if destination safety cannot be verified. See [OWASP guidance for server requests](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html). |
| Web delivery | Verify the deployed content security policy, framing, referrer and device permission headers. The [header file](../../public/_headers) follows [Cloudflare Pages conventions](https://developers.cloudflare.com/pages/configuration/headers/), while the repository publishes to GitHub Pages. Check actual responses and select a host with enforceable headers before launch. |
| Secrets and recovery | Isolate test and production credentials. Give deployment jobs only the access they need. Rotate service credentials, review dependencies, rehearse revocation and restore saved configuration from a tested backup. |

**Data policy proposal.** Keep meeting media out of application storage. Keep chat and files in participant memory for the session and explain that recipients may save a copy. Clear waiting requests, codes and live role grants when the meeting ends. Persist account information until deletion. Document backup retention, provider handling and anonymous account cleanup before the pilot.

Collect only diagnostic counters, short-lived random correlation IDs, time buckets, release version and coarse device categories. Propose seven days for detailed diagnostics and 30 days for aggregates. Exclude names, raw network addresses, tokens, meeting URLs, message contents, file names, device labels and session descriptions. Verify redaction in the generated logs. Use [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html). Describe the actual provider path clearly and avoid promising end-to-end encryption without a separately verified design.

## Release tests

The figures below are **proposed acceptance targets**. Establish a baseline, record the exact device and browser versions, and publish the results for each supported group. A slow or failed cohort needs an explicit fix or a documented support decision before release.

| Measure | Proposed threshold | How to verify |
| --- | --- | --- |
| Join success | At least 99.5% on reference networks | Count eligible attempts that reach playable remote media within 10 seconds. Exclude deliberate cancellations, denials, full rooms and empty rooms. Report each exclusion and failures separately. |
| Join time | 95% within 3 seconds | Start when admission is granted and devices are ready. Stop at first playable remote sound or video from an active participant. Measure the full click-to-media journey separately, including waiting and permission delays. |
| Recovery | 95% within 5 seconds | Measure from restored usable network connectivity to remote speech playback. Check identity, mute state, host privileges and duplicate seats. Measure permission failures separately. |
| Speech continuity | No audible break caused by a layout, pin or subscription change | Send continuous known test speech. Flag gaps over 200 ms, duplicate sound and lost playback. Check with live listeners and correlate events with received audio metrics. |
| Camera and motion | At least 24 rendered fps for 95% of one-second samples in the 30 fps test | Use a continuous moving source on a reference laptop. Check a prominent camera and a full-size shared demo separately. Log freezes over one second. Qualify the 60 fps option separately. |
| Presentation | Both reviewers can read all five reference labels | Share a fixed document containing 14 px text at 100% zoom. Test laptop Focus view and phone landscape with zoom available. Record the viewer size, required zoom and time to recover clarity after scrolling. |
| Room stability | Three consecutive 60-minute runs with 12 participants | Mix browser engines and real phones. No crash, involuntary meeting reset, duplicate seat, unresolved one-way sound or unauthorized admission. Observe memory and CPU throughout. |
| Isolation and cost | One degraded viewer leaves healthy viewers stable | Compare unaffected viewers against their baseline. Verify screen quality returns after recovery, file transfers yield and measured egress stays within the pilot budget. |

**Reference conditions.** Start with 25 Mbps down, 10 Mbps up per client, round-trip time below 80 ms and loss below 0.5%. Test a weaker viewer at 2 Mbps down, 1 Mbps up, 150 ms round-trip and 2% loss, then a complete 10-second outage. Test presenter upload limits separately. These are repeatable lab profiles, not requirements for users.

Collect at least 200 eligible join attempts per primary browser group, plus 50 controlled reconnects per group. Reuse approved staging identities for repeat trials and sample first-time guests separately. Timeouts count as failures. Show sample counts, failures and the 50th and 95th percentile times. Treat the pilot result as an early signal. Keep measuring real-world performance as rollout grows.

### The one-hour rehearsal

| Elapsed minutes | Exercise | What must hold |
| --- | --- | --- |
| 0–10 | Admit 12 people from one office network. Try a thirteenth person. | No valid join is throttled. Exactly 12 seats are active. Waiting and overflow users get no call content. |
| 10–20 | Present code and a moving demo with sound. Change pins and layouts. | Speech continues. Only the viewer choosing gallery changes layout. Verify screen audio separately from voice. |
| 20–30 | Send a 10 MiB file, slow one viewer, then restore their network. | Transfers yield first. Speech survives where bandwidth permits. The sender sees delivery status. |
| 30–40 | Restrict presenter upload, swap devices, stop sharing and let someone else present. | The camera gives way before the screen. The previous share ends cleanly and only one presenter owns the floor. |
| 40–50 | Disconnect the host while someone else presents. Free one seat, request admission and reconnect the host. | The presentation continues. Nobody gains host privileges. The returning host handles the pending guest. |
| 50–60 | Switch a phone between networks, exercise a relay path, then end and reopen the reusable room. | The recovering user returns once. Devices stop at exit. Earlier approvals, files and chat are absent from the next meeting. |

Run the three full-room stability tests separately from this rehearsal so that all 12 people stay connected for the entire hour. Test backgrounding and returning on mobile. Do not infer device support from a simulated desktop browser.

### Verification layers

1. **Every change.** Run the existing lint, type, unit, Worker, database rules, browser and production build commands in [package.json](../../package.json). Extend them for role checks, invitation types, concurrent joins, lost events, duplicate requests, media adaptation and mixed client versions.
2. **Staging.** Use separate Firebase, Worker, Durable Object, Realtime and TURN resources. Exercise actual publishing, receiving, relay fallback, rejoin, simultaneous track changes, stale invitations and provider failures. Confirm that a missing environment variable stops the build. Remove fallback discovery of configuration from a live bundle.
3. **Device lab.** Start with Chrome and Edge on Windows, Chrome and Safari on macOS, Safari on iPhone and Chrome on Android. Include Firefox in desktop qualification and publish the exact supported versions. Test join, voice, camera, chat and viewing on all. Qualify presenting, tab sound and system sound separately. Update the [device checklist](../../tests/device-checklist.md).
4. **User pilot.** Ask five small teams to host a real working session without coaching. Observe where hosts hesitate, which words guests misunderstand and whether participants can read shared work. Track repeat meetings, failed joins and reported audio problems. Fix any recurring blocker before wider release.

## Capacity and costs

Use meeting hours for planning and billed usage for reconciliation. One 12-person room running for one hour represents 12 participant-hours. Average Mbps below means the total delivered to each viewer across all incoming streams.

**Estimated GB per room-hour** = average received Mbps × 0.45 × average people present. This uses decimal GB. The [Cloudflare Realtime rate](https://developers.cloudflare.com/realtime/sfu/platform/pricing/) checked on 27 December 2026 is $0.05 per GB above a combined monthly SFU and TURN allowance of 1,000 GB. Avoid double counting the same traffic through both services.

| Example average per person | GB per full room-hour | 100 full room-hours per month | 500 full room-hours per month |
| --- | ---: | ---: | ---: |
| 2 Mbps | 10.8 | $4 | $220 |
| 5 Mbps | 27.0 | $85 | $625 |
| 8 Mbps | 43.2 | $166 | $1,030 |

These are alternative monthly **media-only** examples assuming the full allowance is available. Actual bitrates, relay traffic, overhead, other account usage and meeting occupancy change the total. At 5 Mbps, 100 full room-hours use about 2,700 GB and leave 1,700 GB billable. None of these scenarios is a traffic forecast.

Budget separately for [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/), [Firebase](https://firebase.google.com/pricing), hosting, monitoring, domain, device testing, maintenance and desktop signing. Workers Paid starts at $5 per account per month. Verify the actual account plans and region before committing spend.

**Capacity risks.** If the existing polling pattern continued, 12 participants could generate roughly 14,400 list requests and 28,800 Firebase reads per room-hour before extra work. Measure actual calls. Check [Firebase authentication quotas](https://firebase.google.com/docs/auth/limits) and active connections. The Spark database limit is 100 simultaneous connections, which leaves little headroom for eight full rooms with one database connection per participant.

**Concurrent meetings.** In isolated staging, ramp from one to two to five full rooms within approved quotas. Exercise simultaneous joins, a burst of shares and reconnects. Record request latency, throttles, media failures, connection counts and cost at each step. Stop on a failed quality target. Set the initial concurrent-room cap below demonstrated capacity and retest before raising it.

**Spend controls.** Use measured cost per participant-hour and peak concurrent rooms to set the pilot allowance. Notify the release owner at 50%, 75% and 90%. Limit new room creation before budget exhaustion and let existing meetings finish. [Firebase budget alerts do not cap charges](https://firebase.google.com/docs/database/usage/billing). Allow for metering delay and reserve headroom for active calls.

## Delivery plan

Use the [implementation roadmap](./implementation-roadmap.md) to track the work and record evidence against the release tests above.

Start with the highest risk to a real conversation. Each phase produces evidence for a release decision. The roles below identify responsibilities and can be filled by the same person.

| Phase and lead | Work and dependencies | Exit evidence |
| --- | --- | --- |
| **0 · Establish a baseline** — release and media | Isolate staging, lock configuration to its environment, add audio and join metrics, reproduce the four-person flow. | A repeatable run shows time to first media, sound gaps, track changes, request counts and estimated cost. A failed run cannot publish. |
| **1 · Protect speech** — media and client | After 0, decouple playback from tiles. Change receiver subscriptions incrementally and make recovery safe on both client and Worker. | A hidden speaker remains audible, a new share keeps speech playing and a failed update leaves unrelated participants connected. |
| **2 · Establish meeting authority** — backend and identity | After 0, work in parallel with 1. Version the protocol. Introduce optional accounts, invitations, waiting, server admission, host recovery and room events. Retain a four-seat flag for the first trial. | An anonymous host and a registered host both resume correctly. Waiting guests receive no content. Races for the last seat and older clients follow the documented policy. |
| **3 · Scale to 12** — backend and media | Combine 1 and 2. Raise supported room sizes in staging from four to eight to 12. Update limits, track handling, video layers, congestion response and file pacing. | Twelve users on one network can join and present. One slow viewer recovers independently. A thirteenth cannot take a seat. No false delivery success. |
| **4 · Finish the web experience** — product and client | Design alongside 1–3. Integrate Focus, gallery, invitations, device help, accessibility and phone layouts once the new meeting contract is stable. | New guests can enter unaided. Hosts can manage a client review. Reviewers read the document on desktop and mobile and recover from a permission denial. |
| **5 · Qualify and release web** — release and support | After 3 and 4, complete device, access, capacity, privacy and rollback tests. Pilot with invited teams and compare outcomes with phase 0. | Release tests pass, usage is affordable, a support owner can diagnose a failed call from redacted evidence, and rollback works with live rooms. |
| **6 · Distribute desktop** — desktop and release | Start packaging and permission work in parallel after 2. Use the proven web contract. Release each installer after the web launch and its own verification. | Signed installations, trusted updates, older-client fallback, links, capture permissions and mixed web/desktop calls pass on each advertised platform. |

### First engineering milestone

The first review should show a **before-and-after four-person call**. Begin with three people, add the fourth while someone speaks, then start a screen share, hide the speaker's video and switch back. Use the same test speech, machines and network for both runs.

Capture a timeline of join, publish, subscribe, first decoded frame, playback, audio gaps, connection replacement and CPU pressure. Save a short report with the build and browser versions. If the service cannot preserve speech during track changes, test an independent receive path for speech before extending capacity.

### Where the work belongs

| Area | Starting points in the repository |
| --- | --- |
| Identity and membership | [Firebase client](../../src/firebase/client.ts), [room service](../../src/firebase/room.ts), [room types](../../src/room.ts), [rules](../../database.rules.json) and [rules tests](../../tests/rules/database.test.ts) |
| Live meeting authority | [Worker entry](../../worker/src/index.ts), [membership](../../worker/src/membership.ts), [room coordinator](../../worker/src/sfu.ts), [limits](../../worker/wrangler.jsonc) and [protocol](../../src/webrtc/sfuProtocol.ts) |
| Media and reliability | [Call session](../../src/call/session.ts), [SFU](../../src/webrtc/sfu.ts), [quality](../../src/webrtc/quality.ts), [stats](../../src/webrtc/stats.ts), [devices](../../src/media/devices.ts) and [speech cues](../../src/media/speaking.ts) |
| User experience | [Lobby](../../src/screens/Lobby.tsx), [call room](../../src/screens/CallRoom.tsx), [media](../../src/components/Media.tsx), [presentation](../../src/components/SharedScreen.tsx), [settings](../../src/components/SettingsModal.tsx) and [styles](../../src/styles.css) |
| Compatibility and release | [Browser tests](../../tests/e2e/room.spec.ts), [Worker tests](../../worker/tests/sfu.test.ts), [web deployment](../../.github/workflows/pages.yml), [desktop app](../../desktop/app/main.cjs) and [desktop guide](../../desktop/README.md) |

## Rollout and recovery

### Shipping a compatible release

1. **Deploy additive changes first.** Version invitations, database paths, events and media requests together. Keep today's four-seat protocol working for active rooms. Both generations use the SFU, so the existing transport flag cannot distinguish them.
2. **Keep each meeting on one version.** Give new meetings a version when created. Route old links deliberately. Offer the web client when an installed desktop app cannot open a new link. Never silently convert an old unowned URL into a registered user's permanent room.
3. **Increase exposure gradually.** Start with internal use and invited teams. Enable the new version for 5%, 25%, then all eligible new meetings. Hold each step through a full working day and enough joins to assess the targets. At low volume, supplement with staging evidence and review individual failures.
4. **Preserve a rollback path.** Keep the last compatible web build, Worker, rules and data readers. Rehearse disabling new room creation on the affected version and returning new traffic to a known safe release. Let active calls finish. Retire old paths only once active use has drained and the rollback window has closed.

### Operations

Track join success, time to first playable media, unexpected disconnects, reconnect time, speech gaps, shared screen freezes, rejected requests, room occupancy and GB per participant-hour. Split by version, browser family, room size and route. Use [WebRTC statistics](https://www.w3.org/TR/webrtc-stats/) for loss, jitter and concealed audio samples where supported. Confirm perceived quality with listening tests.

| Trigger | Response and owner |
| --- | --- |
| Wrong admission, exposed meeting data or host role assigned to the wrong person | The release owner stops promotion immediately, disables the affected path, revokes affected access and follows the incident procedure. Containment takes priority over keeping an affected room running. |
| Join success below 99% over 100 eligible attempts, or repeated one-way audio | Pause expansion. The media lead compares release, route and device groups. Disable the affected optimization or direct new rooms to the previous compatible version. |
| Frequent throttling on a shared network | The backend lead checks event volume, duplicate retries, authentication quotas and room queue delay. Preserve limits while restoring legitimate capacity. |
| Several users report a freeze or slow recovery | Support collects a redacted diagnostic reference, time and browser version. Engineering correlates it with provider errors and the first affected release. |
| Cost or capacity grows faster than forecast | The operations owner limits new demand and optional video layers first, then checks actual usage against participant-hours and the provider bill. |

Before public rollout, name an incident contact, test the alert route and document how to identify the affected version, stop expansion, restore service, communicate impact and confirm recovery. Practice a failed Worker release and a provider outage. If the media service is unavailable, show the actual failure and a bounded retry path.

### Desktop follow-through

Use the same protocol, accounts and accessibility behavior. Update the [desktop invite parser](../../desktop/app/links.cjs), approved network destinations and permission handling together. Verify link opening with the app closed and running. Test the installed app against web guests on separate networks.

Qualify Apple Silicon and Intel macOS, plus Windows x64 and ARM64, before advertising each build. Verify camera, microphone, display and window sharing, cancellation, permission restarts, uninstall and update recovery. Keep the current Windows system audio option visible only when available. Disclose macOS video-only capture until audio is implemented and tested.

Follow [Electron's security guidance](https://www.electronjs.org/docs/latest/tutorial/security) for isolation, permissions and message validation. Sign Windows releases, sign and notarize macOS builds, and verify installer and update authenticity. See [Electron distribution guidance](https://www.electronjs.org/docs/latest/tutorial/code-signing).

## Release decision

**Approve the web rollout when** the agreed flows work on the published browser matrix, access and recovery tests pass, a real 12-person call meets the measured quality targets, and the release owner can demonstrate cost controls and rollback. Record build IDs, test results, known device limits, unresolved defects and the owner of each follow-up.

**Hold the release** for any unexplained loss of speech, unapproved entry, host takeover, unstable room capacity or untested rollback. An optional high-resolution mode that misses its target should remain unavailable on the affected devices while the verified modes ship.

The first baseline determines the schedule. Estimate engineering effort after measuring receiver behavior, available test hardware and account quotas. This plan assumes no particular team size, monthly spending authority or launch date.
