<div align="center">
  <img src="https://github.com/GenBInc/quickhellou/blob/main/social_assets/repo_header_cropped.png" alt="Quick Hellou"/>
</div>
<h3 align="center">
  Quick Hellou, lets you do just that: connect for a quick hello with anyone you like!
</h3>

<p align="center">
    Free, open source video chat in the browser, plus a scheduler and website widgets for your business.
    No accounts to set up for a call: one click and you have a link to a private video chat room.
</p>
<p align="center">
    <a href="https://github.com/GenBInc/quickhellou/blob/main/LICENSE.md">
        <img alt="License" src="https://img.shields.io/github/license/genbinc/quickhellou" />
    </a>
    <a href="https://github.com/GenBInc/quickhellou/pulls">
        <img alt="Contribs Welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" />
    </a>
    <a href="http://commitizen.github.io/cz-cli/">
        <img alt="Commitizen friendly" src="https://img.shields.io/badge/commitizen-friendly-brightgreen.svg" />
    </a>
</p>

# Quick Hellou

<div align="center">
  <img src="https://github.com/GenBInc/quickhellou/blob/main/social_assets/qh-screens.png" alt="Quick Hellou Stay Connected"/>
</div>

Try it at [qhellou.com](https://qhellou.com). Current release: **2.0.0**
(see [What's new](#whats-new-in-200) and the [changelog](CHANGELOG.md)).

## Features

**Video chat** (free, no account)

- **One click to start**: open a room and share the link. No installs.
- **Group calls up to 30 people** through a LiveKit media server; two-person
  calls can also run browser to browser.
- **Screen sharing**, including a browser tab's sound. The newest share is shown
  large; viewers on weak connections get a lighter version instead of a frozen
  picture.
- **Names and mute indicators** on every video tile; rename yourself during the
  call.
- **Grid and speaker views**, pinning, works on desktop and phone
  browsers.
- **Chat with files and pictures**: paste (Ctrl+V), drop or attach, up to
  25 MB, sent directly to the others in the call and never stored.
- **Join screen**: check your camera and microphone (with a level meter),
  pick the camera, microphone and speaker, and set your name before joining.
  Devices can be switched during the call too.
- **Raise hand and reactions** (👍 👏 ❤️ 😂 😮 🎉), and connection bars on every
  tile.
- **Background blur**, processed on your own device, with nothing loaded from
  third parties.
- **Picture-in-picture**, keyboard shortcuts (M, V, hold Space to talk, ...),
  a QR code to join from a phone, and front / back camera switching on phones.
- **Steady connections**: calls recover from short network drops, and TURN on
  port 443 helps on restrictive networks.

**For your business** (the console)

- **Website widget**: a video call button for your site; visitors reach your
  team live.
- **Appointment booking**: visitors pick a time from your calendar; invitations
  and reminders go out by email.
- **Team console**: operators answer calls and manage widgets, appointments
  and team members.

**Open source**: MIT licensed, runs on one server with Docker.

<div align="center">
  <img src="https://github.com/GenBInc/quickhellou/blob/main/social_assets/qh-screens-2.png" alt="Quick Hellou screens"/>
</div>

## What's new in 2.0.0

- Group calls of up to 30 people through a LiveKit SFU, with its own TURN server.
- Names, mute indicators, screen sharing with tab sound, faster page loads.
- A new chat with files and pictures; a join screen with device checks; raise
  hand, reactions, background blur, picture-in-picture and keyboard shortcuts.
- Signed access tokens for every room; apps reachable only through Apache.
- Video chat on Django 5.2 LTS.
- Scripts to build, deploy, read logs and audit the server, reading `prod.env`.

Full list: [CHANGELOG.md](CHANGELOG.md).

## How it fits together

```
                 browser
                    |
          Apache (80/443, TLS)  -------------------------+
          |         |          \                          |
   videochat     console      /rtc                        |
   (Django)      (Django)      |                          |
      |   \          |       LiveKit SFU  <-- media -->  browsers
    Redis  \      Postgres   (7881/tcp, 7882/udp, TURN 443/udp)
            \
         collider (Go websocket, 8099)  <-- signalling for browser-to-browser calls
         coturn (TURN for browser-to-browser calls)
```

| Part | Folder | What it does |
|---|---|---|
| Video chat | `videochat/` | Django app (`pyserver`) and TypeScript client (`client`): rooms, joining, the call page |
| Console | `console/` | Django app and client: helpdesk, widgets, appointments, team |
| Collider | `goserver/` | Go websocket server for browser-to-browser (mesh) call signalling |
| LiveKit | `livekit/` | SFU media server for group calls, with built-in TURN |
| TURN | `turn/` | coturn setup for browser-to-browser calls |
| Apache | `apache-conf/` | Virtual hosts, `/rtc` proxy to LiveKit, certificate renewal hook |
| Scripts | repo root, `scripts/` | `build.sh`, `deploy.sh`, `logs.sh`, `security-check.sh` |

Tech stack: Docker, WebRTC, LiveKit, Go, Python (Django), TypeScript,
Redis, PostgreSQL, Apache.

<div align="center">
  <img src="https://github.com/GenBInc/quickhellou/blob/main/social_assets/techstack.png" alt="Tech Stack"/>
</div>

## Run it locally

You need [Docker](https://www.docker.com) (Docker Desktop on Windows and
macOS). Node.js, Python and Go are not needed on the host: everything builds
in containers.

1. Clone the repository:
   ```bash
   git clone https://github.com/GenBInc/quickhellou.git
   cd quickhellou
   ```
2. `.env` already holds development values (self-signed `localhost`
   certificates, dev-only passwords). Leave it as it is for a first run.
3. Start everything (video chat and console):
   ```bash
   docker compose -f docker-compose.yml -f videochat/docker-compose.yml \
     -f console/docker-compose.yml --env-file .env up --build
   ```
   Video chat only:
   ```bash
   docker compose -f docker-compose.yml -f videochat/docker-compose.yml \
     --env-file .env up --build
   ```
4. Open <https://localhost:8080> (video chat) and <https://localhost:8081>
   (console), and accept the self-signed certificate. Open the collider once
   too, <https://localhost:8099>, so the browser accepts its certificate.

Group calls through LiveKit in development: set `VIDEOCHAT_SFU=True` in
`.env` and turn on host networking in Docker Desktop (Settings > Resources >
Network > "Enable host networking"); see
[docs/livekit.md](docs/livekit.md#local-development).

## Install on a server

These steps set up a fresh Linux server (Debian or Ubuntu) with a public IP and
a domain. Replace `example.com` with your domain.

### 1. Prerequisites

- Docker with the Compose plugin, git, curl, openssl.
- Apache 2.4.47 or newer (`apache2 -v`) with the modules
  `a2enmod proxy proxy_http ssl rewrite`.
- DNS: `example.com` and `console.example.com` point to the server.

### 2. Get the code and create `prod.env`

```bash
git clone https://github.com/GenBInc/quickhellou.git /home/webapps/quickhellou
cd /home/webapps/quickhellou
cp .env prod.env
chmod 600 prod.env
```

`prod.env` is gitignored and holds every real setting and secret; never put
real values in `.env`, which is public. Set at least:

| Setting | Value |
|---|---|
| `DJANGO_DEBUG` | `False` |
| `SECRET_KEY` | a long random value, e.g. `openssl rand -hex 33` |
| `REDIS_PASSWORD`, `POSTGRES_PASSWORD` | long random values |
| `COLLIDER_SECRET` | `openssl rand -hex 32` |
| `VIDEOCHAT_APP_HOST`, `HELPDESK_APP_HOST` | `example.com`, `console.example.com` |
| `VIDEOCHAT_SITE_URL` (optional) | `https://example.com`: the canonical address in links and search results; default `https://` + `VIDEOCHAT_APP_HOST` |
| `RECAPTCHA_SITE_KEY`, `RECAPTCHA_SECRET_KEY` (optional) | a reCAPTCHA v3 key for your domains: bot checks on the public forms ([docs/recaptcha.md](docs/recaptcha.md)) |
| `VIDEOCHAT_ALLOWED_HOSTS`, `HELPDESK_ALLOWED_HOSTS` | e.g. `example.com,www.example.com` and `console.example.com` |
| `CERT_FILE`, `KEY_FILE`, `LETSENCRYPT_DIR` | your Let's Encrypt certificate ([docs/letsencrypt.md](docs/letsencrypt.md)) |
| `EMAIL_*`, `SUPPORT_EMAIL` | your mail server, for invitations and reminders |
| `GIT_BRANCH` | the branch to deploy |
| `QH_STACK` | `all` (video chat and console) or `videochat` |

LiveKit settings (`LIVEKIT_*`, keys from
`docker run --rm livekit/livekit-server:v1.14.1 generate-keys`) are listed in
[docs/livekit.md](docs/livekit.md#setup-on-the-server).

### 3. Certificates and Apache

Issue the certificate with certbot as described in
[docs/letsencrypt.md](docs/letsencrypt.md), then install the virtual hosts
(adjust the domain names in them first):

```bash
sudo cp apache-conf/quickhellou.conf apache-conf/quickhellou-ssl.conf \
        apache-conf/console.quickhellou.conf apache-conf/console.quickhellou-ssl.conf \
        /etc/apache2/sites-available/
sudo a2ensite quickhellou quickhellou-ssl console.quickhellou console.quickhellou-ssl
sudo apachectl configtest && sudo systemctl reload apache2
```

Apache forwards the sites to the apps on `127.0.0.1` and `/rtc` to LiveKit.

### 4. Firewall

Open these ports (in your host firewall and in the provider's network firewall,
if any):

| Port | Used by |
|---|---|
| 22/tcp | SSH |
| 80/tcp, 443/tcp | Apache |
| 443/udp, 7881/tcp, 7882/udp | LiveKit media and TURN |
| 8099/tcp | collider (browser-to-browser calls) |
| 3478/udp+tcp, 49152-50151/udp | coturn (browser-to-browser calls) |

Everything else (Redis, Postgres, the Django apps, LiveKit signalling) listens
on `127.0.0.1` only. Details: [docs/server-hardening.md](docs/server-hardening.md).

For large calls, raise the UDP buffers once:
```bash
printf 'net.core.rmem_max=5000000\nnet.core.wmem_max=5000000\n' | sudo tee /etc/sysctl.d/90-livekit.conf
sudo sysctl --system
```

### 5. Deploy

```bash
./deploy.sh
```

This builds the JavaScript bundles and Docker images and starts every service.
Check with `./logs.sh status` and open `https://example.com`.

### 6. Group calls (LiveKit)

Start with `VIDEOCHAT_SFU=False` and test a two-person call. Then set
`VIDEOCHAT_SFU=True` in `prod.env` and run `./deploy.sh --no-pull --no-client`.
`curl -s -o /dev/null -w '%{http_code}\n' https://example.com/rtc/validate`
must print `401` (Apache reaches LiveKit).

### 7. Certificate renewal and checks

```bash
sudo install -m 755 apache-conf/letsencrypt-deploy-hook.sh /etc/letsencrypt/renewal-hooks/deploy/quickhellou.sh
sudo install -m 755 livekit/restart-when-idle.sh /usr/local/sbin/quickhellou-livekit-restart
echo '*/10 * * * * root /usr/local/sbin/quickhellou-livekit-restart' | sudo tee /etc/cron.d/quickhellou-livekit-restart
sudo certbot renew --dry-run
sudo ./security-check.sh
```

After a renewal LiveKit restarts only when no call is running.
`security-check.sh` changes nothing; it lists what to fix.

## Day-to-day operation

| Command | What it does |
|---|---|
| `./deploy.sh` | Fetch `GIT_BRANCH`, build, restart. Fast-forward only; refuses to run over local changes; prints the previous commit for a rollback |
| `./deploy.sh --no-pull` | Rebuild and restart the current checkout |
| `./deploy.sh --no-client` | Skip the JavaScript/CSS bundles |
| `./build.sh` | Bundles and images only (`--no-client`, `--no-images`) |
| `./logs.sh` | Container status and recent logs; `./logs.sh -f livekit`, `./logs.sh errors`, `./logs.sh -h` |
| `sudo ./security-check.sh` | Read-only audit of the server |
| `./backup.sh` | Back up the console's database and uploaded files (daily from cron, [docs/backups.md](docs/backups.md)) |
| `./healthcheck.sh` | Check the site, services, LiveKit, certificate, disk and backups; alerts a chat webhook (every 5 minutes from cron) |

**Rollback**: `git checkout <previous commit>` and `./deploy.sh --no-pull`.
To turn group calls off, set `VIDEOCHAT_SFU=False` and run
`./deploy.sh --no-pull --no-client`.

For a private fork, `deploy.sh` can fetch with a read-only token: set
`GIT_USERNAME` and `GIT_TOKEN` in `prod.env` (GitHub: a fine-grained token with
"Contents: Read").

## Tests

Everything runs in Docker; on Windows use Git Bash.

```bash
# Django tests of the console (on PostgreSQL) and the video chat
tests/run-unit.sh                 # or: tests/run-unit.sh console | videochat

# The whole apps in headless Chrome (tests/e2e/README.md)
tests/e2e/run.sh                  # or: console | videochat [spec.js ...]
NO_BUILD=1 tests/e2e/run.sh videochat rejoin.js   # reuse the last build

# Collider (Go)
cd goserver/src/collider && go test -race ./...

# Browser tests of the call client parts: SFU calls, screen sharing, layouts with 1-30
# people, TURN over TLS, browser-to-browser reconnects
./videochat/client/e2e/run.sh
```

## Releases

The version is in [VERSION](VERSION) and shows in the page footer. For a
release, update `VERSION` and [CHANGELOG.md](CHANGELOG.md), commit, and tag:

```bash
git tag -a v2.0.0 -m "Quick Hellou 2.0.0"
git push origin v2.0.0
```

## Documentation

| Topic | File |
|---|---|
| Video chat settings and front-end structure | [docs/videochat.md](docs/videochat.md) |
| Console settings | [docs/console.md](docs/console.md) |
| LiveKit: calls, ports, TURN, setup, load tests | [docs/livekit.md](docs/livekit.md) |
| Let's Encrypt certificates | [docs/letsencrypt.md](docs/letsencrypt.md) |
| Server hardening | [docs/server-hardening.md](docs/server-hardening.md) |
| Backups and health checks | [docs/backups.md](docs/backups.md) |
| Languages and translations | [docs/i18n.md](docs/i18n.md) |
| coturn (browser-to-browser calls) | [docs/turn.md](docs/turn.md) |
| Collider | [docs/goserver.md](docs/goserver.md) |

## Contributing

Please read the [Contributing Guide](CONTRIBUTING.md) before submitting a pull
request.

## License

Quick Hellou is released under the [MIT License](LICENSE.md).
