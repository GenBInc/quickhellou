"""Live video calls from the website widget.

A visitor asks for a call in the widget; operators who are available get it
in the console (incoming call, sound, notification) and one of them accepts.
Both then join the same video chat room in a new tab.

Plain HTTP, polled: the operator's console every few seconds while the
operator is available (which also keeps them online), the widget while a
call rings. Nothing is relayed from browser to browser, so a visitor can
neither pose as an operator nor see other visitors.

    widget (public)                         console (operators)
    GET  live/widget/<uuid>/status          POST live/poll {available}
    POST live/widget/<uuid>/call            POST live/call/<uuid>/accept
    GET  live/call/<uuid>                   POST live/call/<uuid>/decline
    POST live/call/<uuid>/cancel            GET  calls/ (call history)

A call nobody answers (missed, declined by everyone, or given up by the
visitor) is emailed to the operators who take the widget's calls, with the
visitor's contact details, so they can call back.
"""
import hashlib
import logging
import secrets
import threading
from datetime import timedelta, timezone as dt_timezone
from urllib.parse import urlencode

from django.conf import settings
from django.contrib.auth.decorators import login_required
from django.core.cache import cache
from django.db import connection, transaction
from django.http import HttpRequest, HttpResponse, JsonResponse
from django.shortcuts import get_object_or_404, render
from django.utils import timezone, translation
from django.utils.translation import gettext as _, gettext_lazy, ngettext
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_POST
from django_ratelimit.decorators import ratelimit

from accounts.backends import is_console_operator
from accounts.models import Profile, User
from common import recaptcha
from dashboard.forms import WidgetActiveUserForm
from dashboard.ratelimit import client_ip
from dashboard.models import (
    Communication,
    CommunicationSession,
    OperatorPresence,
    Widget,
)

# An available operator counts as online while their console polls; it
# polls every few seconds, so this covers a missed poll or two.
ONLINE_SECONDS = 30
# A call nobody accepts within this time is missed.
RING_SECONDS = 60
# Widgets ask whether anyone is online on every page view: cached briefly.
STATUS_CACHE_SECONDS = 5
# Calls shown on the call history page.
HISTORY_LIMIT = 200

UNANSWERED_STATUSES = (
    CommunicationSession.STATUS_MISSED,
    CommunicationSession.STATUS_REJECTED,
    CommunicationSession.STATUS_CANCELLED,
)

logger = logging.getLogger(__name__)

STATUS_NAMES = {
    CommunicationSession.STATUS_CREATED: 'ringing',
    CommunicationSession.STATUS_ACCEPTED: 'accepted',
    CommunicationSession.STATUS_REJECTED: 'declined',
    CommunicationSession.STATUS_MISSED: 'missed',
    CommunicationSession.STATUS_CANCELLED: 'cancelled',
    CommunicationSession.STATUS_COMPLETED: 'completed',
}


def _live_widget(widget_uuid) -> Widget:
    return get_object_or_404(Widget, uuid=widget_uuid, active=True)


def call_operators(widget: Widget) -> list[User]:
    """Operators who take this widget's calls, online or not: the widget's
    assignees, or every operator of its client board."""
    if widget is None or widget.client_board_id is None:
        return []
    users = User.objects.filter(client_board_id=widget.client_board_id, is_active=True)
    assignees = list(widget.assignees.values_list('id', flat=True))
    if assignees:
        users = users.filter(id__in=assignees)
    return [user for user in users.select_related('profile') if is_console_operator(user)]


def online_operators(widget: Widget) -> list[User]:
    """Operators who take this widget's calls and are online now: the
    widget's assignees, or every operator of its client board."""
    if widget.paused or widget.client_board_id is None:
        return []
    users = User.objects.filter(
        client_board_id=widget.client_board_id,
        presence__available=True,
        presence__last_seen__gte=timezone.now() - timedelta(seconds=ONLINE_SECONDS),
    ).select_related('profile')
    assignees = list(widget.assignees.values_list('id', flat=True))
    if assignees:
        users = users.filter(id__in=assignees)
    return [user for user in users if is_console_operator(user)]


def _first_name(user: User) -> str:
    try:
        return (user.profile.full_name or '').split(' ')[0]
    except Profile.DoesNotExist:
        return ''


def expire_ringing_calls():
    """Ringing calls nobody accepted in time become missed."""
    stale = CommunicationSession.objects.filter(
        type=CommunicationSession.TYPE_VIDEO_CALL,
        status=CommunicationSession.STATUS_CREATED,
        creation_time__lt=timezone.now() - timedelta(seconds=RING_SECONDS),
    )
    for session in stale:
        _finish(session, CommunicationSession.STATUS_MISSED)


def _finish(session: CommunicationSession, status: int):
    """Ends a ringing call with |status|, if it is still ringing."""
    changed = CommunicationSession.objects.filter(
        pk=session.pk, status=CommunicationSession.STATUS_CREATED,
    ).update(status=status, close_time=timezone.now())
    if changed and session.communication_id:
        Communication.objects.filter(pk=session.communication_id).update(
            status=Communication.STATUS_CLOSED)
    if changed and status in UNANSWERED_STATUSES:
        # Only the process whose update changed the row gets here: one email.
        _notify_unanswered(session.pk)
    return changed


def _notify_unanswered(session_pk: int):
    """Emails the unanswered call, off the request (SMTP can be slow), once
    the status change is committed."""
    if not getattr(settings, 'LIVE_CALL_EMAILS_IN_BACKGROUND', True):
        send_unanswered_call_email(session_pk)
        return

    def send():
        try:
            send_unanswered_call_email(session_pk)
        finally:
            connection.close()
    transaction.on_commit(lambda: threading.Thread(target=send, daemon=True).start())


def _unanswered_reason(session: CommunicationSession) -> str:
    if session.status == CommunicationSession.STATUS_REJECTED:
        return _('Everyone online declined it.')
    if session.status == CommunicationSession.STATUS_CANCELLED:
        waited = max(int((session.close_time - session.creation_time).total_seconds()), 1)
        return ngettext('They stopped waiting after %(count)d second.',
                        'They stopped waiting after %(count)d seconds.', waited) % {'count': waited}
    return ngettext('Nobody accepted it within %(count)d second.',
                    'Nobody accepted it within %(count)d seconds.', RING_SECONDS) % {'count': RING_SECONDS}


def _local_time(user: User, when) -> str:
    try:
        return timezone.localtime(when, user.tzinfo).strftime('%Y-%m-%d %H:%M (%Z)')
    except Exception:
        return timezone.localtime(when, dt_timezone.utc).strftime('%Y-%m-%d %H:%M UTC')


def send_unanswered_call_email(session_pk: int) -> int:
    """Tells the widget's operators about a call nobody answered, with the
    visitor's contact details. Returns the number of emails sent."""
    from dashboard.emails import send_email_notification

    session = CommunicationSession.objects.select_related(
        'communication__widget', 'communication__caller__profile').filter(pk=session_pk).first()
    if session is None or session.communication is None:
        return 0
    communication = session.communication
    widget = communication.widget
    contact = _contact(communication.caller)
    sent = 0
    for operator in call_operators(widget):
        if not operator.email or settings.FAKE_EMAIL_DOMAIN in operator.email:
            continue
        language = getattr(getattr(operator, 'profile', None), 'language', '') or settings.LANGUAGE_CODE
        # The texts worked out here are in the operator's language too.
        with translation.override(language):
            params = {
                'name': communication.caller_name or _('A visitor'),
                'contact': contact,
                'contact_is_email': '@' in contact,
                'widget': widget.name if widget else '',
                'site': widget.url if widget else '',
                'when': _local_time(operator, session.creation_time),
                'reason': _unanswered_reason(session),
                'calls_url': '{}/dashboard/calls/'.format(settings.CONSOLE_APP_URL),
                'console_app_url': settings.CONSOLE_APP_URL,
            }
        try:
            sent += send_email_notification(
                lambda name=params['name']: _('QuickHellou - Missed video call from %(name)s') % {'name': name},
                [operator.email], params,
                'dashboard/email/missed-call.txt', 'dashboard/email/missed-call.html',
                language=language)
        except Exception:
            logger.exception('Missed call email to operator %s failed', operator.pk)
    return sent


def _room_url(room: str, name: str) -> str:
    query = '?' + urlencode({'name': name[:40]}) if name else ''
    return '{}/r/{}{}'.format(settings.VIDEOCHAT_APP_URL, room, query)


def _visitor(widget: Widget, name: str, contact: str) -> User:
    """The widget visitor's user record (as the other widget forms keep it)."""
    is_email = '@' in contact
    email = contact.lower() if is_email else '{}@{}'.format(
        hashlib.sha256((contact + secrets.token_hex(8)).encode()).hexdigest()[:32],
        settings.FAKE_EMAIL_DOMAIN)
    user = User.objects.filter(email=email).first()
    if user is not None and is_console_operator(user):
        # Never attach a visitor's call to an operator's account.
        user = None
        email = '{}@{}'.format(secrets.token_hex(16), settings.FAKE_EMAIL_DOMAIN)
    if user is None:
        user = User.objects.create(email=email, client_board=widget.client_board)
    profile, _ = Profile.objects.get_or_create(user=user)
    profile.full_name = name
    if not is_email:
        profile.phone = contact
    profile.save()
    return user


# Widget (public) ----------------------------------------------------------

@require_GET
def widget_status(request: HttpRequest, widget_uuid) -> JsonResponse:
    """Is anyone online to take a call from this widget?"""
    key = 'qh-live-status-{}'.format(widget_uuid)
    data = cache.get(key)
    if data is None:
        operators = online_operators(_live_widget(widget_uuid))
        data = {
            'online': bool(operators),
            'operator': _first_name(operators[0]) if operators else '',
        }
        cache.set(key, data, STATUS_CACHE_SECONDS)
    return JsonResponse(data)


@csrf_exempt
@require_POST
@ratelimit(key='ip', rate='10/h', method='POST', block=True)
def widget_call(request: HttpRequest, widget_uuid) -> JsonResponse:
    """The visitor asks for a call now."""
    widget = _live_widget(widget_uuid)
    form = WidgetActiveUserForm(request.POST)
    if not form.is_valid():
        return JsonResponse({'status': 'invalid', 'errors': form.errors}, status=400)
    if not recaptcha.verify(request, 'live_call', client_ip(request)):
        return JsonResponse({'status': 'robot'}, status=403)
    if not online_operators(widget):
        return JsonResponse({'status': 'offline'}, status=409)
    name = form.cleaned_data['name'].strip()
    contact = form.cleaned_data['email_or_phone'].strip()
    with transaction.atomic():
        visitor = _visitor(widget, name, contact)
        communication = Communication.objects.create(
            client_board=widget.client_board, widget=widget, caller=visitor,
            caller_name=name, datetime=timezone.now(), status=Communication.STATUS_OPEN,
            reminders=False, language=translation.get_language() or '')
        session = CommunicationSession.objects.create(
            communication=communication, type=CommunicationSession.TYPE_VIDEO_CALL,
            status=CommunicationSession.STATUS_CREATED)
    return JsonResponse({'status': 'ringing', 'call': str(session.uuid),
                         'ring_seconds': RING_SECONDS})


def _call(call_uuid) -> CommunicationSession:
    return get_object_or_404(
        CommunicationSession.objects.select_related('communication', 'communication__caller__profile'),
        uuid=call_uuid, type=CommunicationSession.TYPE_VIDEO_CALL)


@require_GET
def call_status(request: HttpRequest, call_uuid) -> JsonResponse:
    """The visitor's call: still ringing, accepted (with the room), or not."""
    expire_ringing_calls()
    session = _call(call_uuid)
    data = {'status': STATUS_NAMES.get(session.status, 'ended')}
    if session.status == CommunicationSession.STATUS_ACCEPTED and session.room:
        data['room_url'] = _room_url(session.room, session.communication.caller_name)
        if session.attendant_id:
            data['operator'] = _first_name(session.attendant)
    return JsonResponse(data)


@csrf_exempt
@require_POST
def call_cancel(request: HttpRequest, call_uuid) -> JsonResponse:
    """The visitor gives up waiting."""
    session = _call(call_uuid)
    _finish(session, CommunicationSession.STATUS_CANCELLED)
    session.refresh_from_db()
    return JsonResponse({'status': STATUS_NAMES.get(session.status, 'ended')})


# Console (operators) ------------------------------------------------------

def _operator_only(view):
    def wrapped(request, *args, **kwargs):
        if not is_console_operator(request.user):
            return JsonResponse({'status': 'forbidden'}, status=403)
        return view(request, *args, **kwargs)
    wrapped.__name__ = view.__name__
    wrapped.__doc__ = view.__doc__
    return login_required(wrapped)


def _takes_calls_of(user: User, widget: Widget) -> bool:
    if widget is None or widget.client_board_id != user.client_board_id:
        return False
    assignees = list(widget.assignees.values_list('id', flat=True))
    return not assignees or user.id in assignees


def _contact(user: User) -> str:
    if user is None:
        return ''
    if user.email and settings.FAKE_EMAIL_DOMAIN not in user.email:
        return user.email
    try:
        return user.profile.phone or ''
    except Profile.DoesNotExist:
        return ''


@require_POST
@_operator_only
def operator_poll(request: HttpRequest) -> JsonResponse:
    """Sets the operator available or away and, when available, returns the
    calls ringing for them. Polled by the console while available."""
    available = request.POST.get('available') == '1'
    OperatorPresence.objects.update_or_create(
        user=request.user,
        defaults={'available': available, 'last_seen': timezone.now()})
    calls = []
    if available:
        expire_ringing_calls()
        ringing = CommunicationSession.objects.filter(
            type=CommunicationSession.TYPE_VIDEO_CALL,
            status=CommunicationSession.STATUS_CREATED,
            communication__client_board_id=request.user.client_board_id,
        ).select_related('communication__widget', 'communication__caller__profile').order_by('creation_time')
        now = timezone.now()
        for session in ringing:
            communication = session.communication
            if not _takes_calls_of(request.user, communication.widget):
                continue
            calls.append({
                'id': str(session.uuid),
                'name': communication.caller_name,
                'contact': _contact(communication.caller),
                'widget': communication.widget.name,
                'site': communication.widget.url,
                'waiting': int((now - session.creation_time).total_seconds()),
            })
    return JsonResponse({'available': available, 'calls': calls,
                         'poll_seconds': 4, 'ring_seconds': RING_SECONDS})


def _operator_call(request: HttpRequest, call_uuid) -> CommunicationSession:
    session = _call(call_uuid)
    widget = session.communication.widget if session.communication else None
    if not _takes_calls_of(request.user, widget):
        raise _NotYours()
    return session


class _NotYours(Exception):
    pass


@require_POST
@_operator_only
def call_accept(request: HttpRequest, call_uuid) -> JsonResponse:
    """Takes the call; the first operator to accept gets it."""
    try:
        session = _operator_call(request, call_uuid)
    except _NotYours:
        return JsonResponse({'status': 'forbidden'}, status=403)
    expire_ringing_calls()
    room = secrets.token_urlsafe(12)
    taken = CommunicationSession.objects.filter(
        pk=session.pk, status=CommunicationSession.STATUS_CREATED,
    ).update(status=CommunicationSession.STATUS_ACCEPTED, attendant=request.user,
             room=room, close_time=timezone.now())
    if not taken:
        session.refresh_from_db()
        return JsonResponse({'status': STATUS_NAMES.get(session.status, 'ended')}, status=409)
    Communication.objects.filter(pk=session.communication_id).update(
        status=Communication.STATUS_CLOSED)
    try:
        name = request.user.profile.full_name or ''
    except Profile.DoesNotExist:
        name = ''
    return JsonResponse({'status': 'accepted', 'room_url': _room_url(room, name)})


@require_POST
@_operator_only
def call_decline(request: HttpRequest, call_uuid) -> JsonResponse:
    """The operator can't take the call. It stays ringing for the other
    online operators; with nobody else, the visitor is told at once."""
    try:
        session = _operator_call(request, call_uuid)
    except _NotYours:
        return JsonResponse({'status': 'forbidden'}, status=403)
    widget = session.communication.widget
    others = [u for u in online_operators(widget) if u.id != request.user.id]
    if not others:
        _finish(session, CommunicationSession.STATUS_REJECTED)
    session.refresh_from_db()
    return JsonResponse({'status': STATUS_NAMES.get(session.status, 'ended')})


# Call history --------------------------------------------------------------

RESULT_LABELS = {
    CommunicationSession.STATUS_CREATED: gettext_lazy('Ringing'),
    CommunicationSession.STATUS_ACCEPTED: gettext_lazy('Answered'),
    CommunicationSession.STATUS_MISSED: gettext_lazy('Missed'),
    CommunicationSession.STATUS_REJECTED: gettext_lazy('Declined'),
    CommunicationSession.STATUS_CANCELLED: gettext_lazy('Gave up'),
    CommunicationSession.STATUS_COMPLETED: gettext_lazy('Answered'),
}


@_operator_only
def calls_view(request: HttpRequest) -> HttpResponse:
    """The live video calls of the operator's widgets, newest first."""
    expire_ringing_calls()
    show = 'unanswered' if request.GET.get('show') == 'unanswered' else 'all'
    sessions = CommunicationSession.objects.filter(
        type=CommunicationSession.TYPE_VIDEO_CALL,
        communication__client_board_id=request.user.client_board_id,
        communication__widget__isnull=False,
    ).select_related('attendant__profile', 'communication__widget',
                     'communication__caller__profile').order_by('-creation_time')
    if show == 'unanswered':
        sessions = sessions.filter(status__in=UNANSWERED_STATUSES)
    week_ago = timezone.now() - timedelta(days=7)
    week = CommunicationSession.objects.filter(
        type=CommunicationSession.TYPE_VIDEO_CALL,
        communication__client_board_id=request.user.client_board_id,
        creation_time__gte=week_ago)
    calls = []
    for session in sessions[:HISTORY_LIMIT * 2]:
        communication = session.communication
        if not _takes_calls_of(request.user, communication.widget):
            continue
        waited = None
        if session.status != CommunicationSession.STATUS_CREATED:
            waited = max(int((session.close_time - session.creation_time).total_seconds()), 0)
        answered_by = ''
        if session.attendant_id:
            try:
                answered_by = session.attendant.profile.full_name or session.attendant.email
            except Profile.DoesNotExist:
                answered_by = session.attendant.email
        calls.append({
            'when': _local_time(request.user, session.creation_time),
            'name': communication.caller_name,
            'contact': _contact(communication.caller),
            'widget': communication.widget.name,
            'result': RESULT_LABELS.get(session.status, ''),
            'unanswered': session.status in UNANSWERED_STATUSES,
            'answered_by': answered_by,
            'waited': waited,
        })
        if len(calls) >= HISTORY_LIMIT:
            break
    return render(request, 'dashboard/calls.html', {
        'user': request.user,
        'calls': calls,
        'show': show,
        'week_total': week.count(),
        'week_answered': week.filter(status__in=(
            CommunicationSession.STATUS_ACCEPTED, CommunicationSession.STATUS_COMPLETED)).count(),
        'week_unanswered': week.filter(status__in=UNANSWERED_STATUSES).count(),
    })
