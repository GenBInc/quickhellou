"""Host controls for SFU rooms: lock the room, let people in, remove them.

The first browser to join a room becomes its host: /join hands it a secret
(kept in the browser's localStorage) and the host's later joins send it back
in the X-QH-Host header. Redis keeps, per room (all with the room's TTL):

    host:<room>     sha256 of the host secret
    lock:<room>     the room is locked: new people knock
    knocks:<room>   hash knock id -> {"name", "ip", "since", "state"}
    ips:<room>      hash client id (LiveKit identity) -> hash of its address
    banned:<room>   set of address hashes the host removed: they knock

While the room is locked (or for an address the host removed), /join
answers KNOCK with a knock id instead of a LiveKit token. The browser polls
/knock/<room>/<id>; when the host admits it, it joins again with the id in
X-QH-Admit and gets its token then. /join stays the only way to a token.

The host's browser polls /host/<room> (state, lock, unlock, admit, deny,
remove). Removing a participant goes through LiveKit's server API
(livekit.remove_participant) and blocks their address from coming back
without knocking.
"""
import hashlib
import json
import logging
import secrets
import time

import redis

from django.conf import settings
from django.http import HttpResponse, JsonResponse
from django.utils.decorators import method_decorator
from django.views import View
from django.views.decorators.csrf import csrf_exempt

from . import livekit
from .security import client_ip, is_rate_limited

HOST_HEADER = 'HTTP_X_QH_HOST'
ADMIT_HEADER = 'HTTP_X_QH_ADMIT'
# A knock nobody answers is dropped; the waiting browser polls every few
# seconds, which keeps it alive.
KNOCK_TTL_SECONDS = 60
MAX_KNOCKS = 20
KNOCK_RATE_LIMIT = 10  # knocks per minute and address
STATE_POLL_SECONDS = 3


def _redis():
  # Looked up on each call: tests swap main.redis_client for a fake.
  from .main import redis_client
  return redis_client


def _room_key(request, room_id):
  from .main import get_redis_key_for_room
  return get_redis_key_for_room(request.META.get('HTTP_HOST', ''), room_id)


def _ttl():
  from .main import ROOM_TTL_SECONDS
  return ROOM_TTL_SECONDS


def _hash(value):
  return hashlib.sha256(value.encode('utf-8')).hexdigest()


def _address(request):
  # Hashed with the secret key: Redis never holds the plain address.
  return _hash(settings.SECRET_KEY + '|' + client_ip(request))


def _text(value):
  return value.decode('utf-8') if isinstance(value, bytes) else value


def is_host(request, room_id):
  secret = request.META.get(HOST_HEADER, '')
  if not secret:
    return False
  stored = _redis().get('host:' + _room_key(request, room_id))
  return stored is not None and secrets.compare_digest(_text(stored), _hash(secret))


def claim_host(request, room_id):
  """For /join: (is_host, new_secret). The secret is new only for the
  browser that just became the room's host."""
  key = 'host:' + _room_key(request, room_id)
  if is_host(request, room_id):
    _redis().expire(key, _ttl())
    return True, ''
  secret = secrets.token_urlsafe(24)
  if _redis().set(key, _hash(secret), nx=True, ex=_ttl()):
    return True, secret
  return False, ''


def must_knock(request, room_id):
  room = _room_key(request, room_id)
  r = _redis()
  return bool(r.exists('lock:' + room)) or bool(r.sismember('banned:' + room, _address(request)))


def admitted(request, room_id):
  """True once for a knock the host admitted (X-QH-Admit), from the same
  address; the knock is used up."""
  knock_id = request.META.get(ADMIT_HEADER, '')
  if not knock_id:
    return False
  key = 'knocks:' + _room_key(request, room_id)
  knock = _load_knock(key, knock_id)
  if not knock or knock.get('state') != 'admitted' or knock.get('ip') != _address(request):
    return False
  return bool(_redis().hdel(key, knock_id))


def add_knock(request, room_id, name):
  """Puts a knock in the room's queue: its id, or '' when refused."""
  if is_rate_limited(_redis(), 'knock', client_ip(request), KNOCK_RATE_LIMIT, 60):
    return ''
  key = 'knocks:' + _room_key(request, room_id)
  _drop_stale_knocks(key)
  if _redis().hlen(key) >= MAX_KNOCKS:
    return ''
  knock_id = secrets.token_urlsafe(12)
  _save_knock(key, knock_id, {'name': name or 'Someone', 'ip': _address(request),
                              'since': time.time(), 'seen': time.time(), 'state': 'waiting'})
  return knock_id


def remember_participant(request, room_id, client_id):
  key = 'ips:' + _room_key(request, room_id)
  r = _redis()
  r.hset(key, client_id, _address(request))
  r.expire(key, _ttl())


def _load_knock(key, knock_id):
  raw = _redis().hget(key, knock_id)
  if raw is None:
    return None
  try:
    return json.loads(raw)
  except ValueError:
    return None


def _save_knock(key, knock_id, knock):
  r = _redis()
  r.hset(key, knock_id, json.dumps(knock))
  r.expire(key, _ttl())


def _drop_stale_knocks(key):
  now = time.time()
  r = _redis()
  for knock_id, raw in r.hgetall(key).items():
    try:
      knock = json.loads(raw)
    except ValueError:
      knock = {}
    if now - knock.get('seen', 0) > KNOCK_TTL_SECONDS:
      r.hdel(key, knock_id)


def _waiting_knocks(key):
  _drop_stale_knocks(key)
  now = time.time()
  knocks = []
  for knock_id, raw in _redis().hgetall(key).items():
    knock = json.loads(raw)
    if knock.get('state') == 'waiting':
      knocks.append({'id': _text(knock_id), 'name': knock.get('name', ''),
                     'waiting': int(now - knock.get('since', now))})
  return sorted(knocks, key=lambda k: -k['waiting'])


@method_decorator(csrf_exempt, name='dispatch')
class KnockPage(View):
  """The knocking browser asks whether it may come in (and stays queued)."""

  def post(self, request, room_id, knock_id):
    key = 'knocks:' + _room_key(request, room_id)
    knock = _load_knock(key, knock_id)
    if not knock or knock.get('ip') != _address(request):
      return JsonResponse({'state': 'gone'})
    if request.POST.get('cancel') == '1':
      _redis().hdel(key, knock_id)
      return JsonResponse({'state': 'gone'})
    knock['seen'] = time.time()
    _save_knock(key, knock_id, knock)
    if knock['state'] == 'denied':
      _redis().hdel(key, knock_id)
    return JsonResponse({'state': knock['state'], 'poll_seconds': STATE_POLL_SECONDS})

  def get(self, request, *args, **kwargs):
    return HttpResponse('GET is not allowed.', status=405)


@method_decorator(csrf_exempt, name='dispatch')
class HostPage(View):
  """The host's controls. Every action answers with the room's state."""

  def post(self, request, room_id):
    if not livekit.is_enabled() or not is_host(request, room_id):
      return JsonResponse({'error': 'not the host'}, status=403)
    room = _room_key(request, room_id)
    r = _redis()
    action = request.POST.get('action', 'state')
    error = ''
    try:
      if action == 'lock':
        r.set('lock:' + room, '1', ex=_ttl())
      elif action == 'unlock':
        r.delete('lock:' + room)
      elif action in ('admit', 'deny'):
        key = 'knocks:' + room
        knock_id = request.POST.get('knock', '')
        knock = _load_knock(key, knock_id)
        if knock and knock.get('state') == 'waiting':
          knock['state'] = 'admitted' if action == 'admit' else 'denied'
          _save_knock(key, knock_id, knock)
          if action == 'admit':
            # Let them back in if the host had removed them before.
            r.srem('banned:' + room, knock['ip'])
      elif action == 'remove':
        identity = request.POST.get('identity', '')[:64]
        address = r.hget('ips:' + room, identity) if identity else None
        if address is not None:
          r.sadd('banned:' + room, _text(address))
          r.expire('banned:' + room, _ttl())
        if not identity or not livekit.remove_participant(room_id, identity):
          error = 'remove failed'
      elif action != 'state':
        return JsonResponse({'error': 'unknown action'}, status=400)
    except redis.RedisError as reason:
      logging.warning('Host action %s in a room failed: %s', action, reason)
      return JsonResponse({'error': 'unavailable'}, status=503)
    return JsonResponse({
      'locked': bool(r.exists('lock:' + room)),
      'knocks': _waiting_knocks('knocks:' + room),
      'poll_seconds': STATE_POLL_SECONDS,
      'error': error,
    })

  def get(self, request, *args, **kwargs):
    return HttpResponse('GET is not allowed.', status=405)
