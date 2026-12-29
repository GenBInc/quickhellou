import json
import uuid
from unittest import mock

from django.test import TestCase

from accounts.models import Profile, User
from dashboard.models import (
    ClientBoard,
    Communication,
    CommunicationSession,
    OperatorPresence,
    Widget,
    WidgetTemplate,
)


def make_admin(email: str) -> User:
    board = ClientBoard.objects.create()
    user = User.objects.create_user(email, password='pw')
    user.client_board = board
    user.is_admin = True
    user.save()
    user.set_as_default_admin()
    Profile.objects.create(user=user, full_name='Test User')
    return user


class DashboardTenantIsolationTests(TestCase):
    """An admin of one client board can't touch another board's records."""

    def setUp(self):
        self.alice = make_admin('alice@example.com')
        self.bob = make_admin('bob@example.com')
        self.bob_widget = Widget.objects.create(
            name='bob widget', url='https://example.com',
            client_board=self.bob.client_board)
        self.bob_appointment = Communication.objects.create(
            client_board=self.bob.client_board, widget=self.bob_widget,
            caller=self.bob, caller_name='caller',
            datetime='2030-01-01T10:00:00Z')
        self.client.force_login(self.alice)

    def test_cannot_edit_other_board_user(self):
        response = self.client.post(f'/dashboard/user/edit/{self.bob.id}/', {
            'email': 'hijacked@example.com', 'full_name': 'Hi Jacked'})
        self.assertEqual(response.status_code, 404)
        self.bob.refresh_from_db()
        self.assertEqual(self.bob.email, 'bob@example.com')

    def test_cannot_delete_other_board_user(self):
        response = self.client.post(f'/dashboard/users/delete/{self.bob.id}/')
        self.assertEqual(response.status_code, 404)
        self.bob.refresh_from_db()
        self.assertTrue(self.bob.is_active)

    def test_cannot_deactivate_other_board_user(self):
        response = self.client.post(f'/dashboard/users/deactivate/{self.bob.id}/')
        self.assertEqual(response.status_code, 404)

    def test_cannot_open_other_board_widget(self):
        response = self.client.get(f'/dashboard/widgets/edit/{self.bob_widget.id}/')
        self.assertEqual(response.status_code, 404)

    def test_cannot_delete_other_board_widget(self):
        response = self.client.post(f'/dashboard/widgets/delete/{self.bob_widget.id}/')
        self.assertEqual(response.status_code, 404)
        self.bob_widget.refresh_from_db()
        self.assertTrue(self.bob_widget.active)

    def test_cannot_open_other_board_appointment(self):
        response = self.client.get(
            f'/dashboard/appointment/edit/{self.bob_appointment.id}')
        self.assertEqual(response.status_code, 404)

    def test_cannot_delete_other_board_appointment(self):
        response = self.client.post(
            f'/dashboard/appointment/delete/{self.bob_appointment.id}')
        self.assertEqual(response.status_code, 404)
        self.bob_appointment.refresh_from_db()
        self.assertTrue(self.bob_appointment.active)

    def test_cannot_reject_other_board_appointment(self):
        response = self.client.post(
            f'/dashboard/appointment/status/{self.bob_appointment.id}/reject')
        self.assertEqual(response.status_code, 404)
        self.bob_appointment.refresh_from_db()
        self.assertEqual(self.bob_appointment.status, Communication.STATUS_PENDING)

    def test_cannot_edit_other_board_session_anonymously(self):
        session = self.bob_appointment.communicationsession_set.create()
        self.client.logout()
        response = self.client.post(
            f'/dashboard/com_sessions/edit/{session.id}', {'status': 7})
        self.assertEqual(response.status_code, 302)  # redirect to login
        session.refresh_from_db()
        self.assertNotEqual(session.status, 7)

    def test_own_widget_still_opens(self):
        own = Widget.objects.create(
            name='alice widget', url='https://example.com',
            client_board=self.alice.client_board)
        response = self.client.get(f'/dashboard/widgets/edit/{own.id}/')
        self.assertEqual(response.status_code, 200)


class StateChangingActionsRequirePostTests(TestCase):
    """Delete/pause/activate links can't be triggered by a plain GET (CSRF)."""

    def setUp(self):
        self.alice = make_admin('alice@example.com')
        self.widget = Widget.objects.create(
            name='w', url='https://example.com', client_board=self.alice.client_board)
        self.client.force_login(self.alice)

    def test_get_does_not_delete_widget(self):
        response = self.client.get(f'/dashboard/widgets/delete/{self.widget.id}/')
        self.assertEqual(response.status_code, 405)
        self.widget.refresh_from_db()
        self.assertTrue(self.widget.active)

    def test_get_does_not_pause_widget(self):
        response = self.client.get(f'/dashboard/widgets/unpause/{self.widget.id}/')
        self.assertEqual(response.status_code, 405)

    def test_post_deletes_own_widget(self):
        response = self.client.post(f'/dashboard/widgets/delete/{self.widget.id}/')
        self.assertEqual(response.status_code, 302)
        self.widget.refresh_from_db()
        self.assertFalse(self.widget.active)

    def test_get_does_not_delete_user(self):
        response = self.client.get(f'/dashboard/users/delete/{self.alice.id}/')
        self.assertEqual(response.status_code, 405)


class PublicAppointmentLinkTests(TestCase):
    """Caller-facing links use the random uuid and cancel only on POST."""

    def setUp(self):
        owner = make_admin('owner@example.com')
        caller = User.objects.create(email='caller@example.com', client_board=owner.client_board)
        Profile.objects.create(user=caller, full_name='Caller Person')
        self.appointment = Communication.objects.create(
            client_board=owner.client_board, caller=caller, caller_name='caller',
            datetime='2030-01-01T10:00:00Z')

    def test_sequential_id_links_are_gone(self):
        response = self.client.post(f'/dashboard/appointment/cancel/{self.appointment.id}')
        self.assertEqual(response.status_code, 404)
        self.appointment.refresh_from_db()
        self.assertNotEqual(self.appointment.status, Communication.STATUS_CANCELLED)

    def test_get_only_asks_for_confirmation(self):
        response = self.client.get(f'/dashboard/appointment/cancel/{self.appointment.uuid}')
        self.assertEqual(response.status_code, 200)
        self.appointment.refresh_from_db()
        self.assertNotEqual(self.appointment.status, Communication.STATUS_CANCELLED)

    def test_post_cancels(self):
        response = self.client.post(f'/dashboard/appointment/cancel/{self.appointment.uuid}')
        self.assertEqual(response.status_code, 200)
        self.appointment.refresh_from_db()
        self.assertEqual(self.appointment.status, Communication.STATUS_CANCELLED)

    def test_message_page_opens_by_uuid(self):
        response = self.client.get(f'/dashboard/appointment/message/{self.appointment.uuid}')
        self.assertEqual(response.status_code, 200)


class VisitorProfileTests(TestCase):
    """A widget visitor typing an operator's email can't rename the operator."""

    def test_is_console_operator(self):
        from accounts.backends import is_console_operator
        operator = make_admin('op@example.com')
        visitor = User.objects.create(email='visitor@example.com')
        self.assertTrue(is_console_operator(operator))
        self.assertFalse(is_console_operator(visitor))


class ClientIpRateLimitTests(TestCase):
    """Behind Apache every request comes from the proxy; limits must still be per visitor."""

    def setUp(self):
        from django.core.cache import cache
        cache.clear()

    def login_from(self, visitor_ip):
        return self.client.post('/login/', {'username': 'x@example.com', 'password': 'bad'},
                                REMOTE_ADDR='192.180.0.1', HTTP_X_FORWARDED_FOR=visitor_ip)

    def test_one_visitor_does_not_lock_out_others(self):
        for _ in range(10):
            self.login_from('203.0.113.7')
        self.assertEqual(self.login_from('203.0.113.7').status_code, 429)
        self.assertEqual(self.login_from('203.0.113.8').status_code, 200)

    def test_client_ip_ignores_header_from_internet(self):
        from django.test import RequestFactory
        from dashboard.ratelimit import client_ip
        request = RequestFactory().get('/', REMOTE_ADDR='203.0.113.7',
                                       HTTP_X_FORWARDED_FOR='198.51.100.1')
        self.assertEqual(client_ip(request), '203.0.113.7')


# ---------------------------------------------------------------------------
# Booking, calendar and reminders
# ---------------------------------------------------------------------------

import datetime as _dt
from zoneinfo import ZoneInfo

from django.core import mail
from django.core.cache import cache
from django.utils import timezone

from dashboard.models import UserWorkingHours, WidgetTemplate
from dashboard.util import reminders

WARSAW = ZoneInfo('Europe/Warsaw')
NEW_YORK = ZoneInfo('America/New_York')
UTC = ZoneInfo('UTC')


class BookingTestCase(TestCase):
    """An operator in Warsaw working 9:00-17:00 every day, in 30 minute slots."""

    def setUp(self):
        cache.clear()  # rate limits
        self.operator = make_admin('operator@example.com')
        self.operator.profile.timezone = 'Europe/Warsaw'
        self.operator.profile.save()
        for day in range(7):
            UserWorkingHours.objects.create(user=self.operator, time='%d 09:00 AM 05:00 PM' % day)
        template = WidgetTemplate.objects.create(name='t', background_color='#fff')
        self.widget = Widget.objects.create(
            name='w', url='https://example.com', client_board=self.operator.client_board,
            last_editor=self.operator, template=template)

    def book(self, local_time: str, tz: str = 'America/New_York', email='visitor@example.com', ip='203.0.113.1'):
        return self.client.post('/dashboard/edit_widget_contact_form_view/%d' % self.widget.id, {
            'datetime': local_time, 'timezone': tz, 'name': 'Visitor',
            'email_address': email, 'message': '',
        }, REMOTE_ADDR=ip)

    def appointments(self):
        return Communication.objects.filter(client_board=self.operator.client_board)


class BookingTests(BookingTestCase):

    def test_visitor_time_is_stored_in_utc(self):
        # 04:00 in New York is 10:00 in Warsaw, a working hour.
        response = self.book('2031-01-15 04:00 AM')
        self.assertEqual(response.status_code, 200)
        appointment = self.appointments().get()
        self.assertEqual(appointment.datetime, _dt.datetime(2031, 1, 15, 9, 0, tzinfo=UTC))
        # reminders use the visitor's timezone
        self.assertEqual(appointment.caller.profile.timezone, 'America/New_York')

    def test_taken_slot_is_refused(self):
        Communication.objects.create(
            client_board=self.operator.client_board, widget=self.widget, caller=self.operator,
            status=Communication.STATUS_OPEN,
            datetime=_dt.datetime(2031, 1, 15, 9, 0, tzinfo=UTC))
        response = self.book('2031-01-15 04:00 AM')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.appointments().count(), 1)
        self.assertContains(response, 'just been booked')

    def test_cancelled_slot_can_be_booked_again(self):
        Communication.objects.create(
            client_board=self.operator.client_board, widget=self.widget, caller=self.operator,
            status=Communication.STATUS_CANCELLED,
            datetime=_dt.datetime(2031, 1, 15, 9, 0, tzinfo=UTC))
        self.book('2031-01-15 04:00 AM')
        self.assertEqual(self.appointments().count(), 2)

    def test_time_outside_working_hours_is_refused(self):
        # 01:00 in New York is 07:00 in Warsaw.
        response = self.book('2031-01-15 01:00 AM')
        self.assertContains(response, 'not available')
        self.assertFalse(self.appointments().exists())

    def test_past_time_is_refused(self):
        response = self.book('2020-01-15 04:00 AM')
        self.assertContains(response, 'already passed')
        self.assertFalse(self.appointments().exists())

    def test_bad_input_does_not_crash(self):
        self.assertContains(self.book('2031-01-15 04:00 AM', tz='Not/AZone'), 'Unknown timezone')
        self.assertEqual(self.book('tomorrow').status_code, 400)
        response = self.client.post('/dashboard/edit_widget_contact_form_view/%d' % self.widget.id, {},
                                    REMOTE_ADDR='203.0.113.9')
        self.assertEqual(response.status_code, 400)
        response = self.client.post('/dashboard/add_widget_contact_form_view/%d' % self.widget.id,
                                    {'datetime': 'nope'})
        self.assertEqual(response.status_code, 400)
        self.assertFalse(self.appointments().exists())

    def test_unknown_widget_is_404(self):
        for url in ('/dashboard/widget_calendar_view/999999',
                    '/dashboard/add_widget_contact_form_view/999999',
                    '/dashboard/edit_widget_contact_form_view/999999'):
            response = self.client.post(url, {'datetime': '2031-01-15 04:00 AM', 'timezone': 'UTC'},
                                        REMOTE_ADDR='203.0.113.7')
            self.assertEqual(response.status_code, 404, url)


class CalendarTests(BookingTestCase):

    def calendar(self, tz: str):
        return self.client.post('/dashboard/widget_calendar_view/%d' % self.widget.id, {'timezone': tz})

    def slot(self, days_ahead: int, hour: int, minute: int = 0) -> _dt.datetime:
        day = (timezone.now().astimezone(WARSAW) + _dt.timedelta(days=days_ahead)).date()
        return _dt.datetime(day.year, day.month, day.day, hour, minute, tzinfo=WARSAW)

    def data_time(self, slot: _dt.datetime, tz: ZoneInfo) -> str:
        return 'data-time="%s"' % slot.astimezone(tz).strftime('%Y-%m-%d %I:%M %p')

    def test_booked_slots_are_not_offered(self):
        booked = self.slot(3, 10)
        Communication.objects.create(
            client_board=self.operator.client_board, widget=self.widget, caller=self.operator,
            status=Communication.STATUS_PENDING, datetime=booked.astimezone(UTC))
        response = self.calendar('Europe/Warsaw')
        self.assertNotContains(response, self.data_time(booked, WARSAW))
        self.assertContains(response, self.data_time(self.slot(3, 10, 30), WARSAW))

    def test_slots_carry_the_visitors_date(self):
        # 16:30 in Warsaw is past midnight in Auckland: the slot's date must be
        # the next day there, matching the hour.
        auckland = ZoneInfo('Pacific/Auckland')
        slot = self.slot(3, 16, 30)
        # Only that weekday is a working day, so no other day's slot can match.
        UserWorkingHours.objects.filter(user=self.operator).exclude(
            time__startswith=slot.strftime('%w ')).delete()
        response = self.calendar('Pacific/Auckland')
        self.assertContains(response, self.data_time(slot, auckland))
        operator_day = slot.strftime('%Y-%m-%d ') + slot.astimezone(auckland).strftime('%I:%M %p')
        self.assertNotContains(response, 'data-time="%s"' % operator_day)

    def test_invalid_timezone_does_not_crash(self):
        self.assertEqual(self.calendar('Not/AZone').status_code, 200)


class ReminderTests(BookingTestCase):

    def appointment(self, starts_in: _dt.timedelta, **kwargs) -> Communication:
        visitor = User.objects.create_user('v%d@example.com' % Communication.objects.count(), password='pw')
        Profile.objects.create(user=visitor, full_name='Visitor', timezone='America/New_York')
        return Communication.objects.create(
            client_board=self.operator.client_board, widget=self.widget, caller=visitor,
            datetime=timezone.now() + starts_in,
            **{'status': Communication.STATUS_OPEN, **kwargs})

    def test_each_reminder_goes_out_once_in_its_window(self):
        day = self.appointment(_dt.timedelta(hours=23, minutes=30))
        hour = self.appointment(_dt.timedelta(minutes=30))
        later = self.appointment(_dt.timedelta(hours=5))

        reminders.send_reminders()
        reminders.send_reminders()  # a second worker, or the next run

        self.assertEqual(len(mail.outbox), 2)
        day.refresh_from_db()
        hour.refresh_from_db()
        later.refresh_from_db()
        self.assertTrue(day.one_day_reminder_sent)
        self.assertFalse(day.one_hour_reminder_sent)
        self.assertTrue(hour.one_hour_reminder_sent)
        self.assertFalse(later.one_day_reminder_sent or later.one_hour_reminder_sent)

    def test_reminder_shows_the_visitors_time(self):
        appointment = self.appointment(_dt.timedelta(minutes=30))
        reminders.send_reminders()
        local = appointment.datetime.astimezone(NEW_YORK).strftime('%Y-%m-%d %I:%M %p')
        self.assertIn(local, mail.outbox[0].body)

    def test_failed_reminder_is_retried(self):
        self.appointment(_dt.timedelta(minutes=30))
        with mock.patch('dashboard.util.reminders.send_one_hour_appointment_reminder',
                        side_effect=OSError('smtp down')):
            reminders.send_reminders()
        reminders.send_reminders()
        self.assertEqual(len(mail.outbox), 1)

    def test_disabled_and_closed_appointments_get_none(self):
        self.appointment(_dt.timedelta(minutes=30), reminders=False)
        self.appointment(_dt.timedelta(minutes=30), status=Communication.STATUS_CANCELLED)
        reminders.send_reminders()
        self.assertEqual(len(mail.outbox), 0)

    def test_scheduler_runs_only_in_servers(self):
        run = reminders.should_run_scheduler
        self.assertTrue(run(['/usr/local/bin/gunicorn', 'console.wsgi'], {}))
        self.assertFalse(run(['/usr/local/bin/gunicorn'], {'RUN_SCHEDULER': '0'}))
        self.assertFalse(run(['manage.py', 'migrate'], {}))
        self.assertFalse(run(['manage.py', 'test'], {}))
        self.assertFalse(run(['manage.py', 'runserver'], {}))  # autoreloader parent
        self.assertTrue(run(['manage.py', 'runserver'], {'RUN_MAIN': 'true'}))


class WidgetFramingTests(TestCase):
    """The widget content may be framed by the widget's own site only; the
    console's other pages by no other site."""

    def make_widget(self, url: str) -> Widget:
        template = WidgetTemplate.objects.create(name='t')
        return Widget.objects.create(
            name='w', url=url, client_board=ClientBoard.objects.create(), template=template)

    def frame_policy(self, widget: Widget):
        response = self.client.get(f'/dashboard/widget_content/{widget.id}', secure=True)
        self.assertEqual(response.status_code, 200)
        return response

    def test_widget_site_and_subdomains_may_frame_it(self):
        response = self.frame_policy(self.make_widget('https://www.Shop-1.example.com/contact'))
        self.assertNotIn('X-Frame-Options', response)
        self.assertIn(
            "; frame-ancestors 'self' https://shop-1.example.com https://*.shop-1.example.com "
            "http://shop-1.example.com http://*.shop-1.example.com",
            response['Content-Security-Policy'])
        self.assertIn("script-src 'self';", response['Content-Security-Policy'])

    def test_bare_domain(self):
        self.assertIn(' https://shop.com ', self.frame_policy(
            self.make_widget('shop.com'))['Content-Security-Policy'] + ' ')

    def test_unusable_site_does_not_inject_sources(self):
        for url in ('', 'shop.com; script-src *', 'https://bad host.com', '-a.com'):
            policy = self.frame_policy(self.make_widget(url))['Content-Security-Policy']
            self.assertTrue(policy.endswith('; frame-ancestors *'), url)
            self.assertEqual(policy.count('script-src'), 1, url)

    def test_other_pages_stay_unframeable(self):
        response = self.client.get('/login/', secure=True)
        self.assertEqual(response['X-Frame-Options'], 'SAMEORIGIN')


class SecurityHeadersTests(TestCase):
    """Console pages carry a Content-Security-Policy and a Permissions-Policy."""

    def test_pages_get_the_policies(self):
        response = self.client.get('/login/', secure=True)
        policy = response['Content-Security-Policy']
        self.assertIn("script-src 'self';", policy)
        self.assertIn("object-src 'none'", policy)
        self.assertIn("frame-ancestors 'self'", policy)
        self.assertIn('camera=()', response['Permissions-Policy'])

    def test_json_and_scripts_get_none(self):
        widget = Widget.objects.create(
            name='w', url='shop.com', client_board=ClientBoard.objects.create(),
            template=WidgetTemplate.objects.create(name='t'))
        response = self.client.get(f'/dashboard/widget/{widget.uuid}.js', secure=True)
        self.assertNotIn('Content-Security-Policy', response)
        response = self.client.get(f'/dashboard/live/widget/{widget.uuid}/status', secure=True)
        self.assertNotIn('Content-Security-Policy', response)

    def test_pages_have_no_inline_scripts(self):
        """script-src 'self' blocks inline code: templates must not have any."""
        import re
        from pathlib import Path
        from django.conf import settings
        inline = re.compile(r'<script(?![^>]*\bsrc=)(?![^>]*type="application/(?:ld\+)?json")[^>]*>'
                            r'|\son(?:click|change|submit|load|input|keyup|keydown)=', re.I)
        root = Path(settings.BASE_DIR) / 'templates'
        found = [str(p.relative_to(root)) for p in root.rglob('*.html')
                 if not str(p.relative_to(root)).startswith('admin') and inline.search(p.read_text(encoding='utf-8'))]
        self.assertEqual(found, [])

class WidgetLoaderTests(TestCase):
    """The install code is one script tag; the loader frames the widget."""

    def setUp(self):
        self.widget = Widget.objects.create(
            name='w', url='https://shop.com', client_board=ClientBoard.objects.create(),
            template=WidgetTemplate.objects.create(name='t'))

    def test_loader_is_javascript_with_the_frame_url(self):
        response = self.client.get(f'/dashboard/widget/{self.widget.uuid}.js', secure=True)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response['Content-Type'].startswith('application/javascript'))
        body = response.content.decode()
        self.assertIn(f'/dashboard/widget_content/{self.widget.id}', body)
        self.assertIn('qh_iframe', body)
        self.assertNotIn('{{', body)

    def test_old_install_code_gets_the_same_loader(self):
        response = self.client.get(f'/dashboard/widget_content_script/{self.widget.id}/', secure=True)
        self.assertEqual(response.status_code, 200)
        self.assertIn(f'/dashboard/widget_content/{self.widget.id}', response.content.decode())

    def test_unknown_widget(self):
        response = self.client.get(f'/dashboard/widget/{uuid.uuid4()}.js', secure=True)
        self.assertEqual(response.status_code, 404)

    def test_widget_page_has_the_live_call_panel(self):
        body = self.client.get(f'/dashboard/widget_content/{self.widget.id}', secure=True).content.decode()
        self.assertIn('id="qh_l_frame"', body)
        self.assertIn('qh-live-strip', body)

class CalendarInviteTests(BookingTestCase):
    """Appointments come with a calendar file and Google / Outlook links."""

    def make(self, **kwargs) -> Communication:
        visitor = User.objects.create_user('cal%d@example.com' % Communication.objects.count(), password='pw')
        Profile.objects.create(user=visitor, full_name='Visitor', timezone='America/New_York')
        appointment = Communication.objects.create(
            client_board=self.operator.client_board, widget=self.widget, caller=visitor,
            **{'status': Communication.STATUS_OPEN,
               'datetime': _dt.datetime(2031, 1, 15, 9, 0, tzinfo=UTC), **kwargs})
        appointment.encode_short_url()
        return appointment

    def test_calendar_file(self):
        appointment = self.make()
        response = self.client.get(f'/dashboard/appointment/calendar/{appointment.uuid}.ics')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response['Content-Type'].startswith('text/calendar'))
        body = response.content.decode()
        self.assertIn('DTSTART:20310115T090000Z\r\n', body)
        self.assertIn('DTEND:20310115T093000Z\r\n', body)  # the operator's 30 minute slots
        self.assertIn('STATUS:CONFIRMED', body)
        self.assertIn(appointment.link_url.replace(',', '\\,'), body.replace('\r\n ', ''))
        for line in body.split('\r\n'):
            self.assertLessEqual(len(line.encode()), 75)

    def test_cancelled_appointment_is_cancelled_in_calendars(self):
        appointment = self.make(status=Communication.STATUS_CANCELLED)
        response = self.client.get(f'/dashboard/appointment/calendar/{appointment.uuid}.ics')
        self.assertIn('STATUS:CANCELLED', response.content.decode())

    def test_unknown_appointment(self):
        response = self.client.get('/dashboard/appointment/calendar/00000000-0000-4000-8000-000000000000.ics')
        self.assertEqual(response.status_code, 404)

    def test_accept_email_carries_the_invite(self):
        from dashboard.emails import cancel_url, message_url, send_accept_appointment_notifications
        appointment = self.make()
        send_accept_appointment_notifications(
            'Visitor', appointment.caller.email, '', '2031-01-15', appointment.link_url,
            message_url(appointment.uuid), cancel_url(appointment.uuid), appointment)
        client_mail = mail.outbox[-1]
        self.assertEqual(client_mail.to, [appointment.caller.email])
        self.assertEqual([a[0] for a in client_mail.attachments], ['invite.ics'])
        self.assertIn('BEGIN:VEVENT', client_mail.attachments[0][1])
        self.assertIn('https://calendar.google.com/calendar/render?', client_mail.body)
        self.assertIn('dates=20310115T090000Z%2F20310115T093000Z', client_mail.body)
        html = client_mail.alternatives[0][0]
        self.assertIn('outlook.live.com', html)
        self.assertIn(f'/dashboard/appointment/calendar/{appointment.uuid}.ics', html)

    def test_reminder_has_the_call_link_and_calendar_links(self):
        appointment = self.make(datetime=timezone.now() + _dt.timedelta(minutes=30))
        reminders.send_reminders()
        body = mail.outbox[0].body
        self.assertIn(appointment.link_url, body)
        self.assertIn('Hello Visitor,', body)
        self.assertIn('calendar.google.com', body)

class WidgetInstallStatusTests(TestCase):
    """The widget list tells whether the widget has loaded on the site yet."""

    def test_install_status_in_widget_list(self):
        admin = make_admin('status@example.com')
        Widget.objects.create(name='new', url='new.example.com', client_board=admin.client_board)
        Widget.objects.create(name='live', url='live.example.com', client_board=admin.client_board,
                              is_installed=True)
        self.client.force_login(admin)
        html = self.client.get('/dashboard/widgets/').content.decode()
        self.assertIn('Installed: seen on live.example.com', html)
        self.assertIn('Not seen on new.example.com yet', html)



class LiveCallTests(TestCase):
    """Live calls: a visitor rings from the widget, an operator answers."""

    def setUp(self):
        from django.test import Client
        cache.clear()
        self.operator = make_admin('live-op@example.com')
        self.widget = Widget.objects.create(
            name='shop', url='shop.example.com', client_board=self.operator.client_board,
            template=WidgetTemplate.objects.create(name='t'))
        self.console = Client()
        self.console.force_login(self.operator)
        self.visitor = Client()

    def poll(self, client=None, available=True):
        response = (client or self.console).post('/dashboard/live/poll', {'available': '1' if available else '0'})
        self.assertEqual(response.status_code, 200)
        return response.json()

    def status(self):
        cache.clear()
        return self.visitor.get(f'/dashboard/live/widget/{self.widget.uuid}/status').json()

    def ring(self, name='Visitor', contact='visitor@example.com'):
        return self.visitor.post(f'/dashboard/live/widget/{self.widget.uuid}/call',
                                 {'name': name, 'email_or_phone': contact})

    def call_status(self, call):
        return self.visitor.get(f'/dashboard/live/call/{call}').json()

    def test_nobody_online(self):
        self.assertEqual(self.status(), {'online': False, 'operator': ''})
        response = self.ring()
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()['status'], 'offline')

    def test_call_is_answered(self):
        self.poll()
        self.assertEqual(self.status(), {'online': True, 'operator': 'Test'})
        call = self.ring(contact='600-100-200').json()['call']
        self.assertEqual(self.call_status(call), {'status': 'ringing'})

        calls = self.poll()['calls']
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]['id'], call)
        self.assertEqual(calls[0]['name'], 'Visitor')
        self.assertEqual(calls[0]['contact'], '600-100-200')
        self.assertEqual(calls[0]['widget'], 'shop')

        accepted = self.console.post(f'/dashboard/live/call/{call}/accept').json()
        self.assertEqual(accepted['status'], 'accepted')
        self.assertRegex(accepted['room_url'], r'^https://[^/]+/r/[\w-]{16}\?name=Test\+User$')

        visitor_side = self.call_status(call)
        self.assertEqual(visitor_side['status'], 'accepted')
        self.assertEqual(visitor_side['operator'], 'Test')
        self.assertEqual(visitor_side['room_url'].split('?')[0], accepted['room_url'].split('?')[0])
        self.assertTrue(visitor_side['room_url'].endswith('?name=Visitor'))
        self.assertEqual(self.poll()['calls'], [])  # no longer ringing

    def test_only_the_first_operator_gets_the_call(self):
        second = User.objects.create_user('live-op2@example.com', password='pw')
        second.client_board = self.operator.client_board
        second.is_admin = True
        second.save()
        Profile.objects.create(user=second, full_name='Second Operator')
        from django.test import Client
        other = Client()
        other.force_login(second)
        self.poll()
        self.poll(other)
        call = self.ring().json()['call']
        self.assertEqual(self.console.post(f'/dashboard/live/call/{call}/accept').status_code, 200)
        late = other.post(f'/dashboard/live/call/{call}/accept')
        self.assertEqual(late.status_code, 409)
        self.assertEqual(late.json()['status'], 'accepted')

    def test_other_boards_cannot_see_or_take_the_call(self):
        from django.test import Client
        stranger = make_admin('live-stranger@example.com')
        client = Client()
        client.force_login(stranger)
        self.poll()
        call = self.ring().json()['call']
        self.assertEqual(self.poll(client)['calls'], [])
        self.assertEqual(client.post(f'/dashboard/live/call/{call}/accept').status_code, 403)
        self.assertEqual(self.call_status(call)['status'], 'ringing')

    def test_visitors_cannot_use_operator_endpoints(self):
        self.poll()
        call = self.ring().json()['call']
        self.assertNotEqual(self.visitor.post(f'/dashboard/live/call/{call}/accept').status_code, 200)
        self.assertNotEqual(self.visitor.post('/dashboard/live/poll', {'available': '1'}).status_code, 200)
        self.assertEqual(self.call_status(call)['status'], 'ringing')

    def test_unanswered_call_is_missed(self):
        self.poll()
        call = self.ring().json()['call']
        CommunicationSession.objects.filter(uuid=call).update(
            creation_time=timezone.now() - _dt.timedelta(seconds=61))
        self.assertEqual(self.call_status(call)['status'], 'missed')
        self.assertEqual(self.console.post(f'/dashboard/live/call/{call}/accept').status_code, 409)

    def test_visitor_cancels(self):
        self.poll()
        call = self.ring().json()['call']
        self.assertEqual(self.visitor.post(f'/dashboard/live/call/{call}/cancel').json()['status'], 'cancelled')
        self.assertEqual(self.poll()['calls'], [])

    def test_decline_by_the_only_operator_tells_the_visitor(self):
        self.poll()
        call = self.ring().json()['call']
        self.assertEqual(self.console.post(f'/dashboard/live/call/{call}/decline').json()['status'], 'declined')
        self.assertEqual(self.call_status(call)['status'], 'declined')

    def test_away_or_silent_operator_is_offline(self):
        self.poll()
        self.poll(available=False)
        self.assertFalse(self.status()['online'])
        self.poll()
        OperatorPresence.objects.filter(user=self.operator).update(
            last_seen=timezone.now() - _dt.timedelta(seconds=31))  # console closed
        self.assertFalse(self.status()['online'])

    def test_unassigned_operator_does_not_take_the_widgets_calls(self):
        other = make_admin('live-other@example.com')
        self.widget.assignees.add(other)
        self.poll()
        self.assertFalse(self.status()['online'])

    def test_visitor_with_an_operators_email_is_kept_apart(self):
        self.poll()
        call = self.ring(name='Mallory', contact='live-op@example.com').json()['call']
        session = CommunicationSession.objects.get(uuid=call)
        self.assertNotEqual(session.communication.caller_id, self.operator.id)
        self.operator.profile.refresh_from_db()
        self.assertEqual(self.operator.profile.full_name, 'Test User')


from django.test import override_settings


@override_settings(LIVE_CALL_EMAILS_IN_BACKGROUND=False)
class UnansweredCallTests(TestCase):
    """Calls nobody answers are emailed to the operators; the call history."""

    setUp = LiveCallTests.setUp
    poll = LiveCallTests.poll
    ring = LiveCallTests.ring
    call_status = LiveCallTests.call_status

    def expire(self, call):
        CommunicationSession.objects.filter(uuid=call).update(
            creation_time=timezone.now() - _dt.timedelta(seconds=61))

    def test_missed_call_is_emailed_once(self):
        self.poll()
        call = self.ring(name='Jan Visitor', contact='jan@example.com').json()['call']
        self.expire(call)
        self.assertEqual(self.call_status(call)['status'], 'missed')
        self.call_status(call)
        self.poll()
        self.assertEqual(len(mail.outbox), 1)
        message = mail.outbox[0]
        self.assertEqual(message.to, ['live-op@example.com'])
        self.assertIn('Missed video call from Jan Visitor', message.subject)
        self.assertIn('jan@example.com', message.body)
        self.assertIn('Nobody accepted it within 60 seconds.', message.body)
        self.assertIn('/dashboard/calls/', message.body)
        html = message.alternatives[0][0]
        self.assertIn('href="mailto:jan@example.com"', html)

    def test_declined_and_cancelled_calls_are_emailed(self):
        self.poll()
        call = self.ring(contact='600-100-200').json()['call']
        self.console.post(f'/dashboard/live/call/{call}/decline')
        self.assertIn('Everyone online declined it.', mail.outbox[-1].body)
        self.assertIn('600-100-200', mail.outbox[-1].body)
        self.assertIn('href="tel:600-100-200"', mail.outbox[-1].alternatives[0][0])
        call = self.ring().json()['call']
        self.visitor.post(f'/dashboard/live/call/{call}/cancel')
        self.assertIn('They stopped waiting after', mail.outbox[-1].body)
        self.assertEqual(len(mail.outbox), 2)

    def test_answered_call_is_not_emailed(self):
        self.poll()
        call = self.ring().json()['call']
        self.console.post(f'/dashboard/live/call/{call}/accept')
        self.expire(call)
        self.poll()
        self.assertEqual(len(mail.outbox), 0)

    def test_only_the_widgets_operators_get_it(self):
        assigned = User.objects.create_user('assigned@example.com', password='pw')
        assigned.client_board = self.operator.client_board
        assigned.is_admin = True
        assigned.save()
        Profile.objects.create(user=assigned, full_name='Assigned Operator')
        stranger = make_admin('stranger@example.com')
        self.widget.assignees.add(assigned)
        from django.test import Client
        client = Client()
        client.force_login(assigned)
        self.poll(client)
        call = self.ring().json()['call']
        self.expire(call)
        self.call_status(call)
        self.assertEqual([m.to for m in mail.outbox], [['assigned@example.com']])
        self.assertNotIn(stranger.email, str([m.to for m in mail.outbox]))

    def test_mail_failure_does_not_break_the_call(self):
        self.poll()
        call = self.ring().json()['call']
        with mock.patch('dashboard.emails.EmailMultiAlternatives.send', side_effect=OSError('smtp down')):
            with self.assertLogs('dashboard.live', level='ERROR'):
                response = self.visitor.post(f'/dashboard/live/call/{call}/cancel')
        self.assertEqual(response.json()['status'], 'cancelled')

    def test_scheduler_job_ends_abandoned_calls(self):
        self.poll()
        call = self.ring().json()['call']
        self.expire(call)
        reminders.expire_live_calls()
        self.assertEqual(CommunicationSession.objects.get(uuid=call).status,
                         CommunicationSession.STATUS_MISSED)
        self.assertEqual(len(mail.outbox), 1)

    def test_background_sending_waits_for_the_commit(self):
        self.poll()
        call = self.ring().json()['call']
        with override_settings(LIVE_CALL_EMAILS_IN_BACKGROUND=True), \
                mock.patch('dashboard.live.threading.Thread') as thread, \
                self.captureOnCommitCallbacks(execute=False) as callbacks:
            self.visitor.post(f'/dashboard/live/call/{call}/cancel')
        thread.assert_not_called()
        self.assertEqual(len(callbacks), 1)
        with mock.patch('dashboard.live.threading.Thread') as thread:
            callbacks[0]()
        thread.return_value.start.assert_called_once()

    def test_call_history(self):
        self.poll()
        answered = self.ring(name='Anna Answered').json()['call']
        self.console.post(f'/dashboard/live/call/{answered}/accept')
        missed = self.ring(name='Mark Missed', contact='mark@example.com').json()['call']
        self.expire(missed)
        other = make_admin('other-board@example.com')
        other_widget = Widget.objects.create(name='other', url='other.example.com',
                                             client_board=other.client_board,
                                             template=WidgetTemplate.objects.first())
        from django.test import Client
        other_client = Client()
        other_client.force_login(other)
        self.poll(other_client)
        self.visitor.post(f'/dashboard/live/widget/{other_widget.uuid}/call',
                          {'name': 'Someone Else', 'email_or_phone': 'x@example.com'})

        page = self.console.get('/dashboard/calls/')
        self.assertEqual(page.status_code, 200)
        html = page.content.decode()
        self.assertIn('Anna Answered', html)
        self.assertIn('Answered</span> by Test User', html)
        self.assertIn('Mark Missed', html)
        self.assertIn('href="mailto:mark@example.com"', html)
        self.assertIn('Missed', html)
        self.assertNotIn('Someone Else', html)
        self.assertIn('href="/dashboard/calls/"', html)  # in the menu

        unanswered = self.console.get('/dashboard/calls/?show=unanswered').content.decode()
        self.assertIn('Mark Missed', unanswered)
        self.assertNotIn('Anna Answered', unanswered)

    def test_call_history_is_for_operators(self):
        response = self.visitor.get('/dashboard/calls/')
        self.assertNotEqual(response.status_code, 200)


class CspReportTests(TestCase):
    """Browsers report what the Content-Security-Policy blocked."""

    def setUp(self):
        from django.core.cache import cache
        cache.clear()

    def post(self, body, content_type='application/csp-report'):
        return self.client.post('/csp-report/', body, content_type=content_type)

    def test_pages_ask_for_reports(self):
        response = self.client.get('/login/')
        policy = response['Content-Security-Policy']
        self.assertIn('report-uri /csp-report/', policy)
        self.assertIn('report-to csp', policy)
        self.assertEqual(response['Reporting-Endpoints'], 'csp="/csp-report/"')

    def test_report_uri_format_is_logged_once(self):
        report = json.dumps({'csp-report': {
            'document-uri': 'https://site.example/r/room?name=Jan#x',
            'effective-directive': 'script-src-elem',
            'blocked-uri': 'https://evil.example/x.js?token=1',
            'source-file': 'https://site.example/static/js/app.js', 'line-number': 12}})
        with self.assertLogs('csp', level='WARNING') as logs:
            self.assertEqual(self.post(report).status_code, 204)
            self.assertEqual(self.post(report).status_code, 204)  # the same again: not logged
            # Something else is.
            self.post(report.replace('script-src-elem', 'img-src'))
        self.assertEqual(len(logs.output), 2)
        self.assertIn("'script-src-elem' blocked 'https://evil.example/x.js' on 'https://site.example/r/room'", logs.output[0])
        self.assertNotIn('Jan', logs.output[0])
        self.assertNotIn('token', logs.output[0])

    def test_reporting_api_format(self):
        body = json.dumps([
            {'type': 'csp-violation', 'body': {'documentURL': 'https://site.example/', 'effectiveDirective': 'style-src-elem', 'blockedURL': 'inline'}},
            {'type': 'deprecation', 'body': {'id': 'x'}},
        ])
        with self.assertLogs('csp', level='WARNING') as logs:
            self.assertEqual(self.post(body, 'application/reports+json').status_code, 204)
        self.assertEqual(len(logs.output), 1)
        self.assertIn("'style-src-elem' blocked 'inline'", logs.output[0])

    def test_bad_requests(self):
        self.assertEqual(self.client.get('/csp-report/').status_code, 405)
        self.assertEqual(self.post('not json').status_code, 400)
        self.assertEqual(self.post(json.dumps({'other': 1})).status_code, 400)
        self.assertEqual(self.post('x' * (17 * 1024)).status_code, 413)

    def test_one_address_cannot_flood_the_log(self):
        import logging
        with mock.patch.object(logging.getLogger('csp'), 'warning') as warning:
            for n in range(80):
                self.post(json.dumps({'csp-report': {'effective-directive': 'img-src', 'blocked-uri': 'https://x.example/%d' % n}}))
        self.assertEqual(warning.call_count, 60)
