# End-to-end tests

The real apps in headless Chrome (Puppeteer), against real servers in Docker.
Only Docker and bash are needed (Git Bash on Windows).

```bash
tests/e2e/run.sh                      # console, then video chat
tests/e2e/run.sh console              # console specs
tests/e2e/run.sh videochat blur.js    # one spec
NO_BUILD=1 tests/e2e/run.sh videochat # skip the webpack build (reuse dist/)
```

A run exits with 1 when a check prints `FAIL` or a spec crashes.
Screenshots are written to `tests/e2e/out/`. Containers and networks are
removed afterwards.

## Console (`console/`)

PostgreSQL 14, the console served by gunicorn over HTTPS as
`https://console.test:8081` (with `collectstatic`, as in production), and a
customer's page `http://shop.test` with the widget installed. `setup.py`
creates the operator `op@example.com` (password `pw-e2e-123`) and the
widget.

| Spec | Covers |
|------|--------|
| `live-calls.js` | Available / Away switch, widget badge and strip, visitor call form, ringing, the operator's call card, accept, both sides opening the room |
| `security-headers.js` | CSP, Permissions-Policy and HSTS on every page; hashed static names and their cache headers; self-hosted fonts; no third-party requests; no CSP violations; page actions without inline scripts |

## Video chat (`videochat/`)

LiveKit (`livekit/livekit.yaml`) behind TLS as `wss://livekit.test:7443`,
Redis, and the video chat as `https://video.test:8080`. Chrome uses fake
cameras and microphones.

| Spec | Covers |
|------|--------|
| `pages.js` | Every page renders with external CSS and JS only |
| `features.js` | Invite and QR code, join screen, raise hand, reactions, shortcuts, settings, phone layout |
| `chat.js` | Chat messages, pictures, lightbox, tray, phone layout |
| `share.js` | Screen sharing for the sharer and the viewers |
| `rejoin.js` | Hang up and rejoin: self view keeps moving, the camera opens once, guest names ("Guest 1") stay, blur survives |
| `interruptions.js` | Phone interruptions: a paused preview plays again, an ended camera or microphone is reopened and the others see it move |
| `blur.js` | Background blur: engine served locally, self view and what the others receive is blurred, camera off / on, join screen |

Blur runs on software WebGL here (no GPU), so it paints only a few frames a
second; the specs check that the picture moves, not its frame rate.

The client's component tests (SFU client, tile layouts, TURN over TLS, mesh
reconnects) are in `videochat/client/e2e/run.sh`.

## Writing a spec

A spec is a plain Node script: `require('puppeteer')`, print one line per
check starting with `PASS ` or `FAIL `, and end with `ALL PASSED` or
`N FAILED`. The base URL is `process.env.BASE` (default
`https://video.test:8080`); write screenshots to `/out/`.
