from django.test import TestCase

from accounts.models import Profile, User
from dashboard.models import (
    ClientBoard,
    Communication,
    CommunicationSession,
    Widget,
)


def make_board_user(email: str) -> User:
    board = ClientBoard.objects.create()
    user = User.objects.create_user(email, password='pw')
    user.client_board = board
    user.is_admin = True
    user.save()
    Profile.objects.create(user=user, full_name='Test User')
    return user


def make_session(board: ClientBoard) -> CommunicationSession:
    widget = Widget.objects.create(name='w', url='https://example.com', client_board=board)
    communication = Communication.objects.create(
        client_board=board, widget=widget, caller_name='caller',
        datetime='2030-01-01T10:00:00Z')
    return CommunicationSession.objects.create(communication=communication)


class AnonymousApiTests(TestCase):
    """Anonymous visitors only reach the endpoints the public widget needs."""

    def setUp(self):
        self.owner = make_board_user('owner@example.com')
        self.session = make_session(self.owner.client_board)
        self.widget = self.session.communication.widget

    def test_cannot_list_users(self):
        self.assertEqual(self.client.get('/api/users/').status_code, 403)

    def test_cannot_delete_user(self):
        response = self.client.delete(f'/api/users/{self.owner.id}/')
        self.assertIn(response.status_code, (403, 405))
        self.assertTrue(User.objects.filter(id=self.owner.id).exists())

    def test_cannot_delete_widget(self):
        response = self.client.delete(f'/api/widgets/{self.widget.id}/')
        self.assertIn(response.status_code, (403, 405))
        self.assertTrue(Widget.objects.filter(id=self.widget.id).exists())

    def test_cannot_list_pending_sessions(self):
        self.assertEqual(
            self.client.get('/api/com_sessions/pending/1').status_code, 403)

    def test_cannot_change_session_status(self):
        response = self.client.get(
            f'/api/com_sessions/status/{self.session.id}/{CommunicationSession.STATUS_ACCEPTED}')
        self.assertEqual(response.status_code, 403)

    def test_cannot_read_appointments(self):
        self.assertEqual(self.client.get('/api/appointments/').status_code, 403)

    def test_widget_endpoints_stay_public(self):
        self.assertEqual(self.client.get('/api/settings/').status_code, 200)
        self.assertEqual(
            self.client.get(f'/api/widgets/{self.widget.id}/').status_code, 200)
        self.assertEqual(
            self.client.get(f'/api/users/{self.owner.id}/').status_code, 200)

    def test_visitor_can_rate_session(self):
        response = self.client.get(f'/api/com_sessions/rate/{self.session.id}/4')
        self.assertEqual(response.status_code, 200)
        self.session.refresh_from_db()
        self.assertEqual(self.session.rate, 4)

    def test_rate_out_of_range_is_rejected(self):
        response = self.client.get(f'/api/com_sessions/rate/{self.session.id}/99')
        self.assertEqual(response.status_code, 400)


class TenantIsolationApiTests(TestCase):
    """A logged in user only sees their own client board's records."""

    def setUp(self):
        self.alice = make_board_user('alice@example.com')
        self.bob = make_board_user('bob@example.com')
        self.bob_session = make_session(self.bob.client_board)
        self.client.force_login(self.alice)

    def test_user_list_is_scoped(self):
        ids = [u['id'] for u in self.client.get('/api/users/?format=json').json()]
        self.assertEqual(ids, [self.alice.id])

    def test_other_board_appointment_is_hidden(self):
        communication = self.bob_session.communication
        response = self.client.get(f'/api/appointments/{communication.id}/')
        self.assertEqual(response.status_code, 404)

    def test_other_board_session_status_cannot_change(self):
        response = self.client.get(
            f'/api/com_sessions/status/{self.bob_session.id}/{CommunicationSession.STATUS_ACCEPTED}')
        self.assertEqual(response.status_code, 404)

    def test_pending_sessions_are_scoped(self):
        own = make_session(self.alice.client_board)
        ids = [s['id'] for s in self.client.get('/api/com_sessions/pending/1').json()]
        self.assertEqual(ids, [own.id])

    def test_cannot_create_call_on_other_board_widget(self):
        response = self.client.post('/api/appointments/', {
            'caller_name': 'x', 'caller_id': self.alice.id,
            'widget_uuid': str(self.bob_session.communication.widget.uuid)})
        self.assertEqual(response.status_code, 400)

    def test_rejecting_session_closes_communication(self):
        own = make_session(self.alice.client_board)
        response = self.client.get(
            f'/api/com_sessions/status/{own.id}/{CommunicationSession.STATUS_REJECTED}')
        self.assertEqual(response.status_code, 200)
        own.communication.refresh_from_db()
        self.assertEqual(own.communication.status, Communication.STATUS_CLOSED)
