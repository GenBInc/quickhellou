"""robots.txt and sitemap.xml of the public site (docs/videochat.md).

Rooms (/r/...) are private calls: kept out of search results, also by the
noindex meta tag of the call page (templates/main.html).
"""
from django.http import HttpResponse
from django.views.decorators.cache import cache_control
from django.views.decorators.http import require_GET

from qhv2.context_processors import site_url

# The pages worth finding: the home page and the text pages.
SITEMAP_PATHS = ('/', '/contact', '/problem', '/policy', '/terms-of-use')

DISALLOWED = ('/r/', '/join/', '/scheduler', '/sendinvitation', '/knock/', '/host/',
              '/leave/', '/bye/', '/message/', '/params', '/full', '/widget_test',
              '/csp-report/', '/api/', '/admin/')


@require_GET
@cache_control(max_age=86400, public=True)
def robots_txt(request):
    lines = ['User-agent: *']
    lines += ['Disallow: ' + path for path in DISALLOWED]
    lines += ['Allow: /', '', 'Sitemap: %s/sitemap.xml' % site_url(request), '']
    return HttpResponse('\n'.join(lines), content_type='text/plain; charset=utf-8')


@require_GET
@cache_control(max_age=86400, public=True)
def sitemap_xml(request):
    site = site_url(request)
    urls = ''.join('  <url><loc>%s%s</loc></url>\n' % (site, path) for path in SITEMAP_PATHS)
    body = ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n%s</urlset>\n') % urls
    return HttpResponse(body, content_type='application/xml; charset=utf-8')
