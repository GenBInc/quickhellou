"""The language switcher (templates/language_form.html, docs/i18n.md)."""
from django.conf import settings
from django.views.decorators.http import require_POST
from django.views.i18n import set_language as django_set_language


@require_POST
def set_language(request):
    """Django's set_language (the django_language cookie, a safe redirect to
    |next|); a signed-in operator also keeps the choice in their profile, so
    the console and their emails follow it on every device."""
    response = django_set_language(request)
    language = request.POST.get('language')
    user = getattr(request, 'user', None)
    if (language in dict(settings.LANGUAGES) and user is not None and user.is_authenticated
            and hasattr(user, 'profile')):
        user.profile.language = language
        user.profile.save(update_fields=['language'])
    return response
