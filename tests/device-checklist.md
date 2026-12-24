# Device verification checklist

Use the HTTPS app with an isolated Firebase project and the deployed rules. Test direct connections first. Add the optional Worker only for the relay cases.

- [ ] Join from desktop Chrome or Edge and a second desktop browser. Confirm audio and moving video in each direction.
- [ ] Join from iOS Safari and Android Chrome on Wi-Fi. Rotate each phone. Check speaker playback, the mute and camera controls, and the shared screen view.
- [ ] Join from a phone on cellular while the laptop is on Wi-Fi. Check Direct or Relay in Stats. Switch networks during the call and check peer recovery.
- [ ] Use a native desktop picker to share a code sample with the webcam visible. Test a tab with shared audio and a window without it.
- [ ] Stop sharing from the browser toolbar. Check that screen audio stops and another person can present.
- [ ] Join a fourth participant during screen sharing and verify that the next join is rejected. Close a participant's tab and retry.
- [ ] Confirm the camera and mic indicators turn off after leaving. Try rejecting a permission and granting it again.
- [ ] Test a network or device with sustained quality pressure. Record sent and received dimensions and FPS for both camera and screen. Check recovery after restoring bandwidth.
- [ ] With authorized relay credentials, test a network that blocks direct media and confirm a selected relay candidate. Exercise an expired credential and an unavailable Worker. Check that healthy pairs stay connected.
