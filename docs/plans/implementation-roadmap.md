# iConnect implementation roadmap

Use this checklist alongside the [engineering master plan](./iconnect-engineering-master-plan.md). Each item describes a proposed change. Check it off after review and attach the build, test result or demonstration to the delivery record. Keep rollout paused if a phase fails its exit test.

**Sequence.** Start with phase 0. Phases 1 and 2 can run together. Combine them in phase 3. Design phase 4 alongside those changes and finish it before phase 5. Start desktop preparation after phase 2 and release after the web pilot and rollout.

## 0. Measure the current product

- [ ] Separate staging credentials, Firebase, Worker, room storage, media and relay resources from production.
- [ ] Require explicit environment settings. Remove configuration discovery from the deployed site and prevent automatic promotion of an unverified build.
- [ ] Run lint, type checks, unit and Worker tests, database rules, browser tests and production build on every change.
- [ ] Measure admission, first playback, speech gaps, freezes, reconnections, provider requests and traffic without recording meeting content.
- [ ] Begin with three speakers, add the fourth, share a document, pin someone, stop sharing and reconnect. Save a baseline on real devices.

**Exit test.** Reproduce the call on the real staging media service and show the timestamped results. Verify that a failed check blocks promotion. Estimate the remaining work against these results.

## 1. Keep conversations audible

- [ ] Separate voice playback and speaker detection from camera tiles. Maintain one playback path per source.
- [ ] Update subscriptions incrementally on the client and Worker. Keep healthy tracks during failed changes and prevent duplicate audio.
- [ ] Handle autoplay restrictions, microphone switching, headset loss, echo, noise, gain and mute recovery.
- [ ] Recover only failed connections where possible. Test relay fallback and preserve the user’s device choices.

**Exit test.** Repeat the baseline with continuous speech. Hide a speaker, switch views and start a share without an audible cut. Investigate every gap over 200 ms. If replacing video still breaks speech, trial an independent voice receiver.

## 2. Manage rooms, accounts and admission

- [ ] Version links, messages, database paths and media operations. Keep existing four-person calls working through migration.
- [ ] Support instant guest hosting, optional registration, saved preferences, reusable room creation, link rotation and account deletion.
- [ ] Give the room coordinator sole authority over live seats, permissions, presenter and waiting requests. Keep saved room defaults separate.
- [ ] Admit instant links directly by default. Require approval for reusable links and Team codes. Support temporary host overrides and explicit saved defaults.
- [ ] Authenticate returning participants, reserve the host’s seat, pause approvals during absence and never transfer host privileges. Distinguish leaving from ending a meeting.
- [ ] Replace frequent polls with room events, membership renewal and snapshot recovery. Handle stale requests and duplicate actions safely.
- [ ] Restrict media, relay, signaling and preview access to admitted participants. Verify owner-only settings and room isolation.

**Exit test.** Demonstrate guest and registered host recovery. Race two approvals for one seat. Confirm that a waiting guest receives no call content and a stale connection cannot remove a returning member.

## 3. Expand from four to eight to twelve

- [ ] Update capacity checks across the client, database, Worker and tests. Validate up to 24 incoming tracks and reject a thirteenth participant.
- [ ] Publish multiple camera quality levels where practical. Select streams per viewer and provide a fallback for limited devices.
- [ ] Adapt screen sharing to text, motion, network and processor load. Retain manual preferences and verify actual shared audio availability.
- [ ] Slow file transfers first, reduce cameras next, then adjust presentation quality. Preserve speech and restore quality gradually.
- [ ] Add delivery acknowledgments, partial delivery, retries, transfer cancellation, memory limits and cleanup. Keep chat and files temporary.
- [ ] Test a 10 MiB transfer with 11 recipients. Evaluate a single outgoing copy through the media service only if direct transfers fail the quality tests.

**Exit test.** Share a screen with sound in a 12-person room on one office connection. Degrade one viewer’s network and recover it without disrupting others. Verify no false delivery reports or unintended throttling.

## 4. Complete the browser experience

- [ ] Unify invite links and Team codes. Add pre-call invitations, device preview, microphone level, permission recovery and clear waiting states.
- [ ] Implement a responsive gallery and Focus view with presenter, active speaker and pinned person. Keep each viewer’s choice independent.
- [ ] Provide clear controls for sharing, meeting access, retry, leaving and ending. Restore the previous layout after sharing.
- [ ] Support phone orientation changes, background return, touch, keyboard, screen readers, zoom, contrast and reduced motion.

**Exit test.** Have a new host run a design review without coaching. Verify readable text, a working gallery and continuous speech on desktop and mobile browsers.

## 5. Qualify and release the web product

- [ ] Review permissions, code expiry, storage rules, link previews, deployed headers, dependency updates, secret rotation and diagnostic redaction.
- [ ] Test browser and device combinations, weak connections, provider failure, restart recovery and concurrent meetings. Record supported features by platform.
- [ ] Run the [release tests](./iconnect-engineering-master-plan.md#release-tests), including three full 60-minute runs and a separate fault rehearsal.
- [ ] Confirm join and recovery targets, measure cost per participant-hour, set spending alerts and cap new demand within demonstrated capacity.
- [ ] Assign an incident contact, exercise alerts, restore a backup and rehearse rollback while existing calls finish.
- [ ] Pilot with five teams. Resolve blocking feedback, then expand by new meeting from 5% to 25% to 100% after reviewing each cohort.

**Exit test.** Publish the release evidence, supported browser matrix, limitations and cost report. Stop promotion for access failures, unexplained speech loss, unstable capacity or failed rollback.

## 6. Release macOS and Windows

- [ ] Update desktop links, account flows and permissions. Provide a browser fallback for incompatible installations.
- [ ] Verify window and display capture, cancellation, system audio availability and microphone behavior on each supported OS.
- [ ] Sign Windows installers, sign and notarize macOS builds and verify update authenticity and recovery.
- [ ] Test installation, cold and warm invite opening, cross-platform meetings, upgrades and uninstall on advertised architectures.

**Exit test.** Release each verified installer separately after web launch. Confirm a desktop host and browser guests can complete the same meeting rehearsal. Monitor each release and retain a working rollback.

## Completion record

For every release candidate record its build ID, owner, supported devices, evidence links, measured join and recovery times, failures, estimated operating cost and rollback version. Close the roadmap when web and both desktop releases meet the [release decision](./iconnect-engineering-master-plan.md#release-decision).
