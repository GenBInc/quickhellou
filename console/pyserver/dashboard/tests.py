from unittest import mock

from django.test import TestCase

from accounts.models import Profile, User
from dashboard.models import (
    ClientBoard,
    Communication,
    Widget,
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

    # The embed script is read from the built client bundle, which is mounted
    # into the container; it isn't what this test is about.
    @mock.patch('dashboard.views.create_widget_embed_script', return_value='')
    def test_own_widget_still_opens(self, _embed_script):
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
