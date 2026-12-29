from django.http import HttpRequest
from django.utils import timezone, translation
from django.utils.deprecation import MiddlewareMixin
from django.contrib.auth.models import AnonymousUser
from django.conf import settings

from common.requests import add_to_session, get_from_session


# Widget pages a visitor sees, in the widget's language (Widget.lang).
WIDGET_VIEWS = {
    'widget_embed', 'widget_content', 'widget_schedule', 'widget_calendar_view',
    'edit_widget_contact_form_view', 'add_widget_contact_form_view',
    'widget_active_operator', 'widget_embed_content', 'live_widget_status',
    'live_widget_call', 'live_call_status', 'live_call_cancel',
}
# Pages of one appointment that its visitor opens from an email, in the
# language they booked in (Communication.language).
APPOINTMENT_VIEWS = {'cancel_appointment', 'appointment_message_view', 'send_appointment_message'}


def language_code(value):
    """|value| if it is one of LANGUAGES, else None."""
    codes = {code for code, _name in settings.LANGUAGES}
    return value if value in codes else None


class UserLanguageMiddleware(MiddlewareMixin):
    """The language of a page, after LocaleMiddleware's choice (the
    django_language cookie or the browser's language):

    - widget pages: the widget's language, unless it follows the browser;
    - an appointment's pages for its visitor: the language they booked in;
    - console pages: the operator's own language (Profile.language).
    """

    def process_view(self, request: HttpRequest, callback, callback_args, callback_kwargs):
        language = self.page_language(request, callback_kwargs)
        if language:
            translation.activate(language)
            request.LANGUAGE_CODE = language

    def page_language(self, request, kwargs):
        match = getattr(request, 'resolver_match', None)
        name = match.url_name if match else None
        if name in WIDGET_VIEWS:
            return self.widget_language(kwargs)
        if name in APPOINTMENT_VIEWS:
            from dashboard.models import Communication
            uuid = kwargs.get('appointment_uuid')
            language = Communication.objects.filter(uuid=uuid).values_list('language', flat=True).first() if uuid else None
            return language_code(language)
        user = getattr(request, 'user', None)
        if user is not None and user.is_authenticated:
            profile = getattr(user, 'profile', None) if hasattr(user, 'profile') else None
            return language_code(getattr(profile, 'language', None))
        return None

    def widget_language(self, kwargs):
        from dashboard.models import CommunicationSession, Widget
        widget = None
        if 'widget_id' in kwargs:
            widget = Widget.all_objects.filter(id=kwargs['widget_id']).only('lang').first()
        elif 'widget_uuid' in kwargs:
            widget = Widget.all_objects.filter(uuid=kwargs['widget_uuid']).only('lang').first()
        elif 'call_uuid' in kwargs:
            session = CommunicationSession.objects.filter(uuid=kwargs['call_uuid']).select_related('communication__widget').first()
            widget = session.communication.widget if session and session.communication else None
        return language_code(widget.lang) if widget else None


class TimezoneMiddleware(MiddlewareMixin):
    """Timezone middleware

    Args:
        MiddlewareMixin (MiddlewareMixin): the middleware mixin
    """

    def process_view(self, request: HttpRequest, callback, callback_args, callback_kwargs):
        if hasattr(request, 'user'):
            is_anonymous: bool = isinstance(request.user, AnonymousUser)
            if is_anonymous:
                timezone.deactivate()
            if not is_anonymous:
                if not request.user.is_authenticated:
                    return
                timezone.activate(request.user.tzinfo)

        if not hasattr(request, 'user'):
            timezone.deactivate()
