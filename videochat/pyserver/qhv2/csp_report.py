"""Content-Security-Policy violation reports from browsers.

The policy (security_headers.py) asks browsers to report what it blocked
here, in both formats: `report-uri` (a {"csp-report": {...}} object, Firefox
and Safari) and `report-to` with the Reporting API (a list of reports,
Chrome). Each violation is logged once per REPEAT_SECONDS as a warning of
the "csp" logger, so a template or script change that breaks a page shows up
in the logs (./logs.sh errors) instead of only in visitors' browsers.

Anyone can post here: bodies are capped, each address is limited, and only
a few fields are logged, without query strings (they may hold names).
"""
import hashlib
import json
import logging

from django.core.cache import cache
from django.http import HttpResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

logger = logging.getLogger('csp')

REPORT_PATH = '/csp-report/'
MAX_BODY_BYTES = 16 * 1024
MAX_REPORTS_PER_REQUEST = 10
REPEAT_SECONDS = 600
# Reports one address may send per REPEAT_SECONDS; the rest is dropped.
MAX_REPORTS_PER_ADDRESS = 60


def _reports(body):
    data = json.loads(body)
    if isinstance(data, dict) and isinstance(data.get('csp-report'), dict):
        return [data['csp-report']]
    if isinstance(data, list):
        return [item.get('body') for item in data
                if isinstance(item, dict) and item.get('type') == 'csp-violation'
                and isinstance(item.get('body'), dict)]
    raise ValueError('not a CSP report')


def _field(report, *names):
    for name in names:
        value = report.get(name)
        if isinstance(value, str) and value:
            return value
    return ''


def _short_url(value):
    # Keywords ("inline", "eval", "self") stay as they are.
    return value.split('#', 1)[0].split('?', 1)[0][:200]


def _address(request):
    # The visitor's address, also behind Apache.
    from videochat.views.security import client_ip
    return client_ip(request)


@csrf_exempt
@require_POST
def csp_report(request):
    if len(request.body) > MAX_BODY_BYTES:
        return HttpResponse(status=413)
    try:
        reports = _reports(request.body)
    except (ValueError, TypeError, AttributeError):
        return HttpResponse(status=400)
    budget_key = 'csp-budget:' + hashlib.sha256(_address(request).encode()).hexdigest()
    cache.add(budget_key, 0, REPEAT_SECONDS)
    for report in reports[:MAX_REPORTS_PER_REQUEST]:
        try:
            if cache.incr(budget_key) > MAX_REPORTS_PER_ADDRESS:
                break
        except ValueError:
            pass  # the counter expired meanwhile
        directive = _field(report, 'effective-directive', 'effectiveDirective',
                           'violated-directive', 'violatedDirective')[:60]
        blocked = _short_url(_field(report, 'blocked-uri', 'blockedURL'))
        page = _short_url(_field(report, 'document-uri', 'documentURL'))
        source = _short_url(_field(report, 'source-file', 'sourceFile'))
        line = report.get('line-number') or report.get('lineNumber') or ''
        seen_key = 'csp-seen:' + hashlib.sha256('|'.join((directive, blocked, page)).encode()).hexdigest()
        if cache.add(seen_key, 1, REPEAT_SECONDS):
            # %r: the values come from the browser, keep them on one line.
            logger.warning('CSP violation: %r blocked %r on %r (source %r line %s)',
                           directive, blocked, page, source, str(line)[:10])
    return HttpResponse(status=204)
