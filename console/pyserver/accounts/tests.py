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
        self.user.is_admin = True
        self.user.save()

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


class VisitorLoginTests(TestCase):
    """Widget visitors are User rows but must never get a console session."""

    def setUp(self):
        self.visitor = User.objects.create(email='visitor@example.com')
        self.visitor.set_password('visitor-pass')
        self.visitor.save()

    def test_visitor_cannot_log_in(self):
        self.client.post('/login/', {
            'username': 'visitor@example.com', 'password': 'visitor-pass'})
        self.assertNotIn('_auth_user_id', self.client.session)

    @override_settings(EMAIL_BACKEND='django.core.mail.backends.locmem.EmailBackend')
    def test_visitor_gets_no_reset_link(self):
        self.client.post('/forgot-password/', {'email': 'visitor@example.com'})
        self.assertEqual(len(mail.outbox), 0)


class LoginTests(TestCase):

    def setUp(self):
        self.operator = User.objects.create_user('op@example.com', password='pw')
        self.operator.is_admin = True
        self.operator.save()

    def login(self, **extra):
        return self.client.post('/login/', {
            'username': 'op@example.com', 'password': 'pw', **extra})

    def test_operator_can_log_in(self):
        response = self.login()
        self.assertRedirects(response, '/dashboard/', fetch_redirect_response=False)

    def test_email_is_case_insensitive(self):
        response = self.client.post('/login/', {
            'username': 'OP@example.com', 'password': 'pw'})
        self.assertEqual(response.status_code, 302)

    def test_unknown_email_does_not_crash(self):
        response = self.client.post('/login/', {
            'username': 'nobody@example.com', 'password': 'pw'})
        self.assertEqual(response.status_code, 200)

    def test_local_next_is_followed(self):
        response = self.login(next='/dashboard/widgets/')
        self.assertRedirects(response, '/dashboard/widgets/', fetch_redirect_response=False)

    def test_external_next_is_ignored(self):
        response = self.login(next='https://evil.example/phish')
        self.assertRedirects(response, '/dashboard/', fetch_redirect_response=False)

    def test_login_requires_csrf_token(self):
        from django.test import Client
        response = Client(enforce_csrf_checks=True).post('/login/', {
            'username': 'op@example.com', 'password': 'pw'})
        self.assertEqual(response.status_code, 403)


PNG_BYTES = (b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01'
             b'\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\rIDATx\x9cc\xf8\x0f'
             b'\x00\x00\x01\x01\x00\x05\x18\xd8N\x00\x00\x00\x00IEND\xaeB`\x82')


class ThumbnailUploadTests(TestCase):

    def setUp(self):
        import tempfile
        from accounts.models import Profile
        self.media = tempfile.mkdtemp()
        self.override = override_settings(MEDIA_ROOT=self.media)
        self.override.enable()
        self.user = User.objects.create_user('op@example.com', password='pw')
        self.user.is_admin = True
        self.user.save()
        self.profile = Profile.objects.create(user=self.user, full_name='Op Erator')
        other = User.objects.create_user('other@example.com', password='pw')
        self.other_profile = Profile.objects.create(user=other, full_name='Other User')

    def tearDown(self):
        import shutil
        self.override.disable()
        shutil.rmtree(self.media, ignore_errors=True)

    def upload(self, profile_id, name, content):
        from django.core.files.uploadedfile import SimpleUploadedFile
        return self.client.post(f'/upload_thumbnail/{profile_id}/', {
            'thumbnail': SimpleUploadedFile(name, content)})

    def test_anonymous_upload_is_refused(self):
        response = self.upload(self.profile.id, 'a.png', PNG_BYTES)
        self.assertEqual(response.status_code, 302)
        self.assertIn('/login', response['Location'])
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.thumbnail.name, 'images/user.svg')

    def test_cannot_upload_to_other_profile(self):
        self.client.force_login(self.user)
        response = self.upload(self.other_profile.id, 'a.png', PNG_BYTES)
        self.assertEqual(response.status_code, 404)

    def test_svg_is_rejected(self):
        self.client.force_login(self.user)
        self.upload(self.profile.id, 'x.svg', b'<svg onload="alert(1)"/>')
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.thumbnail.name, 'images/user.svg')

    def test_html_renamed_as_png_is_rejected(self):
        self.client.force_login(self.user)
        self.upload(self.profile.id, 'x.png', b'<html><script>alert(1)</script>')
        self.profile.refresh_from_db()
        self.assertEqual(self.profile.thumbnail.name, 'images/user.svg')

    def test_png_is_accepted(self):
        self.client.force_login(self.user)
        self.upload(self.profile.id, 'me.png', PNG_BYTES)
        self.profile.refresh_from_db()
        self.assertTrue(self.profile.thumbnail.name.startswith('users/images/me'))
