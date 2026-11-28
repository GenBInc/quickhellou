# Let's Encrypt certificates

One certificate (`--cert-name qhellou.com`) covers `qhellou.com`,
`www.qhellou.com` and `console.qhellou.com`. Everything reads it from the
default certbot location, `/etc/letsencrypt/live/qhellou.com/`:

| Server | Port |
| --- | --- |
| Apache | 443 |
| videochat gunicorn | 8080 |
| console gunicorn | 8081 |
| collider (goserver) | 8099 |

The containers get `/etc/letsencrypt` mounted read-only (`LETSENCRYPT_DIR` in
`prod.env`). The whole folder is mounted because the files in `live/` are
symlinks into `archive/`.

Every server loads the cert only at startup, so after a renewal the deploy hook
[`apache-conf/letsencrypt-deploy-hook.sh`](../apache-conf/letsencrypt-deploy-hook.sh)
reloads Apache and restarts the containers. Restarting the collider drops calls
that are in progress, which happens about once every 60 days.

Validation is HTTP-01 through `/var/www/letsencrypt`. The port 80 vhosts serve
`/.well-known/acme-challenge/` from there and redirect everything else to HTTPS,
so port 80 must stay open.

## `prod.env`

```
LETSENCRYPT_DIR=/etc/letsencrypt
CERT_FILE=/etc/letsencrypt/live/qhellou.com/fullchain.pem
KEY_FILE=/etc/letsencrypt/live/qhellou.com/privkey.pem
CERT_CHAIN_FILE=
```

An empty `CERT_CHAIN_FILE` makes videochat verify the collider against the
standard public CA list, which already trusts Let's Encrypt. Local development
keeps the `./ssl/localhost.*` defaults from `.env`.

## First-time setup

Certbot 2.1 (Debian 12 package) or newer.

```bash
sudo mkdir -p /var/www/letsencrypt

# 1. Port 80 vhosts first. The SSL vhosts point at /etc/letsencrypt/live/...,
#    which does not exist yet, so Apache would not start with them.
sudo cp apache-conf/quickhellou.conf apache-conf/console.quickhellou.conf /etc/apache2/sites-available/
sudo apachectl configtest && sudo systemctl reload apache2

# 2. Issue the certificate
sudo certbot certonly --webroot -w /var/www/letsencrypt \
  --cert-name qhellou.com \
  -d qhellou.com -d www.qhellou.com -d console.qhellou.com \
  -m you@example.com --agree-tos

# 3. SSL vhosts and the deploy hook
sudo cp apache-conf/quickhellou-ssl.conf apache-conf/console.quickhellou-ssl.conf /etc/apache2/sites-available/
sudo apachectl configtest && sudo systemctl reload apache2
sudo install -m 755 apache-conf/letsencrypt-deploy-hook.sh /etc/letsencrypt/renewal-hooks/deploy/quickhellou.sh

# 4. Edit prod.env (above), then rebuild and recreate the containers
#    (stop the running stack first, then use start-all.sh / start-qh.sh)
```

## Renewal

The certbot package installs a systemd timer that runs `certbot renew` twice a
day and renews when about 30 days are left. Let's Encrypt no longer sends
expiry emails, so use an external monitor if you want a warning.

```bash
systemctl list-timers | grep certbot     # the timer is active
sudo certbot renew --dry-run             # renewal works (does not run the hook)
for p in 443 8080 8081 8099; do echo -n "$p: "; echo | openssl s_client -connect qhellou.com:$p \
  -servername qhellou.com 2>/dev/null | openssl x509 -noout -issuer -enddate | tr '\n' ' '; echo; done
```

To add a domain, run step 2 again with the full `-d` list plus the new name.
Every name must resolve to this server, or the whole request fails.
