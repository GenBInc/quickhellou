from django.conf import settings


def version(request):
    """The release (settings.QH_VERSION) for the page footers."""
    return {'qh_version': settings.QH_VERSION}
