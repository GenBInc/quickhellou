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
`pyserver/static/`.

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
- `scheduler.html` and `widget_test.html` are legacy: their bundles
  (`scheduler.bundle.js`, the console's `qh.min.js`) are not part of this build.

