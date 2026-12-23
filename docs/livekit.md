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
| Proxy | `<Location /rtc>` in `apache-conf/quickhellou-ssl.conf` |
| Access tokens | `videochat/pyserver/videochat/views/livekit.py`, issued by `/join` |
| Browser client | `SfuCall.ts` behind `MediaCommunication.ts` (videochat/client) |
| Browser test | `videochat/client/e2e/run.sh` |
| Settings | `VIDEOCHAT_SFU`, `LIVEKIT_*` in `prod.env` (template: `.env`) |

`VIDEOCHAT_SFU` switches all calls between the SFU (`True`) and the old
browser-to-browser path through the collider and coturn (`False`). It is read
when a page loads, so switching it (and restarting `videochat_pyserver`) only
affects calls started afterwards.

## How a call works

1. `/join/<room>` returns a client id and a LiveKit token for that room and
   identity (valid 10 minutes for the first connect). Nothing is stored in
   Redis: LiveKit keeps the participants, so a closed tab leaves no stale state.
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
6. Text chat goes over LiveKit's data channel (topic `chat`).
7. Over the room limit the server refuses the connection and the browser
   opens `/full`.

## Ports

| Port | Use | Public |
|---|---|---|
| 7880/tcp | signalling (HTTP + websocket) | **no**: `127.0.0.1`, through Apache `wss://qhellou.com/rtc` |
| 7882/udp | media (all participants share this port) | yes |
| 7881/tcp | media when UDP is blocked | yes |
| 443/udp | TURN over UDP (Apache uses 443/tcp only) | yes |
| 5349/tcp | TURN over TLS | yes |
| 30000-40000/udp | TURN relay sockets, used on the host only | no rule needed |

The container uses the host network, so these are host ports: ufw controls them
(unlike Docker-published ports, which bypass ufw).

```bash
ufw allow 7881/tcp
ufw allow 7882/udp
ufw allow 443/udp
ufw allow 5349/tcp
```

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

Browsers try, in order: UDP 7882, TCP 7881, TURN/UDP 443, TURN/TLS 5349.
A network that lets through nothing but TLS to 443/tcp (some corporate
proxies) blocks all four. Serving TURN/TLS on 443/tcp too would need a second
public IP or an SNI router (haproxy/sslh) in front of Apache; add it if users
behind such proxies report problems.

The TURN/TLS certificate is the Let's Encrypt certificate of
`LIVEKIT_TURN_DOMAIN` (default `qhellou.com`), read from `LETSENCRYPT_DIR`.
LiveKit loads it only at startup: the certbot deploy hook
(`apache-conf/letsencrypt-deploy-hook.sh`) restarts the container after a
renewal, which drops calls in progress (once every ~60 days).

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
   LETSENCRYPT_DIR=/etc/letsencrypt
   ```

2. Firewall: the ufw rules above.
3. Apache 2.4.47 or newer (`apache2 -v`), with `a2enmod proxy proxy_http`.
   Copy the new `<Location /rtc>` block into the vhost, then
   `apachectl configtest && systemctl reload apache2`.
4. Certbot hook: reinstall it (it now restarts `livekit` too):
   `sudo install -m 755 apache-conf/letsencrypt-deploy-hook.sh /etc/letsencrypt/renewal-hooks/deploy/quickhellou.sh`
5. `./deploy.sh` starts the `livekit` service with the others.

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
./videochat/client/e2e/run.sh     # SFU client (17 checks) and tile layout for 1-30 people (19 checks, screenshots in e2e/out)
```
 A 30-person call needs roughly 30 x 1.5-2 Mbit/s in and, depending on
how many videos each person shows at once, 50-100 Mbit/s out.

## Local development

`.env` has dev values: `LIVEKIT_USE_EXTERNAL_IP=false`, `LIVEKIT_NODE_IP=127.0.0.1`,
TURN off, `LIVEKIT_URL=ws://localhost:7880` (no Apache in dev). Host
networking on Docker Desktop must be turned on (Settings > Resources >
Network > "Enable host networking"), otherwise the browser can't reach the
container's ports.
