"""Content-Security-Policy and Permissions-Policy for the video chat pages.

Templates hold no inline scripts or styles (docs/videochat.md), so the policy
allows code and styles from this server only. Next to it: the LiveKit server
and the collider (websockets), Google Analytics, the Raleway web font, and
WebAssembly for background blur (MediaPipe).

Settings (qhv2/settings.py): CSP_REPORT_ONLY sends the policy as
Content-Security-Policy-Report-Only (violations are logged in the browser
console, nothing is blocked); CSP_EXTRA_CONNECT_SRC adds origins that
scripts may connect to.
"""
from urllib.parse import urlsplit

from django.conf import settings

from qhv2 import recaptcha
from qhv2.csp_report import REPORT_PATH

# Where browsers send violation reports (csp_report.py), for report-to.
REPORTING_ENDPOINTS = 'csp="%s"' % REPORT_PATH

# Paths with Django's own pages (admin, the REST framework's browsable API),
# which use inline scripts: they keep the browser defaults.
EXEMPT_PREFIXES = ('/admin/', '/api/')

GOOGLE_ANALYTICS = (
    'https://www.googletagmanager.com',
    'https://*.google-analytics.com',
    'https://*.analytics.google.com',
)

# Features pages and frames may use. Camera, microphone and screen sharing
# only on this site; nothing else asks for location, payments or devices.
PERMISSIONS_POLICY = ', '.join((
    'camera=(self)',
    'microphone=(self)',
    'display-capture=(self)',
    'speaker-selection=(self)',
    'fullscreen=(self)',
    'picture-in-picture=(self)',
    'autoplay=(self)',
    'geolocation=()',
    'payment=()',
    'usb=()',
    'serial=()',
))


def _websocket_origins(url):
    """wss:// and https:// origins of a server URL (LiveKit, collider):
    the SDKs open the websocket and also make HTTP requests to it."""
    if not url:
        return ()
    parts = urlsplit(url if '://' in url else 'wss://' + url)
    if not parts.hostname:
        return ()
    host = parts.netloc.rsplit('@', 1)[-1]
    secure = parts.scheme in ('wss', 'https')
    return (
        ('wss://' if secure else 'ws://') + host,
        ('https://' if secure else 'http://') + host,
    )


def build_policy():
    connect = ["'self'"]
    connect += _websocket_origins(getattr(settings, 'LIVEKIT_URL', ''))
    for url in getattr(settings, 'CSP_COLLIDER_URLS', ()):
        connect += _websocket_origins(url)
    connect += GOOGLE_ANALYTICS
    connect += getattr(settings, 'CSP_EXTRA_CONNECT_SRC', ())
    google = recaptcha.enabled()
    if google:
        connect += recaptcha.CSP_CONNECT_SRC
    directives = {
        'default-src': ["'self'"],
        # wasm-unsafe-eval: compiling WebAssembly (background blur); it does
        # not allow eval() of JavaScript.
        'script-src': ["'self'", "'wasm-unsafe-eval'", 'https://www.googletagmanager.com',
                       *(recaptcha.CSP_SCRIPT_SRC if google else ())],
        'style-src': ["'self'"],
        'font-src': ["'self'", 'https://fonts.gstatic.com'],
        # data: icons in the stylesheets, blob: pictures and files in the chat.
        'img-src': ["'self'", 'data:', 'blob:', *GOOGLE_ANALYTICS],
        'media-src': ["'self'", 'data:', 'blob:'],
        'connect-src': list(dict.fromkeys(connect)),
        'worker-src': ["'self'", 'blob:'],
        'manifest-src': ["'self'"],
        'frame-src': list(recaptcha.CSP_FRAME_SRC) if google else ["'none'"],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': ["'self'"],
        'report-uri': [REPORT_PATH],
        'report-to': ['csp'],
        'frame-ancestors': ["'self'"],
    }
    return '; '.join(f'{name} {" ".join(values)}' for name, values in directives.items())


class SecurityHeadersMiddleware:
    """Adds the policies to HTML pages (static files and JSON need none)."""

    def __init__(self, get_response):
        self.get_response = get_response
        self.policy = build_policy()
        self.header = ('Content-Security-Policy-Report-Only'
                       if getattr(settings, 'CSP_REPORT_ONLY', False)
                       else 'Content-Security-Policy')

    def __call__(self, request):
        response = self.get_response(request)
        if request.path.startswith(EXEMPT_PREFIXES):
            return response
        if not response.get('Content-Type', '').startswith('text/html'):
            return response
        response.setdefault(self.header, self.policy)
        response.setdefault('Reporting-Endpoints', REPORTING_ENDPOINTS)
        response.setdefault('Permissions-Policy', PERMISSIONS_POLICY)
        return response
