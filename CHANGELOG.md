# Changelog

Releases of Quick Hellou. The version number lives in [VERSION](VERSION); the
video chat shows it in the page footer. Each release is tagged `v<version>` in
git.

## 2.0.0 (December 2026)

### Calls

- Group calls through a LiveKit SFU, up to 30 people per room (`VIDEOCHAT_SFU`,
  see [docs/livekit.md](docs/livekit.md)). Two-person calls without the SFU work
  as before.
- Names on video tiles: set your name from the call bar and change it during
  the call. Links can carry `?name=`.
- Mute indicators: a mic icon for muted microphones, initials when the camera
  is off.
- Screen sharing for large calls: the screen goes out as simulcast (a sharp
  layer and a light one for small tiles and weak connections), a shared tab's
  sound is sent too, and with several shares the newest is shown large.
  Fixed: sharing a tab with sound sent the sound instead of the screen. The
  call's own tab and the whole system's sound can no longer be shared.
  A labelled "Share Screen" button sits in the footer, next to "Send
  invitation", and turns into "Stop Sharing" while you share.
- "Start a video chat" goes straight into the call and shows the invitation
  overlay; there is no "Join" step for whoever started the room. People
  opening the shared link are still asked to join.
- A new text chat: names and times on messages, clickable links, line breaks
  (Shift+Enter), and files and pictures. Attach with the paperclip, paste
  (Ctrl+V, also a screenshot) or drop files anywhere on the call; pictures show
  in the chat and open large. Files go straight to the others through the SFU,
  up to 25 MB each, and are never stored on the server. While the chat is
  closed, a new message shows a short preview and a count on the chat button.
- The LiveKit SDK loads only when a call starts, so the page opens faster.
- Joining retries briefly when two people race for the last place in a room.
- Fixed: in the built (minified) client, joining a group call failed, so after
  "Join" the invitation overlay never appeared. The old minifier broke the
  LiveKit SDK; it is updated, and the e2e tests now run minified code. A
  failed join is no longer taken for a closed call, and the "room is full"
  page works again.
- Mesh calls recover after short network drops (ICE restart), and the
  signalling connection reconnects by itself.
- LiveKit's built-in TURN on UDP 443 helps on restrictive networks; TURN over
  TLS on 443 is available with the optional SNI router.

### Security and platform

- Signed client tokens for the collider and for every SFU room.
- Video chat runs on Django 5.2 LTS (was 3.2) on a current Python 3.11 image;
  unused legacy packages were removed.
- Apps listen on loopback only and are reached through Apache.
- Join rate limits, input validation and stricter room storage.

### Operations

- `build.sh`, `deploy.sh`, `logs.sh` and `security-check.sh` read settings from
  `prod.env`.
- LiveKit restarts after certificate renewals wait until no call is running.
- The home page has a features overview (video chat, widgets, booking, console)
  and a "What's new" panel; the footer shows the version.
