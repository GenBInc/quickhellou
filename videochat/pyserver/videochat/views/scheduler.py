"""Setup future talk: invite someone by email to a call at a set time.

GET /scheduler                 a new room, then its form
GET /scheduler/<room_id>       the form for that room (the call footer links here)
POST /scheduler/<room_id>      sends the invitation: the room link, the time in
                               the sender's time zone and a calendar file (.ics)

The email is in the sender's language. Limits are shared with /sendinvitation.
"""
import logging
import random
import smtplib
import uuid
from datetime import datetime, timedelta, timezone as dt_timezone
from email.header import Header
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from email.utils import formataddr, formatdate, make_msgid
from html import escape as html_escape
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.core.exceptions import ValidationError
from django.core.validators import validate_email
from django.shortcuts import redirect, render
from django.utils import formats
from django.utils.translation import get_language, gettext as _
from django.views import View

from qhv2 import recaptcha
from qhv2.context_processors import site_url

from . import main
from .security import client_ip, is_rate_limited

MAX_TOPIC = 1000
MAX_DAYS_AHEAD = 366
DURATION = timedelta(minutes=30)
ROOM_ID_LENGTH = 9


def new_room_id():
    return ''.join(random.choice('0123456789') for _ in range(ROOM_ID_LENGTH))


def valid_room_id(room_id):
    return 0 < len(room_id) <= main.MAX_ROOM_ID_LENGTH


def parse_zone(name):
    try:
        return ZoneInfo(name) if name else None
    except (ZoneInfoNotFoundError, ValueError):
        return None


def parse_start(value, zone):
    """'2027-01-05T14:30' in |zone| -> an aware datetime, or None."""
    try:
        naive = datetime.strptime((value or '').strip(), '%Y-%m-%dT%H:%M')
    except ValueError:
        return None
    return naive.replace(tzinfo=zone)


def ics_text(value):
    return (value.replace('\\', '\\\\').replace(';', '\\;').replace(',', '\\,')
            .replace('\r\n', '\\n').replace('\n', '\\n').replace('\r', ''))


def ics_fold(line):
    """Lines of at most 75 octets (RFC 5545 3.1)."""
    out, current = [], ''
    for char in line:
        if len((current + char).encode('utf-8')) > (75 if not out else 74):
            out.append(current)
            current = char
        else:
            current += char
    out.append(current)
    return '\r\n '.join(out)


def calendar_file(start, link, title, topic, host):
    stamp = '%Y%m%dT%H%M%SZ'
    utc = start.astimezone(dt_timezone.utc)
    description = (topic + '\n\n' if topic else '') + link
    lines = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'PRODID:-//Quick Hellou//Scheduler//EN',
        'METHOD:PUBLISH',
        'BEGIN:VEVENT',
        'UID:%s@%s' % (uuid.uuid4(), host.split(':')[0] or 'qhellou'),
        'DTSTAMP:' + datetime.now(dt_timezone.utc).strftime(stamp),
        'DTSTART:' + utc.strftime(stamp),
        'DTEND:' + (utc + DURATION).strftime(stamp),
        'SUMMARY:' + ics_text(title),
        'DESCRIPTION:' + ics_text(description),
        'LOCATION:' + ics_text(link),
        'URL:' + link,
        'END:VEVENT',
        'END:VCALENDAR',
    ]
    return '\r\n'.join(ics_fold(line) for line in lines) + '\r\n'


class SchedulerStart(View):
    """/scheduler: a room of its own."""

    def get(self, request, *args, **kwargs):
        return redirect('/scheduler/' + new_room_id())


class SchedulerPage(View):
    template = 'scheduler.html'

    def page(self, request, room_id, status=200, **context):
        link = site_url(request) + '/r/' + room_id
        context.update({
            'room_id': room_id,
            'room_link': link,
            'max_topic': MAX_TOPIC,
        })
        return render(request, self.template, context, status=status)

    def get(self, request, room_id, *args, **kwargs):
        if not valid_room_id(room_id):
            return redirect('/scheduler')
        return self.page(request, room_id)

    def post(self, request, room_id, *args, **kwargs):
        if not valid_room_id(room_id):
            return redirect('/scheduler')
        form = {
            'email': (request.POST.get('email') or '').strip(),
            'start': (request.POST.get('start') or '').strip(),
            'topic': (request.POST.get('topic') or '').strip(),
            'tz': (request.POST.get('tz') or '').strip(),
        }
        errors = {}
        try:
            if not form['email'] or any(c in form['email'] for c in ',;\r\n') or len(form['email']) > 254:
                raise ValidationError('invalid')
            validate_email(form['email'])
        except ValidationError:
            errors['email'] = _('Please enter a valid email address.')
        zone = parse_zone(form['tz']) or dt_timezone.utc
        start = parse_start(form['start'], zone)
        now = datetime.now(dt_timezone.utc)
        if start is None:
            errors['start'] = _('Please enter event date and time.')
        elif start < now - timedelta(minutes=5):
            errors['start'] = _('Please pick a time in the future.')
        elif start > now + timedelta(days=MAX_DAYS_AHEAD):
            errors['start'] = _('Please pick a time within a year.')
        if len(form['topic']) > MAX_TOPIC:
            errors['topic'] = _('The topic is too long.')
        if errors:
            return self.page(request, room_id, status=400, form=form, errors=errors)
        if not recaptcha.verify(request, 'schedule', client_ip(request)):
            return self.page(request, room_id, status=403, form=form,
                             failure=_('We could not confirm that you are not a robot. Please try again.'))

        # Shared with /sendinvitation: one budget per address, recipient and day.
        limits = main.SendInvitation
        ip = client_ip(request)
        limited = None
        for scope, limit, window in limits.IP_LIMITS:
            if is_rate_limited(main.redis_client, scope, ip, limit, window):
                logging.warning('Scheduler: rate limit %s hit by %s', scope, ip)
                limited = _('Too many invitations sent. Please try again later.')
                break
        if limited is None:
            scope, limit, window = limits.RECIPIENT_LIMIT
            if is_rate_limited(main.redis_client, scope, form['email'].lower(), limit, window):
                limited = _('Too many invitations sent to this address today.')
        if limited is None:
            scope, limit, window = limits.GLOBAL_LIMIT
            if is_rate_limited(main.redis_client, scope, 'all', limit, window):
                logging.error('Scheduler: global daily limit reached')
                limited = _('Invitations are temporarily unavailable. Please try again later.')
        if limited:
            return self.page(request, room_id, status=429, form=form, failure=limited)

        link = site_url(request) + '/r/' + room_id
        local = start.astimezone(zone)
        when = '%s (%s)' % (formats.date_format(local, 'DATETIME_FORMAT'), getattr(zone, 'key', 'UTC'))
        try:
            main.smtp_send(form['email'], self.message(request, form, start, when, link))
        except (smtplib.SMTPException, OSError) as e:
            logging.error('Scheduler: sending to %s failed: %s', form['email'], e)
            return self.page(request, room_id, status=502, form=form,
                             failure=_('The invitation could not be sent. Please try again later.'))
        logging.info('Scheduler: invitation sent from %s', ip)
        return self.page(request, room_id, sent=True, sent_to=form['email'], sent_when=when)

    def message(self, request, form, start, when, link):
        title = _('Video call: %(topic)s') % {'topic': form['topic'][:80]} if form['topic'] else _('Video call')
        lines = [_("You've got a talk invitation."), '', _('When: %(when)s') % {'when': when}]
        if form['topic']:
            lines += [_('Topic: %(topic)s') % {'topic': form['topic']}]
        lines += ['', _('Join the call: %(link)s') % {'link': link}, '',
                  _('The calendar file attached adds the call to your calendar.')]
        text = '\n'.join(lines)
        topic_html = ('<p>%s</p>' % html_escape(_('Topic: %(topic)s') % {'topic': form['topic']}).replace('\n', '<br>')
                      if form['topic'] else '')
        html = ('<html lang="{lang}"><head></head><body>'
                '<p>{intro}</p><p><strong>{when}</strong></p>{topic}'
                '<p><a href="{link}">{join}</a><br>{link_text}</p>'
                '<p>{ics}</p></body></html>').format(
            lang=get_language() or 'en', intro=html_escape(_("You've got a talk invitation.")),
            when=html_escape(_('When: %(when)s') % {'when': when}), topic=topic_html,
            link=html_escape(link, quote=True), join=html_escape(_('Join the call')), link_text=html_escape(link),
            ics=html_escape(_('The calendar file attached adds the call to your calendar.')))

        msg = MIMEMultipart('mixed')
        msg['From'] = formataddr(('Quick Hellou', 'no-reply@qhellou.com'))
        msg['To'] = form['email']
        msg['Date'] = formatdate(localtime=True)
        msg['Message-Id'] = make_msgid()
        msg['Subject'] = Header(_('Quick Hellou - Quick Talk Invitation'), 'utf-8')
        msg['Content-Language'] = get_language() or 'en'
        body = MIMEMultipart('alternative')
        body.attach(MIMEText(text, 'plain', 'utf-8'))
        body.attach(MIMEText(html, 'html', 'utf-8'))
        msg.attach(body)
        ics = MIMEText(calendar_file(start, link, title, form['topic'], request.get_host()), 'calendar', 'utf-8')
        ics.set_param('method', 'PUBLISH')
        ics.add_header('Content-Disposition', 'attachment', filename='invite.ics')
        msg.attach(ics)
        return msg
