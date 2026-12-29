"""LiveKit SFU access tokens.

Calls go through the LiveKit server (livekit/livekit.yaml) when
settings.VIDEOCHAT_SFU is on. A browser may join a LiveKit room only with a
token signed here, for one room and one identity, so the /join endpoint (rate
limited, room capacity checked) stays the only way into a call.

The token is a JWT (HS256) in the format LiveKit's server SDKs produce,
https://docs.livekit.io/home/get-started/authentication/ . It is built with
the standard library on purpose: the livekit-api package pulls in protobuf and
aiohttp, which this app does not otherwise need.
"""
import base64
import hashlib
import hmac
import json
import logging
import time
import unicodedata

import requests

from django.conf import settings

# Longest display name shown on a tile; longer ones are cut.
MAX_NAME_LENGTH = 40


def _b64url(data):
  return base64.urlsafe_b64encode(data).rstrip(b'=').decode('ascii')


def clean_name(raw):
  """A display name safe to put in a token: one line, printable, short.

  The browser shows it as text only; this keeps control and formatting
  characters (e.g. right-to-left overrides) and huge names out of the call.
  """
  if not raw:
    return ''
  kept = []
  for char in str(raw):
    category = unicodedata.category(char)
    if category.startswith('Z') or char.isspace():
      kept.append(' ')
    elif not category.startswith('C'):
      kept.append(char)
  return ' '.join(''.join(kept).split())[:MAX_NAME_LENGTH].strip()


def is_enabled():
  """True when calls use the SFU and its keys are configured."""
  return bool(settings.VIDEOCHAT_SFU and settings.LIVEKIT_API_KEY
              and settings.LIVEKIT_API_SECRET and settings.LIVEKIT_URL)


def _sign(claims):
  header = {'alg': 'HS256', 'typ': 'JWT'}
  signing_input = '%s.%s' % (
    _b64url(json.dumps(header, separators=(',', ':')).encode('utf-8')),
    _b64url(json.dumps(claims, separators=(',', ':')).encode('utf-8')))
  signature = hmac.new(settings.LIVEKIT_API_SECRET.encode('utf-8'),
                       signing_input.encode('ascii'), hashlib.sha256).digest()
  return '%s.%s' % (signing_input, _b64url(signature))


def admin_token(room_id, ttl_seconds=60, now=None):
  """Short-lived token for LiveKit's server API, for one room only."""
  issued = int(now if now is not None else time.time())
  return _sign({
    'iss': settings.LIVEKIT_API_KEY,
    'sub': 'quickhellou-server',
    'nbf': issued,
    'exp': issued + ttl_seconds,
    'video': {'room': room_id, 'roomAdmin': True},
  })


def remove_participant(room_id, identity):
  """Disconnects `identity` from the room (its browser shows why). True when
  LiveKit did it or the participant had already left."""
  url = settings.LIVEKIT_API_URL.rstrip('/') + '/twirp/livekit.RoomService/RemoveParticipant'
  try:
    response = requests.post(
      url, json={'room': room_id, 'identity': identity}, timeout=5,
      headers={'Authorization': 'Bearer ' + admin_token(room_id)})
  except requests.RequestException as reason:
    logging.warning('LiveKit RemoveParticipant failed: %s', reason)
    return False
  if response.status_code == 404:
    return True  # not (or no longer) in the room
  if response.status_code != 200:
    logging.warning('LiveKit RemoveParticipant answered %s: %s',
                    response.status_code, response.text[:200])
    return False
  return True


def access_token(room_id, identity, name=None, ttl_seconds=None, now=None):
  """Token that lets `identity` join, publish to and subscribe in `room_id`.

  The ttl only limits when the browser may first connect: LiveKit refreshes
  the token of a connected participant itself, so reconnects keep working.
  """
  if not room_id or not identity:
    raise ValueError('room_id and identity are required')
  issued = int(now if now is not None else time.time())
  ttl = int(ttl_seconds if ttl_seconds is not None else settings.LIVEKIT_TOKEN_TTL)
  claims = {
    'iss': settings.LIVEKIT_API_KEY,
    'sub': identity,
    'nbf': issued,
    'exp': issued + ttl,
    'video': {
      'roomJoin': True,
      'room': room_id,
      'canPublish': True,
      'canSubscribe': True,
      'canPublishData': True,
      # Lets the participant change its display name during the call.
      'canUpdateOwnMetadata': True,
    },
  }
  if name:
    claims['name'] = name
  return _sign(claims)


def room_parameters(room_id, client_id, name=None):
  """Parameters the client needs to join the call through the SFU.

  `name` is the display name the browser asked for (cleaned here); others
  see it on the participant's tile. Empty when the SFU is off, so the client
  keeps the mesh (collider) path.
  """
  if not is_enabled() or not room_id or not client_id:
    return {}
  return {
    'livekit_url': settings.LIVEKIT_URL,
    'livekit_token': access_token(room_id, client_id, clean_name(name)),
  }
