"""Abuse protection helpers for public videochat endpoints."""
import hashlib
import hmac
import html
import ipaddress
import os
import logging
import re
from html.parser import HTMLParser
from urllib.parse import urlsplit


# ---------------------------------------------------------------------------
# Rate limiting (fixed window counters in Redis, shared by all gunicorn workers)
# ---------------------------------------------------------------------------

def is_rate_limited(redis_client, scope, identity, limit, window_seconds):
  """Count one hit for (scope, identity); return True when the limit is exceeded.

  Fails open (returns False) if Redis is unavailable, so a Redis outage does
  not take the endpoint down with it.
  """
  key = 'rl:%s:%s' % (scope, identity)
  try:
    count = redis_client.incr(key)
    if count == 1:
      redis_client.expire(key, window_seconds)
    return count > limit
  except Exception as e:  # defensive: never fail the request because of the limiter
    logging.error('Rate limiter unavailable (%s); allowing request.' % e)
    return False


# ---------------------------------------------------------------------------
# Client IP behind the Apache reverse proxy
# ---------------------------------------------------------------------------
# Apache proxies to the app container, so REMOTE_ADDR is the proxy (seen from
# the container as the Docker network gateway) and the visitor's address is
# the last hop Apache appended to X-Forwarded-For. That header is trusted only
# when the connection itself comes from one of these networks; a visitor
# connecting from the internet can't spoof it. Override with a comma
# separated TRUSTED_PROXY_NETWORKS.

_DEFAULT_TRUSTED_PROXY_NETWORKS = (
  '127.0.0.0/8,::1/128,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,'
  # Docker networks of videochat and console (see the docker-compose files)
  '192.170.0.0/24,192.180.0.0/24'
)
TRUSTED_PROXY_NETWORKS = [
  ipaddress.ip_network(n.strip(), strict=False)
  for n in os.environ.get('TRUSTED_PROXY_NETWORKS', _DEFAULT_TRUSTED_PROXY_NETWORKS).split(',')
  if n.strip()
]


def _is_trusted_proxy(address):
  try:
    ip = ipaddress.ip_address(address)
  except ValueError:
    return False
  return any(ip in network for network in TRUSTED_PROXY_NETWORKS)


def client_ip(request):
  """The visitor's IP address, also when the request came through Apache."""
  remote_addr = request.META.get('REMOTE_ADDR', '') or 'unknown'
  if not _is_trusted_proxy(remote_addr):
    return remote_addr
  hops = [h.strip() for h in request.META.get('HTTP_X_FORWARDED_FOR', '').split(',') if h.strip()]
  # Walk from the right: the first hop that isn't one of our proxies is the
  # visitor. Anything further left was sent by the visitor and can be forged.
  for hop in reversed(hops):
    try:
      ipaddress.ip_address(hop)
    except ValueError:
      break
    if not _is_trusted_proxy(hop):
      return hop
  return remote_addr


# ---------------------------------------------------------------------------
# Invitation message sanitizing
# ---------------------------------------------------------------------------

ALLOWED_TAGS = {'a', 'b', 'strong', 'i', 'em', 'u', 'br', 'p', 'div', 'span'}
VOID_TAGS = {'br'}
DROP_CONTENT_TAGS = {'script', 'style', 'iframe', 'object', 'embed', 'template', 'svg', 'math', 'head', 'title'}


def _netloc_allowed(netloc, allowed_hosts):
  netloc = netloc.lower()
  host_only = netloc.split(':')[0]
  for allowed in allowed_hosts:
    allowed = allowed.lower()
    if netloc == allowed or host_only == allowed.split(':')[0]:
      return True
  return False


def safe_room_href(href, allowed_hosts):
  """Return a normalized https/http URL if href points to our own app, else None.

  Room links are rendered as '<host>/r/<id>' (no scheme), so a missing scheme is accepted.
  """
  if not href:
    return None
  href = href.strip()
  if re.match(r'^[a-zA-Z][a-zA-Z0-9+.-]*:', href) and not re.match(r'^https?://', href, re.I):
    return None  # javascript:, data:, mailto:, ...
  candidate = href
  if href.startswith('//'):
    candidate = 'https:' + href
  elif not re.match(r'^https?://', href, re.I):
    candidate = 'https://' + href
  parts = urlsplit(candidate)
  if not parts.netloc or '@' in parts.netloc:
    return None
  if not _netloc_allowed(parts.netloc, allowed_hosts):
    return None
  return candidate


class _Sanitizer(HTMLParser):
  def __init__(self, allowed_hosts):
    super().__init__(convert_charrefs=True)
    self.allowed_hosts = allowed_hosts
    self.out = []
    self.open_tags = []
    self.drop_depth = 0

  def handle_starttag(self, tag, attrs):
    tag = tag.lower()
    if tag in DROP_CONTENT_TAGS:
      self.drop_depth += 1
      return
    if self.drop_depth or tag not in ALLOWED_TAGS:
      return
    if tag in VOID_TAGS:
      self.out.append('<%s>' % tag)
      return
    if tag == 'a':
      href = safe_room_href(dict(attrs).get('href'), self.allowed_hosts)
      if href is None:
        self.open_tags.append(None)  # keep text, drop the link
        return
      self.out.append('<a href="%s">' % html.escape(href, quote=True))
    else:
      self.out.append('<%s>' % tag)
    self.open_tags.append(tag)

  def handle_startendtag(self, tag, attrs):
    if tag.lower() in VOID_TAGS and not self.drop_depth:
      self.out.append('<%s>' % tag.lower())

  def handle_endtag(self, tag):
    tag = tag.lower()
    if tag in DROP_CONTENT_TAGS:
      self.drop_depth = max(0, self.drop_depth - 1)
      return
    if self.drop_depth or tag not in ALLOWED_TAGS or tag in VOID_TAGS:
      return
    # close the most recent matching open tag
    for i in range(len(self.open_tags) - 1, -1, -1):
      if self.open_tags[i] == tag or (tag == 'a' and self.open_tags[i] is None):
        closed = self.open_tags.pop(i)
        if closed is not None:
          self.out.append('</%s>' % closed)
        return

  def handle_data(self, data):
    if not self.drop_depth:
      self.out.append(html.escape(data, quote=False))

  def result(self):
    for tag in reversed(self.open_tags):
      if tag is not None:
        self.out.append('</%s>' % tag)
    return ''.join(self.out).strip()


def sanitize_message(message, allowed_hosts):
  """Sanitize a user supplied invitation message to safe HTML.

  - Plain text (scheduler textarea) is escaped and newlines become <br>.
  - HTML (contenteditable invitation box) is reduced to a small tag allowlist;
    links are kept only when they point to our own app (anti-phishing).
  """
  message = (message or '').strip()
  if not re.search(r'</?[a-zA-Z][^>]*>', message):
    return html.escape(message, quote=False).replace('\r\n', '\n').replace('\n', '<br>')
  parser = _Sanitizer(allowed_hosts)
  parser.feed(message)
  parser.close()
  return parser.result()


def clean_header(value, max_len):
  """Single-line header value (prevents header injection), truncated."""
  return re.sub(r'[\r\n]+', ' ', value or '').strip()[:max_len]


# ---------------------------------------------------------------------------
# Client tokens
# ---------------------------------------------------------------------------
# Every participant of a room learns the client ids of the others, so a client
# id alone can't prove who is calling /leave, /message or /consume. /join
# hands each client a token, an HMAC of its room and client id, that only the
# server and the collider can compute. Browsers send it as the "ct" query
# parameter: navigator.sendBeacon, used when the page closes, can't set
# headers.
#
# COLLIDER_SECRET is shared with the collider, which then checks the same
# tokens on its own endpoints. Without it the collider checks nothing and the
# tokens are keyed with a value derived from SECRET_KEY.

CLIENT_TOKEN_PARAM = 'ct'


def _token_key():
  from django.conf import settings
  secret = os.environ.get('COLLIDER_SECRET')
  if secret:
    return secret.encode()
  return hashlib.sha256(('collider-token:' + settings.SECRET_KEY).encode()).digest()


def _sign(data):
  return hmac.new(_token_key(), data.encode(), hashlib.sha256).hexdigest()[:32]


def client_token(room_id, client_id):
  """Token proving that the caller is |client_id| of |room_id|."""
  return _sign('client:%s/%s' % (room_id, client_id))


def session_update_token(room_id):
  """Token for the server's session-update calls to the collider."""
  return _sign('session-update:%s' % room_id)


def has_client_token(request, room_id, client_id):
  token = request.GET.get(CLIENT_TOKEN_PARAM, '')
  return hmac.compare_digest(token.encode(), client_token(room_id, client_id).encode())
