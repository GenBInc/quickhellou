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
        response = self.client.get(f'/dashboard/users/delete/{self.bob.id}/')
        self.assertEqual(response.status_code, 404)
        self.bob.refresh_from_db()
        self.assertTrue(self.bob.is_active)

    def test_cannot_deactivate_other_board_user(self):
        response = self.client.get(f'/dashboard/users/deactivate/{self.bob.id}/')
        self.assertEqual(response.status_code, 404)

    def test_cannot_open_other_board_widget(self):
        response = self.client.get(f'/dashboard/widgets/edit/{self.bob_widget.id}/')
        self.assertEqual(response.status_code, 404)

    def test_cannot_delete_other_board_widget(self):
        response = self.client.get(f'/dashboard/widgets/delete/{self.bob_widget.id}/')
        self.assertEqual(response.status_code, 404)
        self.bob_widget.refresh_from_db()
        self.assertTrue(self.bob_widget.active)

    def test_cannot_open_other_board_appointment(self):
        response = self.client.get(
            f'/dashboard/appointment/edit/{self.bob_appointment.id}')
        self.assertEqual(response.status_code, 404)

    def test_cannot_delete_other_board_appointment(self):
        response = self.client.get(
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
