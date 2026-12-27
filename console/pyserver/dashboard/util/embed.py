"""Which sites may show a widget in an iframe.

The widget's content (/dashboard/widget_content/<id>) runs in an iframe on
the customer's site. The console's other pages must not be framed by other
sites (X_FRAME_OPTIONS = 'SAMEORIGIN', clickjacking), so this one page gets a
Content-Security-Policy frame-ancestors with the widget's own site instead.
"""
import logging
import re
from urllib.parse import urlsplit

from dashboard.models import Widget

logger = logging.getLogger(__name__)

# Dot-separated labels of letters, digits and inner hyphens.
HOST_NAME = re.compile(r'^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$')


def widget_site_host(widget: Widget) -> str:
    """The host name in Widget.url ('https://www.shop.com/x' -> 'shop.com'),
    or '' when there is none."""
    url = (widget.url or '').strip()
    if not url:
        return ''
    try:
        host = urlsplit(url if '//' in url else '//' + url).hostname or ''
    except ValueError:
        return ''
    host = host.rstrip('.').lower()
    if host.startswith('www.'):
        host = host[4:]
    # A host name only: anything else could inject other CSP sources.
    return host if HOST_NAME.match(host) else ''


def widget_frame_ancestors(widget: Widget) -> str:
    """CSP frame-ancestors for the widget: the console itself, the widget's
    site and its subdomains (www, shop, ...), over http and https."""
    host = widget_site_host(widget)
    if not host:
        # No usable site: keep the widget working wherever it was installed.
        logger.warning('widget %s has no usable site (%r): any site may frame it',
                       widget.id, widget.url)
        return '*'
    sources = ["'self'"]
    for scheme in ('https', 'http'):
        sources += [f'{scheme}://{host}', f'{scheme}://*.{host}']
    return ' '.join(sources)
