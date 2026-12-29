"""Content-Security-Policy and Permissions-Policy for the console's pages.

Templates hold no inline scripts (docs/console.md), so the policy allows
code from this server only. Styles also allow inline `style="..."`: widget
templates set the customer's colours that way. Fonts (Raleway) are served
from here too.

The widget page (/dashboard/widget_content/<id>) runs inside the customer's
site: its view sets `response.csp_frame_ancestors` to that site
(dashboard/util/embed.py), which replaces frame-ancestors 'self' here.

Settings (console/settings.py): CSP_REPORT_ONLY sends the policy as
Content-Security-Policy-Report-Only (violations are logged in the browser
console, nothing is blocked).
"""
from urllib.parse import urlsplit

from django.conf import settings

from common import recaptcha
from console.csp_report import REPORT_PATH

# Where browsers send violation reports (csp_report.py), for report-to.
REPORTING_ENDPOINTS = 'csp="%s"' % REPORT_PATH

# Django's admin uses inline scripts: it keeps the browser defaults.
EXEMPT_PREFIXES = ('/admin/',)

# The console needs no camera or microphone: calls open the video chat in a
# new tab. Nothing asks for location, payments or devices.
PERMISSIONS_POLICY = ', '.join((
    'camera=()',
    'microphone=()',
    'display-capture=()',
    'geolocation=()',
    'payment=()',
    'usb=()',
    'serial=()',
    'fullscreen=(self)',
))


def _origin(url):
    parts = urlsplit(url or '')
    if parts.scheme in ('http', 'https') and parts.hostname:
        return f'{parts.scheme}://{parts.netloc.rsplit("@", 1)[-1]}'
    return None


def build_directives():
    form_action = ["'self'"]
    # Some forms redirect to the video chat after posting; browsers check
    # form-action on that redirect too.
    videochat = _origin(getattr(settings, 'VIDEOCHAT_APP_URL', ''))
    if videochat:
        form_action.append(videochat)
    google = recaptcha.enabled()
    return {
        'default-src': ["'self'"],
        'script-src': ["'self'", *(recaptcha.CSP_SCRIPT_SRC if google else ())],
        'style-src': ["'self'", "'unsafe-inline'"],
        'font-src': ["'self'"],
        # data: icons in the stylesheets and the colour picker, blob: picked files.
        'img-src': ["'self'", 'data:', 'blob:'],
        'connect-src': ["'self'", *(recaptcha.CSP_CONNECT_SRC if google else ())],
        'frame-src': ["'self'", *(recaptcha.CSP_FRAME_SRC if google else ())],
        'worker-src': ["'self'"],
        'manifest-src': ["'self'"],
        'object-src': ["'none'"],
        'base-uri': ["'self'"],
        'form-action': form_action,
        'report-uri': [REPORT_PATH],
        'report-to': ['csp'],
        # Keep last: the widget's framing rule replaces it.
        'frame-ancestors': ["'self'"],
    }


def policy_text(directives):
    return '; '.join(f'{name} {" ".join(values)}' for name, values in directives.items())


class SecurityHeadersMiddleware:
    """Adds the policies to HTML pages (static files and JSON need none)."""

    def __init__(self, get_response):
        self.get_response = get_response
        self.directives = build_directives()
        self.policy = policy_text(self.directives)
        self.header = ('Content-Security-Policy-Report-Only'
                       if getattr(settings, 'CSP_REPORT_ONLY', False)
                       else 'Content-Security-Policy')

    def __call__(self, request):
        response = self.get_response(request)
        if request.path.startswith(EXEMPT_PREFIXES):
            return response
        if not response.get('Content-Type', '').startswith('text/html'):
            return response
        policy = self.policy
        ancestors = getattr(response, 'csp_frame_ancestors', None)
        if ancestors:
            policy = policy_text({**self.directives, 'frame-ancestors': ancestors.split()})
            # frame-ancestors is ignored in a report-only policy: send it
            # enforced on its own, so the widget never loses its framing rule.
            if self.header != 'Content-Security-Policy':
                response.setdefault('Content-Security-Policy', 'frame-ancestors ' + ancestors)
        response.setdefault(self.header, policy)
        response.setdefault('Reporting-Endpoints', REPORTING_ENDPOINTS)
        response.setdefault('Permissions-Policy', PERMISSIONS_POLICY)
        return response
