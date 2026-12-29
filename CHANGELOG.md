# Changelog

Releases of Quick Hellou. The version number lives in [VERSION](VERSION); the
video chat shows it in the page footer. Each release is tagged `v<version>` in
git.

## 2.0.0 (December 2026)

### Calls

- "Setup future talk" works again (in the call footer, on wider screens):
  pick a time, and the invitee gets an email with the room link, the time
  with its time zone, and a calendar file. The old scheduler page sent no
  link and no time zone; it and its date picker library are gone.
- The video chat speaks Polish, German and Spanish as well as English: pages,
  the call screen and invitation emails follow the browser's language, or
  the one picked in the switcher (home page and call footer, and the call's
  More menu). The first translations are machine-made and want a review;
  see [docs/i18n.md](docs/i18n.md).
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
- A join screen for people opening a link: camera preview, microphone and
  camera on / off, a microphone level meter, the name others will see, and the
  camera, microphone and speaker to use (with a test sound). The choice is
  kept for the next calls, and Settings in the new "More" menu changes the
  devices during the call.
- Raise hand: a ✋ on your tile, numbered in the order hands went up, and a
  count above the tiles; people who join later see it too. Reactions
  (👍 👏 ❤️ 😂 😮 🎉) float up over the call with the sender's name.
- Connection bars on every tile, and a note when your own connection is weak.
- Picture-in-picture (More menu or P): the speaker or the shared screen
  floats over other tabs and apps, and follows whoever speaks.
- Background blur in group calls (join screen, More menu or B): the room
  behind you is blurred on your own device before the video goes out. The
  blur engine (MediaPipe, about 10 MB, then cached) and its model are served
  by this server, not a CDN, and load only when blur is first turned on. The
  choice is kept for the next calls; offered in browsers with WebGL2 and
  WebCodecs (Chrome, Edge, recent Safari and Firefox). Joining while blur is
  still loading sends the camera once it is blurred, never unblurred. If the
  blurred video stops (seen on some phones around joining), it restarts;
  if that keeps failing, blur turns off and the plain camera is shown.
- Keyboard shortcuts: M microphone, V camera, hold Space to talk while muted,
  C chat, H hand, E reactions, P picture-in-picture, B background blur, ? for
  the list.
- A QR code of the room link in the invitation, to join from a phone; on
  phones, "Switch camera" (front / back) in the More menu.
- Fixed: when a third person joined, your own small video could go black.
- The LiveKit SDK loads only when a call starts, so the page opens faster.
- Video chat pages: templates hold markup only. They share one base layout
  (`base.html`, `layouts/subpage.html`), and their styles and scripts moved
  into SCSS and TypeScript files built by webpack (the landing page gets its
  own `home.css`). Text pages no longer load the call app's JavaScript and
  allow pinch zoom again. See docs/videochat.md.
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
- People who join without a name show as "Guest 1", "Guest 2"... in the
  order they joined the room, the same for everyone, and keep their number
  when they rejoin (instead of "Guest AF08"). Their name button shows it.
- Fixed: after hanging up and rejoining, the small self view could freeze on
  phones. A rejoin opened the camera and microphone a second time while the
  first ones were still running; it now reuses them.
- Host controls: whoever opens a room is its host and can lock it from the
  More menu. In a locked room new people knock and wait; the host lets them
  in or not. The host can also remove someone from the call; they then have
  to knock to come back. Needs the new `<Location /twirp>` in
  `apache-conf/quickhellou-ssl.conf` on the server.
- Connection notices in calls: "Connection lost. Reconnecting…" while the
  call reconnects, "Reconnected" when it is back, and a notice when the
  device goes offline. The weak-connection hint suggests turning the camera
  off. Coming back online after a short outage, which the call survives
  without reconnecting, also shows "Reconnected".
- Fixed: the video could freeze on phones after a switch to another app (to
  send the invite, for example) or a camera interruption. Paused videos play
  again when the page is back; a camera or microphone the phone stopped is
  opened again (another one if it is gone), in the same on / off state, and
  the others see it move again instead of a frozen picture.
- The home page builds up in sequence instead of appearing at once: the
  sidebar slides in, then the logo, tagline and call button one by one, the
  top bar drops in, the headline is drawn and the photo pops up. On tall
  screens the features heading follows them. Nothing moves with reduced
  motion.
- On phones the home page's top menu stays on one line in every language
  instead of breaking its labels in two.
- The home page's headline is text instead of a picture, so it is translated
  too. It looks the same in English.
- The language switcher in the page footers is a menu of its own (a white
  card with the current language marked, opening upwards, usable with the
  keyboard) instead of the system's plain list.
- Fixed: "Send invitation" could do nothing when sending failed or Google's
  check stalled. The wait for reCAPTCHA is capped, the button shows it is
  busy, and every failure ends in a message on the form. Refused reCAPTCHA
  checks are logged as warnings, with Google's reason.
- reCAPTCHA problems can be traced: the log says why a browser had no token
  and which score passed, and `scripts/check-recaptcha.sh` (also run by
  `deploy.sh`) follows the key from `prod.env` to the live page and asks
  Google whether it is a v3 key for the site's domains.

### Security and platform

- Signed client tokens for the collider and for every SFU room.
- Video chat runs on Django 5.2 LTS (was 3.2) on a current Python 3.11 image;
  unused legacy packages were removed.
- Apps listen on loopback only and are reached through Apache.
- Join rate limits, input validation and stricter room storage.
- Video chat pages send a strict Content-Security-Policy (scripts and styles
  from this server only), a Permissions-Policy (camera, microphone and screen
  sharing for this site only) and, in production, Strict-Transport-Security.
  `VIDEOCHAT_CSP_REPORT_ONLY=True` only reports violations; see
  [docs/videochat.md](docs/videochat.md#security-headers).
- Policy violations are reported to `/csp-report/` in the video chat and the
  console and written to the app log once each, so a blocked script or a
  resource missing from the policy shows up without a user's browser console.
- Static files get a content hash in their names (`quickhellou.16f9ce5290bc.css`):
  after a deploy browsers load the new version at once, and keep unchanged
  files cached for a year. The video chat container runs `collectstatic` when
  it starts.
- Built bundles are no longer committed: `./build.sh` makes them.
- Console runs on Django 5.2 LTS (was 4.1, out of security support) on a
  slim Python 3.11 image, with psycopg 3 and current packages. Existing
  databases need no migration and existing passwords keep working.
- Console runs several gunicorn workers in production (was one, with the
  development `--reload`); `GUNICORN_OPTS` overrides it, as for the video chat.
- reCAPTCHA v3 on the public forms: console sign-up, login and password
  reset, the widget's booking and call forms, and the video chat's "Send
  invitation" and scheduler. Low scores (below `RECAPTCHA_MIN_SCORE`, 0.5)
  are refused; Google's script loads only once someone fills in a form; off
  without `RECAPTCHA_SITE_KEY` and `RECAPTCHA_SECRET_KEY`. See
  [docs/recaptcha.md](docs/recaptcha.md).
- "Send invitation" is protected against cross-site requests: the call page
  carries a CSRF token, so another site can no longer make a visitor's
  browser send invitation emails.
- In production the video chat's session, CSRF and language cookies, and the
  console's language cookie, are sent over HTTPS only.
- Search engines and shared links: video chat pages have a canonical address
  (`VIDEOCHAT_SITE_URL`, else `https://` + `VIDEOCHAT_APP_HOST`), Open Graph
  and Twitter preview tags with a preview picture, and `/robots.txt` and
  `/sitemap.xml`. Rooms, the scheduler and the widget pages are `noindex`
  and kept out of the sitemap. The console has a `/robots.txt` that keeps the
  dashboard and API out. The home page has one `<h1>` and alt texts.
- Scheduler emails build the room link from the site address, not from the
  request's Host header.
- Django REST framework 3.18 (security fixes) in both apps; js-cookie 3 in
  the console, and patched npm build dependencies.
- Shared room links use the server's own address instead of a fixed
  `https://www.qhellou.com`, so self-hosted installs share their own links.

### Console

- The console, the website widget and all emails speak Polish, German and
  Spanish as well as English. Operators pick their language in the dashboard
  header or on their profile (kept on the profile, so it follows them to
  other devices). Each widget has a language, or follows the visitor's
  browser; existing widgets stay in English. Visitors get confirmations,
  reminders and the cancel page in the language they booked in, operators
  get missed-call emails in theirs. Machine translated for a start; see
  [docs/i18n.md](docs/i18n.md#the-console).
- Reminder emails say how long is left in words ("2 hours, 5 minutes").
- Website widgets work on the customer's own site again: the widget page may
  be framed by the widget's site (and its subdomains) only; every other
  console page still refuses to be framed.
- Calendar invites: the "appointment accepted" email carries an `invite.ics`,
  and it and the reminders have "Add to Google / Outlook / Apple" links. A
  cancelled appointment comes out cancelled in the calendar file.
- Fixed: reminder emails had an empty call link, and plain-text emails
  greeted "Hello ," instead of the customer's name.
- The widget list and widget page show whether the widget has loaded on its
  site yet.
- Live video calls: operators go Available in the console's top bar, and the
  widget offers "video call now" while someone is online. The call rings in
  the console (card, sound, browser notification); the operator who accepts
  and the visitor meet in a video chat room.
- New install code: one script tag that frames the widget and talks to it by
  `postMessage`. The widget had stopped opening on customer sites in current
  browsers; old install codes get the new loader automatically.
- Security headers: a Content-Security-Policy, a Permissions-Policy and
  Strict-Transport-Security on console pages (`CONSOLE_CSP_REPORT_ONLY`,
  `CONSOLE_HSTS_SECONDS`).
- Static files get hashed names and are cached for a year, so users see a
  new release at once. The built bundles are no longer in git.
- No inline scripts in the templates, one shared page layout, and the
  Raleway font served by the console itself: no requests to Google from the
  console or the widget.
- Fixed: delete, pause and activate links and switches inside the page did
  nothing (the page swallowed their clicks).
- Removed the public widget test page (`/dashboard/test_widget2`) and unused
  templates; `node-sass` is no longer installed.
- Calls nobody answers (missed, declined by everyone, or given up by the
  visitor) are emailed to the widget's operators with the visitor's name and
  contact details. The visitor sees that the team will get back to them, and
  can still book a time.
- **Calls** page: the history of live video calls with who answered, how long
  visitors waited, the week's totals, and a "Not answered" filter.

### Operations

- Tests run from the repository with Docker only: `tests/run-unit.sh` (Django
  tests of both apps) and `tests/e2e/run.sh` (both apps end to end in headless
  Chrome: live calls, security headers, calls, chat, screen sharing, rejoin,
  phone interruptions, background blur).
- Client builds use Node 22 (was Node 17, out of support).
- `backup.sh` backs up the console's database and uploaded files (checked,
  rotated, optionally copied to another host); `healthcheck.sh` checks the
  site, services, LiveKit, certificate, disk and backups and alerts a chat
  webhook. Both run from cron: docs/backups.md.
- `deploy.sh` restarts the console and video chat apps on every deploy, so
  changes that only touch code, templates or the JS/CSS bundles are served.
- `deploy.sh` migrates the running apps right after pulling, so a deploy
  that fails later (in the build) doesn't leave new code running on the old
  database schema.
- `build.sh`, `deploy.sh`, `logs.sh` and `security-check.sh` read settings from
  `prod.env`.
- LiveKit restarts after certificate renewals wait until no call is running.
- The home page has a features overview (video chat, widgets, booking, console)
  and a "What's new" panel; the footer shows the version.
