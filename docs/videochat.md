# Quick Hellou Video Chat application

The WebRTC based Video Chat application . It allows:
* multi-peer video chat conferences
* share screen between peers
* more to come soon, we're working on improvements and new features ... stay tuned.

# Configuration

## Environment params

Update keys in the `.env` configuration file.

## Redis port
[/videochat/redis/redis.conf](https://github.com/GenBInc/quickhellou/blob/main/videochat/redis/redis.conf)

port 6379 -> should be the same as in .env file


## App port
[/videochat/pyserver/Dockerfile](https://github.com/GenBInc/quickhellou/blob/main/videochat/pyserver/Dockerfile)

EXPOSE 8080 -> should be the same as in .env file

## App ssl_cert/key paths
Place your SSL cert and matching key here -> [/videochat/pyserver/ssl](https://github.com/GenBInc/quickhellou/tree/main/videochat/pyserver/ssl)
Files should match cert & key names in .env file

## Collider port/tls
[/goserver/src/collidermain/main.go](https://github.com/GenBInc/quickhellou/blob/main/goserver/src/collidermain/main.go)

var port -> -> should be the same as in .env file
var tls -> true/false (recommended true)

## Collider ssl_cert/key paths

[/goserver/src/collider/collider.go](https://github.com/GenBInc/quickhellou/blob/main/goserver/src/collider/collider.go)

e = server.ListenAndServeTLS("/goserver/ssl/your.crt", "/goserver/ssl/your.key")

Place your SSL cert and matching key here -> [/goserver/ssl](https://github.com/GenBInc/quickhellou/tree/main/goserver/ssl)

# Front end

Templates hold markup only. Styles and scripts are separate files, built by
webpack (`videochat/client`) into `dist/` and copied by `build.sh` into
`pyserver/static/`. Neither is committed: run `./build.sh` (or
`./build.sh --no-images`) after a checkout.

When the container starts, `collectstatic` copies `pyserver/static/` to
`pyserver/staticfiles/` with a content hash in every file name
(`css/quickhellou.16f9ce5290bc.css`, `qhv2/storage.py`); `{% static %}` links
the hashed name. Each build therefore reaches browsers at once, with no stale
cache, and unchanged files stay cached for a year. Webpack's on-demand
chunks carry their own hash (`js/chunks/<id>.<hash>.js`).

```
pyserver/templates/
  base.html              <head> of every page (meta, icons, stylesheets,
                         scripts) and blocks the pages fill
  layouts/subpage.html   text pages: logo, heading, content; no JS
  home_template.html     landing page          -> css/home.css, js/home.js
  main.html              call page             -> css/quickhellou.css, js/quickhellou.js
  contact.html, policy.html, problem.html, terms-of-use.html, full_template.html
                         text pages            -> css/quickhellou.css

client/src/
  scss/web_app.scss      call page and text pages (css/quickhellou.css)
  scss/home.scss         landing page: web_app.scss + pages/home.scss (css/home.css)
  scss/base/             page shell and loading spinner (<html class="app-shell">)
  scss/pages/            styles of one page
  scss/app/              call page components (chat, call controls, ...)
  ts/web_app.ts          call page entry (AppController)
  ts/home.ts             landing page entry (HomeController, WhatsNew, ScrollReveal)
  ts/com/quickhellou/    application code; Analytics.ts starts Google Analytics
```

Rules of thumb:

- No `<style>`, inline `<script>` or `style="..."` in templates: add a SCSS
  file under `scss/` (imported by an entry stylesheet) or a TypeScript module
  started by the page's entry.
- Values a script needs from Django go into the markup (`<meta>` tags such as
  `room_id`, or `data-*` attributes), not into inline scripts.
- A new page extends `base.html` (or `layouts/subpage.html`) and sets
  `title`, and `styles` / `scripts` when it needs other files.
- `scheduler.html` is "Setup future talk" (`videochat/views/scheduler.py`,
  `ts/scheduler.ts`): see [Setup future talk](#setup-future-talk).
- `widget_test.html` is legacy: its bundle (the console's `qh.min.js`) is not
  part of this build.
- Write `{% static 'images/x.svg' %}`, without a leading slash.

## Security headers

`qhv2/security_headers.py` adds to every page:

- `Content-Security-Policy`: scripts, styles, workers and images from this
  server; connections to it, to the LiveKit server (`LIVEKIT_URL`) and the
  collider; Google Analytics; the Raleway font from fonts.gstatic.com;
  `wasm-unsafe-eval` for the background blur's WebAssembly. Pages cannot be
  framed by other sites.
- `Permissions-Policy`: camera, microphone, screen sharing, fullscreen and
  picture-in-picture for this site only; location, payments, USB and the
  like for nobody.

Django adds `Strict-Transport-Security` (a year, when `DJANGO_DEBUG` is off),
`Cross-Origin-Opener-Policy`, `Referrer-Policy`, `X-Content-Type-Options`
and `X-Frame-Options`. `/admin/` and `/api/` keep Django's own pages without
the policy.

Browsers send what the policy blocked to `/csp-report/` (`report-uri`, and
`report-to` with a `Reporting-Endpoints` header). Each report is written to
the app log once, as a `csp` warning: the directive, what was blocked and the
page, without query strings. The same report again is skipped for ten
minutes, one address is logged at most 60 times in ten minutes, and bodies
over 16 KB are refused. Read them with `./logs.sh` and look for `csp`.

| Setting | Default | |
|---|---|---|
| `VIDEOCHAT_CSP_REPORT_ONLY` | `False` | `True`: report violations in the browser console, block nothing |
| `VIDEOCHAT_CSP_CONNECT_SRC` | empty | more origins scripts may connect to, comma separated |
| `VIDEOCHAT_HSTS_SECONDS` | `31536000` (`0` with `DJANGO_DEBUG=True`) | `0` turns HSTS off |

A new external service (a script, font or API) must be added to the policy,
or the browser blocks it.

## Setup future talk

"Setup future talk" in the call footer opens `/scheduler/<room>` in a new
tab, so the call goes on. The button is shown on wider screens only. Plain
`/scheduler` starts a room of its own.

The sender picks a date and time, the invitee's email and an optional topic.
The page sends the time zone of the sender's browser along. Without
JavaScript, the time is read as UTC, and the page says so.

The email goes out in the sender's language. It has the room link, the time
with its time zone, the topic, and an `invite.ics` calendar file (30 minutes,
in UTC, so every calendar shows it in its own time). Times in the past or
more than a year ahead are refused.

It shares its limits with "Send invitation" (`SendInvitation` in
`views/main.py`): 5 per address in 10 minutes, 20 a day, 5 a day to one
recipient, and 300 a day in all. The email goes through the same `EMAIL_*`
server.
