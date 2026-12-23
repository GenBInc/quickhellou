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
