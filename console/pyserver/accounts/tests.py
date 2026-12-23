import re

from django.core import mail
from django.test import TestCase, override_settings

from accounts.models import User
from accounts.views import user_token_params


@override_settings(EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend')
class PasswordResetTokenTests(TestCase):
    """Password reset links must carry a valid, single-use token."""

    def setUp(self):
        self.user = User.objects.create_user(
            'owner@example.com', password='old-password')

    def reset_link_path(self) -> str:
        self.client.post('/forgot-password/', {'email': self.user.email})
        self.assertEqual(len(mail.outbox), 1)
        match = re.search(r'/reset-password/[^/\s"]+/[^/\s"]+/', mail.outbox[0].body)
        self.assertIsNotNone(match, mail.outbox[0].body)
        return match.group(0)

    def post_new_password(self, path: str, password: str = 'new-password'):
        return self.client.post(path, {
            'new_password': password, 'repeat_new_password': password})

    def test_id_only_url_no_longer_exists(self):
        response = self.post_new_password(f'/reset-password/{self.user.id}/')
        self.assertEqual(response.status_code, 404)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('old-password'))

    def test_emailed_link_resets_password_once(self):
        path = self.reset_link_path()
        self.post_new_password(path)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('new-password'))

        # The token is bound to the old password hash, so it can't be reused.
        self.post_new_password(path, 'third-password')
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('new-password'))

    def test_forged_token_is_rejected(self):
        uidb64 = user_token_params(self.user)['uidb64']
        response = self.post_new_password(
            f'/reset-password/{uidb64}/abc-0123456789abcdef/')
        self.assertRedirects(response, '/forgot-password/',
                             fetch_redirect_response=False)
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('old-password'))

    def test_token_of_one_user_does_not_work_for_another(self):
        other = User.objects.create_user('other@example.com', password='x')
        token = user_token_params(other)['token']
        uidb64 = user_token_params(self.user)['uidb64']
        self.post_new_password(f'/reset-password/{uidb64}/{token}/')
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('old-password'))


class ActivationTokenTests(TestCase):
    """Activation links must carry a valid token and work only once."""

    def setUp(self):
        self.user = User.objects.create_user(
            'editor@example.com', password='initial')

    def activate(self, path: str, password: str = 'chosen-password'):
        return self.client.post(path, {
            'new_password': password, 'repeat_new_password': password})

    def test_id_only_url_no_longer_exists(self):
        response = self.activate(f'/activate/{self.user.id}/')
        self.assertEqual(response.status_code, 404)

    def test_valid_link_activates_once(self):
        params = user_token_params(self.user)
        path = f"/activate/{params['uidb64']}/{params['token']}/"
        self.activate(path)
        self.user.refresh_from_db()
        self.assertTrue(self.user.is_password_set)
        self.assertTrue(self.user.check_password('chosen-password'))

        self.activate(path, 'attacker-password')
        self.user.refresh_from_db()
        self.assertTrue(self.user.check_password('chosen-password'))

    def test_forged_token_is_rejected(self):
        uidb64 = user_token_params(self.user)['uidb64']
        self.activate(f'/activate/{uidb64}/abc-0123456789abcdef/')
        self.user.refresh_from_db()
        self.assertFalse(self.user.is_password_set)
        self.assertTrue(self.user.check_password('initial'))
