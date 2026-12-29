# LiveKit SFU (video calls)

Video calls are moving from browser-to-browser connections (mesh: every
participant sends its camera to every other one, at most 8 people) to a
LiveKit SFU on the same host: every participant sends one stream (simulcast:
three qualities) to the server, which forwards to each viewer the quality that
viewer needs. That is what makes calls of up to 30 people work.

| Piece | Where |
|---|---|
| Server config | `livekit/livekit.yaml` (no secrets) |
| Container | service `livekit` in `videochat/docker-compose.yml` (host network) |
| Proxy | `<Location /rtc>` and `<Location /twirp>` (server API) in `apache-conf/quickhellou-ssl.conf` |
| Host controls | `videochat/pyserver/videochat/views/host.py`, `HostControls.ts` |
| Access tokens | `videochat/pyserver/videochat/views/livekit.py`, issued by `/join` |
| Browser client | `SfuCall.ts` behind `MediaCommunication.ts` (videochat/client) |
| Browser test | `videochat/client/e2e/run.sh` |
| Restart after certificate renewal | `livekit/restart-when-idle.sh` (cron) |
| TURN over TLS on 443/tcp (optional) | `livekit/sni-router.cfg`, `apache-conf/sni-router.conf` |
| Settings | `VIDEOCHAT_SFU`, `LIVEKIT_*` in `prod.env` (template: `.env`) |

`VIDEOCHAT_SFU` switches all calls between the SFU (`True`) and the old
browser-to-browser path through the collider and coturn (`False`). It is read
when a page loads, so switching it (and restarting `videochat_pyserver`) only
affects calls started afterwards.

## How a call works

1. `/join/<room>?name=<display name>` returns a client id and a LiveKit token
   for that room and identity (valid 10 minutes for the first connect), with
   the display name in it. LiveKit keeps the participants, so a closed tab
   leaves no stale state; Redis only holds the room's guest numbers and host
   controls (step 8), which expire with the room. The page loads the
   LiveKit SDK as a separate bundle (`js/chunks/`) at this point, so pages
   that make no SFU call don't download it.
2. The browser connects to `wss://qhellou.com/rtc` and publishes its
   microphone and camera. The camera goes out as simulcast: 180p, 360p and
   720p layers.
3. Each remote participant gets a tile. LiveKit attaches its tracks to the
   tile's video element and, from the element's size and visibility, sends
   only the layer that fits (adaptive stream); hidden tiles and background tabs
   get no video at all. Layers nobody watches are not even encoded (dynacast).
4. Screen sharing is a separate track at full resolution, shown in the
   sharer's tile instead of the camera until sharing stops.
5. Tiles (`RemoteVideos.ts`, `VideoGrid.ts`): a grid of up to 12 tiles per
   page on wide screens (6 on tablets, 4 on phones), sized to fill the screen,
   with page buttons above it; or speaker view, one large tile and a strip of
   small ones. The current speaker is outlined and, when on another page,
   swapped onto the current one; in speaker view the large tile follows the
   speaker. A screen share takes the large tile while it lasts; clicking a
   tile pins it large. Tiles off the page are hidden, so they cost no
   download.
6. Names and muted state: each tile shows the participant's name, or
   "Guest 1", "Guest 2"... (numbered by the server in the order people
   joined, the same for everyone, kept on a rejoin), and a
   crossed-out microphone when they are muted. With the camera off it shows
   their initials instead of a black picture. Mute buttons go through
   LiveKit, so the others see the state. The name comes from `?name=` in the
   room URL or from what the user typed in an earlier call (kept in the
   browser). The "Set your name" button above the tiles changes it during
   the call. Django and the browser both strip control and direction
   characters, and cut it to 40 characters; tiles show it as text only.
7. Text chat goes over LiveKit's data channel (topic `chat`), files as byte
   streams (topic `chat-file`), reactions as data messages (topic
   `reaction`; only the six known emojis are shown). A raised hand is the
   participant attribute `hand` (when it went up, or empty), so people who
   join later see it; the token's `canUpdateOwnMetadata` allows setting it.
   Connection bars on the tiles come from LiveKit's connection quality.
   Background blur is LiveKit's track processor (`@livekit/track-processors`)
   on the camera track: the blurred copy is what gets published. Its
   MediaPipe runtime and model are served from `/static/mediapipe/`:
   `build.sh` copies the runtime (`wasm/`, not in git) from the client's
   `node_modules` after the build; the model `selfie_segmenter.tflite` is in
   git.
8. Host controls: the first browser to join a room is its host. `/join`
   gives it a secret (stored hashed in Redis, kept in the browser's
   localStorage), so it stays the host after a rejoin or a reload. The host
   has "Lock room" in the More menu: in a locked room `/join` answers
   `KNOCK` instead of a token, the person waits on "Waiting for the host to
   let you in" (polling `/knock/<room>/<id>`), and the host gets a card with
   Admit / Deny; once admitted, the browser joins again and gets its token.
   The host's tiles have "Remove": the app calls LiveKit's
   `RoomService/RemoveParticipant` (through `/twirp`, with a 60-second admin
   token for that room; `LIVEKIT_API_URL` overrides the address), the
   person sees "The host removed you from the call", and their address has
   to knock to come back even when the room is open. Without Redis the call
   still works, without host controls.
9. Over the room limit the server refuses the connection and the browser
   opens `/full`. A failed join is retried twice (after 1 s and 2.5 s): two
   people taking the last place at once can both pass the server's first
   size check, and the one refused later is then told the room is full like
   anyone else.

## Ports

| Port | Use | Public |
|---|---|---|
| 7880/tcp | signalling (HTTP + websocket) | **no**: `127.0.0.1`, through Apache `wss://qhellou.com/rtc` |
| 7882/udp | media (all participants share this port) | yes |
| 7881/tcp | media when UDP is blocked | yes |
| 443/udp | TURN over UDP (Apache uses 443/tcp only) | yes |
| 443/tcp | TURN over TLS, only with the SNI router (below), shared with HTTPS | yes (already open) |
| 5349/tcp | TURN over TLS listener, reached by the SNI router on the host | **no** |
| 30000-40000/udp | TURN relay sockets, used on the host only | no rule needed |

The container uses the host network, so these are host ports: ufw controls them
(unlike Docker-published ports, which bypass ufw).

```bash
ufw allow 7881/tcp
ufw allow 7882/udp
ufw allow 443/udp
```

5349/tcp needs no rule (browsers are never sent there); if it was opened
earlier: `ufw delete allow 5349/tcp`.

If the hosting provider has its own network firewall, open the same ports
there.

## TURN

LiveKit's built-in TURN replaces coturn for SFU calls. Compared with the coturn
setup it has:

- per-participant credentials derived from the API secret, valid for one
  participant session (coturn uses one shared static user);
- no relaying to loopback or private addresses, and relays only to this
  server's own media ports, so it cannot be used to reach Redis, Postgres or
  other hosts;
- nothing to install on the host: it is part of the `livekit` container.

Browsers try, in order: UDP 7882, TCP 7881, TURN/UDP 443 and, with the SNI
router, TURN/TLS on 443/tcp.

LiveKit always tells browsers `turns:<LIVEKIT_TURN_DOMAIN>:443` for TURN over
TLS, whatever `tls_port` is set to; it listens on `tls_port` (5349) and
expects something on 443/tcp to pass the TLS connections on. On this server
443/tcp is Apache's, so without the router that address leads to Apache and
TURN over TLS does not work. Only networks that let through nothing but TLS to
443/tcp (some corporate proxies) need it; everyone else gets by with the
other three.

### TURN over TLS on 443/tcp (SNI router, optional)

haproxy takes over 443/tcp and routes each TLS connection by the name the
client asks for, without decrypting it: `turn.qhellou.com` goes to LiveKit's
TURN (127.0.0.1:5349), everything else goes to Apache, which moves to
127.0.0.1:8443. Apache gets the client address in a PROXY protocol header
(mod_remoteip), so its logs, fail2ban and the apps' per-client rate limits
see real addresses. `./videochat/client/e2e/run.sh` tests this setup with the
real vhost: a relay-only call over `turns:...:443`, HTTPS to the site and
`/rtc` on the same port, and the client address in Apache's log.

haproxy then carries all HTTPS traffic. It restarts with Docker
(`unless-stopped`); if it stops, the site is down until it is started again
or the change is rolled back.

1. DNS: an A (and AAAA) record `turn.qhellou.com` for the server.
2. Certificate: add the name to the existing one (the HTTP vhost already
   answers for it, so the webroot challenge works):
   `sudo certbot certonly --webroot -w /var/www/letsencrypt --cert-name qhellou.com --expand -d qhellou.com -d www.qhellou.com -d console.qhellou.com -d turn.qhellou.com`
   (keep every name the certificate has now: `sudo certbot certificates`).
3. `prod.env`:
   ```
   QH_SNI_ROUTER=true
   LIVEKIT_TURN_DOMAIN=turn.qhellou.com
   LIVEKIT_TURN_CERT_NAME=qhellou.com
   ```
4. Apache off 443/tcp, onto 127.0.0.1:8443 (see `apache-conf/sni-router.conf`):
   ```bash
   sudo a2enmod remoteip
   sudo cp apache-conf/sni-router.conf /etc/apache2/conf-available/quickhellou-sni-router.conf
   sudo a2enconf quickhellou-sni-router
   sudo cp apache-conf/quickhellou-ssl.conf apache-conf/console.quickhellou-ssl.conf apache-conf/quickhellou.conf /etc/apache2/sites-available/
   sudoedit /etc/apache2/ports.conf      # comment out both "Listen 443" lines
   sudo apachectl configtest
   ```
5. Switch (the site is unreachable for the few seconds between the two):
   ```bash
   sudo systemctl restart apache2 && ./deploy.sh
   ```
   `deploy.sh` starts `sni_router` and restarts `livekit` with the new TURN
   name. `ss -tlnp | grep ':443 '` should show haproxy, and
   `ss -tlnp | grep 8443` Apache on 127.0.0.1.

Rollback: `docker stop sni_router`, `QH_SNI_ROUTER=false` in `prod.env`,
`sudo a2disconf quickhellou-sni-router`, restore the `Listen 443` lines,
`sudo systemctl restart apache2`.

### Certificate renewal

The TURN/TLS certificate is the Let's Encrypt one named `LIVEKIT_TURN_CERT_NAME`
(default `qhellou.com`), read from `LETSENCRYPT_DIR`; its names must include
`LIVEKIT_TURN_DOMAIN`. LiveKit loads it only at startup, and a restart drops
every call. So after a renewal the certbot deploy hook
(`apache-conf/letsencrypt-deploy-hook.sh`) only marks the restart as due;
`livekit/restart-when-idle.sh`, run by cron every 10 minutes, restarts
LiveKit once no room is open (a room closes 20 s after its last participant
leaves). If calls never stop, it restarts at night (03:00-04:59) once the
restart has been due for 7 days; certificates are renewed 30 days before they
expire. It logs to syslog (`journalctl -t livekit-restart`).

coturn stays installed for mesh calls until the mesh code is removed.

## Setup on the server

1. `prod.env` (never commit it):

   ```bash
   docker run --rm livekit/livekit-server:v1.14.1 generate-keys
   ```

   ```
   VIDEOCHAT_SFU=True             # False: back to browser-to-browser calls
   VIDEOCHAT_MAX_PARTICIPANTS=30
   LIVEKIT_URL=wss://qhellou.com
   LIVEKIT_API_KEY=<API key from generate-keys>
   LIVEKIT_API_SECRET=<secret from generate-keys>
   LIVEKIT_USE_EXTERNAL_IP=true
   LIVEKIT_NODE_IP=
   LIVEKIT_TURN_ENABLED=true
   LIVEKIT_TURN_DOMAIN=qhellou.com
   LIVEKIT_TURN_CERT_NAME=qhellou.com
   LETSENCRYPT_DIR=/etc/letsencrypt
   ```

2. Firewall: the ufw rules above.
3. Apache 2.4.47 or newer (`apache2 -v`), with `a2enmod proxy proxy_http`.
   Copy the new `<Location /rtc>` block into the vhost, then
   `apachectl configtest && systemctl reload apache2`.
4. Certbot hook and the LiveKit restart after renewals:
   ```bash
   sudo install -m 755 apache-conf/letsencrypt-deploy-hook.sh /etc/letsencrypt/renewal-hooks/deploy/quickhellou.sh
   sudo install -m 755 livekit/restart-when-idle.sh /usr/local/sbin/quickhellou-livekit-restart
   echo '*/10 * * * * root /usr/local/sbin/quickhellou-livekit-restart' | sudo tee /etc/cron.d/quickhellou-livekit-restart
   ```
   The script needs `curl` and `openssl` on the host.
5. `./deploy.sh` starts the `livekit` service with the others.
6. Optional: TURN over TLS on 443/tcp (above).

## Checks

```bash
./logs.sh livekit                                  # "starting LiveKit server", "Starting TURN server"
curl -s https://qhellou.com/rtc/validate           # 401 = Apache reaches LiveKit
ss -tulnp | grep livekit                           # 7880 on 127.0.0.1 only
sudo ./security-check.sh                           # LiveKit section
```

Load test from a computer outside the server (the LiveKit CLI, `lk`):

```bash
lk --url wss://qhellou.com --api-key <key> --api-secret <secret> --legacy-auth \
   perf load-test --room loadtest --video-publishers 30 --subscribers 0 --duration 1m
```

Watch the server CPU (`top`) and bandwidth (`nload` or `vnstat -l`) while it
runs.

Browser test of the client (Docker only, any machine):

```bash
./videochat/client/e2e/run.sh     # SFU client, tile layout for 1-30 people (screenshots in e2e/out),
                                  # TURN/TLS through the SNI router, mesh ICE restart and collider reconnect
```
 A 30-person call needs roughly 30 x 1.5-2 Mbit/s in and, depending on
how many videos each person shows at once, 50-100 Mbit/s out.

## Local development

`.env` has dev values: `LIVEKIT_USE_EXTERNAL_IP=false`, `LIVEKIT_NODE_IP=127.0.0.1`,
TURN off, `LIVEKIT_URL=ws://localhost:7880` (no Apache in dev). Host
networking on Docker Desktop must be turned on (Settings > Resources >
Network > "Enable host networking"), otherwise the browser can't reach the
container's ports.
