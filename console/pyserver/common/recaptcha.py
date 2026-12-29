"""reCAPTCHA v3 on the public forms (docs/recaptcha.md).

The browser asks Google for a token when a protected form is sent
(js/com/quickhellou/base/Recaptcha.js) and sends it as `recaptcha_token`;
verify() checks it with Google: a success, the expected action and a score
of at least RECAPTCHA_MIN_SCORE (0 = bot, 1 = human).

Off when RECAPTCHA_SITE_KEY or RECAPTCHA_SECRET_KEY is unset (development,
tests). When Google can't be reached the form goes through and the event is
logged: an outage there must not lock people out here.

A browser that gets no token sends `error:<reason>` in its place, for the log.
"""
import json
import logging
import re
import urllib.error
import urllib.parse
import urllib.request

from django.conf import settings

logger = logging.getLogger(__name__)

VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify'
TOKEN_FIELD = 'recaptcha_token'
ERROR_PREFIX = 'error:'
TIMEOUT_SECONDS = 4

# Content-Security-Policy additions while it is on (security_headers.py).
CSP_SCRIPT_SRC = ('https://www.google.com/recaptcha/', 'https://www.gstatic.com/recaptcha/')
CSP_FRAME_SRC = ('https://www.google.com/recaptcha/', 'https://recaptcha.google.com/recaptcha/')
CSP_CONNECT_SRC = ('https://www.google.com/recaptcha/',)


def site_key():
    return getattr(settings, 'RECAPTCHA_SITE_KEY', '') or ''


def enabled():
    return bool(site_key() and getattr(settings, 'RECAPTCHA_SECRET_KEY', ''))


def context(request):
    """Template context: the site key, for <meta name="recaptcha-site-key">."""
    return {'recaptcha_site_key': site_key() if enabled() else ''}


def _browser_reason(token):
    """Why the browser has no token, safe to log (anyone can send anything)."""
    if not token.startswith(ERROR_PREFIX):
        return 'too long' if token else 'nothing sent'
    return re.sub(r'[^\w .,:()/-]', '?', token[len(ERROR_PREFIX):], flags=re.ASCII)[:160]


def verify(request, action, client_ip=None):
    """True if the request's token shows a person sending |action|."""
    if not enabled():
        return True
    token = (request.POST.get(TOKEN_FIELD) or '').strip()
    if not token or len(token) > 4096 or token.startswith(ERROR_PREFIX):
        logger.warning('recaptcha: %s without a token (browser: %s; site key %s)',
                       action, _browser_reason(token), site_key())
        return False
    data = {'secret': settings.RECAPTCHA_SECRET_KEY, 'response': token}
    if client_ip:
        data['remoteip'] = client_ip
    try:
        with urllib.request.urlopen(
                urllib.request.Request(VERIFY_URL, data=urllib.parse.urlencode(data).encode()),
                timeout=TIMEOUT_SECONDS) as response:
            result = json.loads(response.read().decode())
    except (urllib.error.URLError, OSError, ValueError) as error:
        logger.warning('recaptcha: Google not reachable (%s), %s let through', error, action)
        return True
    score = result.get('score')
    ok = (result.get('success') is True and result.get('action') == action
          and isinstance(score, (int, float)) and score >= settings.RECAPTCHA_MIN_SCORE)
    if not ok:
        logger.warning('recaptcha: %s refused (success=%s action=%s score=%s min=%s hostname=%s errors=%s)', action,
                       result.get('success'), result.get('action'), score, settings.RECAPTCHA_MIN_SCORE,
                       result.get('hostname'), result.get('error-codes'))
    else:
        logger.info('recaptcha: %s accepted (score=%s)', action, score)
    return ok
