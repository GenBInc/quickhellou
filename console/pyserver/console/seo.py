"""robots.txt of the console: only the sign-up and login pages are public
pages; the dashboard, the API and the widget's pages (shown on customers'
sites) stay out of search results."""
from django.http import HttpResponse
from django.views.decorators.cache import cache_control
from django.views.decorators.http import require_GET

# The widget's pages and script are under /dashboard/ too.
DISALLOWED = ('/dashboard/', '/api/', '/admin/', '/jsi18n/', '/csp-report/', '/language/')


@require_GET
@cache_control(max_age=86400, public=True)
def robots_txt(request):
    lines = ['User-agent: *'] + ['Disallow: ' + path for path in DISALLOWED] + ['Allow: /', '']
    return HttpResponse('\n'.join(lines), content_type='text/plain; charset=utf-8')
