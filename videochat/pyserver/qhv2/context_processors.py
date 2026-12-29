from django.conf import settings
from django.templatetags.static import static


def version(request):
    """The release (settings.QH_VERSION) for the page footers."""
    return {'qh_version': settings.QH_VERSION}


def site_url(request=None):
    """The site's public address (settings.SITE_URL), without a trailing slash."""
    if settings.SITE_URL:
        return settings.SITE_URL
    return request.build_absolute_uri('/').rstrip('/') if request is not None else ''


def seo(request):
    """Canonical address of the page (no query string) and the share image."""
    site = site_url(request)
    return {
        'site_url': site,
        'canonical_url': site + request.path,
        'og_image': site + static('images/og-image.png'),
    }
