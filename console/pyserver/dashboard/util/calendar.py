"""Calendar invites for appointments: an .ics file and "Add to Google /
Outlook" links, in the accept email, the reminders and at a public link
(/dashboard/appointment/calendar/<uuid>.ics, unguessable like the other
appointment links)."""
from datetime import datetime, timedelta, timezone as dt_timezone
from urllib.parse import urlencode

from django.conf import settings
from django.utils.translation import gettext as _

from dashboard.models import Communication

DEFAULT_MINUTES = 30


def title() -> str:
    """The event title, in the active language (the recipient's)."""
    return _('Video call (Quick Hellou)')


def duration(appointment: Communication) -> timedelta:
    """The slot length of the operator who set up the widget (30 minutes
    unless set otherwise)."""
    minutes = DEFAULT_MINUTES
    try:
        minutes = int(appointment.widget.last_editor.time_interval)
    except (AttributeError, TypeError, ValueError):
        pass
    return timedelta(minutes=minutes if 5 <= minutes <= 480 else DEFAULT_MINUTES)


def _span(appointment: Communication):
    start = appointment.datetime.astimezone(dt_timezone.utc)
    return start, start + duration(appointment)


def _details(appointment: Communication) -> str:
    return _('Join the video call: %(link)s') % {'link': appointment.link_url}


def ics_url(appointment: Communication) -> str:
    return '{}/dashboard/appointment/calendar/{}.ics'.format(
        settings.CONSOLE_APP_URL, appointment.uuid)


def google_calendar_url(appointment: Communication) -> str:
    start, end = _span(appointment)
    fmt = '%Y%m%dT%H%M%SZ'
    return 'https://calendar.google.com/calendar/render?' + urlencode({
        'action': 'TEMPLATE',
        'text': title(),
        'dates': '{}/{}'.format(start.strftime(fmt), end.strftime(fmt)),
        'details': _details(appointment),
        'location': appointment.link_url,
    })


def outlook_calendar_url(appointment: Communication) -> str:
    start, end = _span(appointment)
    fmt = '%Y-%m-%dT%H:%M:%SZ'
    return 'https://outlook.live.com/calendar/0/deeplink/compose?' + urlencode({
        'path': '/calendar/action/compose',
        'rru': 'addevent',
        'subject': title(),
        'startdt': start.strftime(fmt),
        'enddt': end.strftime(fmt),
        'body': _details(appointment),
        'location': appointment.link_url,
    })


def _escape(text: str) -> str:
    """Escapes an iCalendar TEXT value (RFC 5545, 3.3.11)."""
    return (text.replace('\\', '\\\\').replace(';', '\\;').replace(',', '\\,')
            .replace('\r\n', '\\n').replace('\n', '\\n'))


def _fold(line: str) -> str:
    """Folds a content line at 75 octets (RFC 5545, 3.1)."""
    out, current = [], ''
    for char in line:
        if len((current + char).encode('utf-8')) > 75:
            out.append(current)
            current = ' ' + char
        else:
            current += char
    out.append(current)
    return '\r\n'.join(out)


def appointment_ics(appointment: Communication) -> str:
    """The appointment as an iCalendar file. A cancelled or rejected one is
    sent as cancelled, so calendars that have it remove it."""
    start, end = _span(appointment)
    fmt = '%Y%m%dT%H%M%SZ'
    cancelled = appointment.status in (Communication.STATUS_CANCELLED,
                                       Communication.STATUS_REJECTED)
    host = settings.CONSOLE_APP_URL.split('://')[-1].split('/')[0].split(':')[0]
    lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Quick Hellou//Console//EN',
        'CALSCALE:GREGORIAN',
        'METHOD:PUBLISH',
        'BEGIN:VEVENT',
        'UID:{}@{}'.format(appointment.uuid, host or 'quickhellou'),
        'DTSTAMP:{}'.format(datetime.now(dt_timezone.utc).strftime(fmt)),
        'DTSTART:{}'.format(start.strftime(fmt)),
        'DTEND:{}'.format(end.strftime(fmt)),
        'SUMMARY:{}'.format(_escape(title())),
        'DESCRIPTION:{}'.format(_escape(_details(appointment))),
        'LOCATION:{}'.format(_escape(appointment.link_url)),
        'URL:{}'.format(appointment.link_url),
        'STATUS:{}'.format('CANCELLED' if cancelled else 'CONFIRMED'),
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        'DESCRIPTION:{}'.format(_escape(title())),
        'TRIGGER:-PT10M',
        'END:VALARM',
        'END:VEVENT',
        'END:VCALENDAR',
    ]
    return '\r\n'.join(_fold(line) for line in lines) + '\r\n'


def calendar_context(appointment: Communication) -> dict:
    """Template values for the emails."""
    return {
        'calendar_ics_url': ics_url(appointment),
        'google_calendar_url': google_calendar_url(appointment),
        'outlook_calendar_url': outlook_calendar_url(appointment),
    }
