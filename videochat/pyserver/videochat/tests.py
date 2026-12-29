import base64
import hashlib
import hmac
import json
import pickle
import uuid
from unittest import mock

import fakeredis
from django.conf import settings
from django.test import Client, TestCase, override_settings

from videochat.views import livekit, main


class RedisTestCase(TestCase):
    """Runs each test against an in-memory Redis."""

    def setUp(self):
        # Browsers always send these; the views read both.
        self.client = Client(HTTP_HOST='localhost:8080', HTTP_USER_AGENT='Mozilla/5.0 test')
        patcher = mock.patch.object(main, 'redis_client', fakeredis.FakeRedis())
        patcher.start()
        self.addCleanup(patcher.stop)

    def join(self, room_id='room1', query=''):
        response = self.client.post(f'/join/{room_id}{query}')
        self.assertEqual(response.status_code, 200)
        return json.loads(response.content)


class SignallingHostTests(RedisTestCase):
    """The collider and ICE server hosts can't be changed from the URL."""

    def test_wshpp_is_ignored_on_join(self):
        params = self.join(query='?wshpp=evil.example:443')['params']
        self.assertNotIn('evil.example', params['wss_url'])
        self.assertNotIn('evil.example', params['wss_post_url'])
        self.assertIn(settings.WSS_HOST_PORT_PAIRS[0], params['wss_url'])

    def test_wshpp_is_ignored_for_collider_posts(self):
        params = self.join()['params']
        with mock.patch.object(main, '_post_to_collider') as post:
            self.client.post('/leave/room1/%s?wshpp=evil.example:443&ct=%s'
                             % (params['client_id'], params['client_token']))
        self.assertTrue(post.called)
        for call in post.call_args_list:
            self.assertNotIn('evil.example', call.args[0])

    def test_ts_is_ignored(self):
        params = self.join(query='?ts=https://evil.example')['params']
        self.assertNotIn('evil.example', params['ice_server_url'])

    def test_ts_and_wshpp_are_ignored_by_video_settings_api(self):
        response = self.client.post(
            '/api/video-settings/room1?wshpp=evil.example:443&ts=https://evil.example')
        self.assertNotIn(b'evil.example', response.content)


class JoinTests(RedisTestCase):

    def test_client_id_is_random_uuid4(self):
        client_id = self.join()['params']['client_id']
        self.assertEqual(uuid.UUID(client_id).version, 4)

    def test_client_ids_differ(self):
        first = self.join()['params']['client_id']
        second = self.join()['params']['client_id']
        self.assertNotEqual(first, second)

    def test_room_is_full_after_max_occupancy(self):
        for _ in range(settings.MESH_MAX_PARTICIPANTS):
            self.assertEqual(self.join()['result'], 'SUCCESS')
        self.assertEqual(self.join()['result'], settings.RESPONSE_ROOM_FULL)

    def test_overlong_room_id_is_refused(self):
        result = self.join(room_id='a' * (main.MAX_ROOM_ID_LENGTH + 1))
        self.assertEqual(result['result'], settings.RESPONSE_INVALID_REQUEST)
        self.assertEqual(main.redis_client.keys('*'), [])


class PageTests(RedisTestCase):

    def test_scheduler_starts_a_room(self):
        response = self.client.get('/scheduler')
        self.assertEqual(response.status_code, 302)
        self.assertRegex(response['Location'], r'^/scheduler/[0-9]{9}$')

    def test_room_page_renders(self):
        self.assertEqual(self.client.get('/r/room1').status_code, 200)

    def test_home_lists_whats_new(self):
        page = self.client.get('/').content.decode()
        self.assertIn("What's new", page)
        self.assertIn('Steadier connections', page)

    @override_settings(VIDEOCHAT_SFU=False)
    def test_home_lists_features_with_the_room_limit(self):
        page = self.client.get('/').content.decode()
        for title in ('One click to start', 'Screen sharing', 'Website widget',
                      'Appointment booking', 'Team console'):
            self.assertIn(title, page)
        self.assertIn('Up to 8 people in one room', page)

    def test_full_page_renders(self):
        with self.settings(VIDEOCHAT_SFU=False):
            response = self.client.get('/full')
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, 'this room is full')
        self.assertContains(response, 'up to 8 people')

    @override_settings(QH_VERSION='9.8.7')
    def test_footers_show_the_version(self):
        self.assertIn('Version 9.8.7', self.client.get('/').content.decode())
        self.assertIn('v9.8.7', self.client.get('/r/room1').content.decode())

    def test_version_comes_from_the_version_file(self):
        import os
        import tempfile
        from unittest import mock
        from qhv2.settings import _read_version
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, 'VERSION')
            with open(path, 'w') as f:
                f.write('3.1.4\n')
            with mock.patch.dict(os.environ, {'QH_VERSION_FILE': path}):
                self.assertEqual(_read_version(), '3.1.4')

    @override_settings(VIDEOCHAT_SFU=False)
    def test_home_lists_sfu_features_only_with_the_sfu(self):
        # Names, mute icons and group calls exist only in SFU calls.
        page = self.client.get('/').content.decode()
        self.assertNotIn('Group calls for up to', page)
        self.assertNotIn('Names on video tiles', page)
        with self.settings(VIDEOCHAT_SFU=True, SFU_MAX_PARTICIPANTS=30, LIVEKIT_API_KEY='k',
                           LIVEKIT_API_SECRET='s' * 32, LIVEKIT_URL='wss://x/rtc'):
            page = self.client.get('/').content.decode()
            self.assertIn('Group calls for up to 30 people', page)
            self.assertIn('Names on video tiles', page)


class LanguageTests(RedisTestCase):
    """Pages come in the browser's language or the one picked in the switcher."""

    def test_english_by_default(self):
        page = self.client.get('/').content.decode()
        self.assertIn('<html lang="en"', page)
        self.assertIn('Start a Video Chat', page)

    def test_browser_language(self):
        for header, lang, text in (('pl-PL,pl;q=0.9,en;q=0.8', 'pl', 'Rozpocznij czat wideo'),
                                   ('de-DE,de;q=0.9', 'de', 'Videochat starten'),
                                   ('es-ES,es;q=0.9', 'es', 'Iniciar un videochat')):
            page = self.client.get('/', HTTP_ACCEPT_LANGUAGE=header).content.decode()
            self.assertIn('<html lang="%s"' % lang, page)
            self.assertIn(text, page)

    def test_unknown_language_falls_back_to_english(self):
        page = self.client.get('/', HTTP_ACCEPT_LANGUAGE='fr-FR,fr;q=0.9').content.decode()
        self.assertIn('<html lang="en"', page)

    def test_the_cookie_wins_over_the_browser(self):
        self.client.cookies['django_language'] = 'de'
        page = self.client.get('/r/room1', HTTP_ACCEPT_LANGUAGE='pl').content.decode()
        self.assertIn('<html lang="de"', page)
        self.assertIn('Jetzt beitreten', page)
        self.assertIn('class="language-switcher', page)

    @override_settings(VIDEOCHAT_SFU=False)
    def test_placeholders_are_filled(self):
        page = self.client.get('/full', HTTP_ACCEPT_LANGUAGE='pl').content.decode()
        self.assertIn('najwyżej 8 osób', page)

    def test_invitation_email_in_the_senders_language(self):
        env = {'EMAIL_HOST': 'smtp.test', 'EMAIL_PORT': '25', 'EMAIL_USE_SSL': 'False',
               'EMAIL_HOST_USER': '', 'SUPPORT_EMAIL': 'no-reply@example.com'}
        with mock.patch.dict('os.environ', env), mock.patch.object(main.smtplib, 'SMTP') as smtp:
            response = self.client.post('/sendinvitation', {
                'email': 'guest@example.com', 'message': 'Hallo', 'subject': 'Quick Hellou - Invitation',
            }, HTTP_ACCEPT_LANGUAGE='de')
        self.assertEqual(response.content.decode(), 'Die Einladung wurde gesendet.')
        sent = smtp.return_value.sendmail.call_args[0][2]
        from email import message_from_string
        from email.header import decode_header, make_header
        mail = message_from_string(sent)
        self.assertEqual(str(make_header(decode_header(mail['Subject']))), 'Quick Hellou - Einladung')
        self.assertEqual(mail['Content-Language'], 'de')

    def test_invitation_errors_are_translated(self):
        response = self.client.post('/sendinvitation', {'email': 'nope', 'message': 'x'},
                                    HTTP_ACCEPT_LANGUAGE='es')
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.content.decode(), 'Escribe una dirección de correo válida.')

    def test_catalogs_are_compiled_and_complete(self):
        # Every string translated, and the .mo matches the .po (scripts/i18n.sh).
        import ast
        import gettext
        import os
        import re
        for lang in ('pl', 'de', 'es'):
            base = os.path.join(settings.BASE_DIR, 'locale', lang, 'LC_MESSAGES', 'django')
            po = open(base + '.po', encoding='utf-8').read()
            self.assertNotIn('#, fuzzy', po, lang)
            entries = {}
            for block in po.split('\n\n'):
                parts = re.split(r'^(msgctxt|msgid|msgstr) ', block, flags=re.M)
                fields = dict(zip(parts[1::2], parts[2::2]))
                if 'msgid' in fields:
                    text = lambda v: ''.join(ast.literal_eval(line) for line in v.split('\n') if line.startswith('"'))
                    entries[text(fields.get('msgctxt', '')), text(fields['msgid'])] = text(fields['msgstr'])
            entries.pop(('', ''), None)
            self.assertEqual([k for k, v in entries.items() if not v], [], lang + ': untranslated')
            with open(base + '.mo', 'rb') as f:
                compiled = gettext.GNUTranslations(f)
            stale = [(context, k) for (context, k), v in entries.items()
                     if (compiled.pgettext(context, k) if context else compiled.gettext(k)) != v]
            self.assertEqual(stale, [], lang + ': run scripts/i18n.sh compile')



class SchedulerTests(RedisTestCase):
    """Setup future talk: an email with the room link, the time and an .ics."""

    ENV = {'EMAIL_HOST': 'smtp.test', 'EMAIL_PORT': '25', 'EMAIL_USE_SSL': 'False',
           'EMAIL_HOST_USER': '', 'SUPPORT_EMAIL': 'no-reply@example.com'}

    def future(self, days=3):
        import datetime
        return (datetime.datetime.now() + datetime.timedelta(days=days)).strftime('%Y-%m-%dT10:30')

    def send(self, **fields):
        data = {'email': 'guest@example.com', 'start': self.future(), 'tz': 'Europe/Warsaw', 'topic': 'Plan Q1'}
        data.update(fields)
        with mock.patch.dict('os.environ', self.ENV), mock.patch.object(main.smtplib, 'SMTP') as smtp:
            response = self.client.post('/scheduler/123456789', data, **self.extra)
        sent = smtp.return_value.sendmail.call_args
        return response, (sent[0][2] if sent else None)

    extra = {}

    def test_form_page(self):
        page = self.client.get('/scheduler/123456789').content.decode()
        self.assertIn('name="start"', page)
        self.assertIn('name="csrfmiddlewaretoken"', page)
        self.assertIn('https://localhost:8080/r/123456789', page.replace('http://', 'https://'))
        self.assertIn('noindex', page)

    def test_invitation_has_the_link_time_and_calendar_file(self):
        from email import message_from_string
        response, sent = self.send()
        self.assertEqual(response.status_code, 200)
        self.assertContains(response, 'Invitation sent to <strong>guest@example.com</strong>')
        mail = message_from_string(sent)
        parts = {part.get_content_type(): part for part in mail.walk()}
        text = parts['text/plain'].get_payload(decode=True).decode()
        self.assertIn('/r/123456789', text)
        self.assertIn('10:30', text)
        self.assertIn('Europe/Warsaw', text)
        self.assertIn('Plan Q1', text)
        ics = parts['text/calendar'].get_payload(decode=True).decode()
        self.assertIn('BEGIN:VEVENT', ics)
        # 10:30 in Warsaw (winter or summer time) is 08:30 or 09:30 UTC.
        self.assertRegex(ics, r'DTSTART:\d{8}T0[89]3000Z')
        self.assertIn('/r/123456789', ics)
        self.assertEqual(parts['text/calendar'].get_filename(), 'invite.ics')

    def test_invitation_in_the_senders_language(self):
        from email import message_from_string
        from email.header import decode_header, make_header
        self.extra = {'HTTP_ACCEPT_LANGUAGE': 'pl'}
        response, sent = self.send()
        self.assertContains(response, 'Zaproszenie wysłane')
        mail = message_from_string(sent)
        self.assertEqual(str(make_header(decode_header(mail['Subject']))), 'Quick Hellou - zaproszenie na rozmowę')
        self.assertEqual(mail['Content-Language'], 'pl')

    def test_bad_input_shows_the_form_again(self):
        for fields, error in (({'email': 'nope'}, 'Please enter a valid email address.'),
                              ({'start': ''}, 'Please enter event date and time.'),
                              ({'start': '2020-01-01T10:00'}, 'Please pick a time in the future.'),
                              ({'start': self.future(days=400)}, 'Please pick a time within a year.'),
                              ({'topic': 'x' * 1001}, 'The topic is too long.')):
            response, sent = self.send(**fields)
            self.assertEqual(response.status_code, 400, fields)
            self.assertContains(response, error, status_code=400)
            self.assertIsNone(sent)

    def test_unknown_time_zone_is_utc(self):
        from email import message_from_string
        response, sent = self.send(tz='Mars/Olympus')
        self.assertEqual(response.status_code, 200)
        ics = [p for p in message_from_string(sent).walk() if p.get_content_type() == 'text/calendar'][0]
        self.assertRegex(ics.get_payload(decode=True).decode(), r'DTSTART:\d{8}T103000Z')

    def test_shares_the_invitation_limits(self):
        for _ in range(5):
            self.assertEqual(self.send()[0].status_code, 200)
        response, sent = self.send()
        self.assertEqual(response.status_code, 429)
        self.assertIsNone(sent)

    def test_mail_server_failure_is_reported(self):
        with mock.patch.dict('os.environ', self.ENV), \
                mock.patch.object(main.smtplib, 'SMTP', side_effect=OSError('down')):
            response = self.client.post('/scheduler/123456789', {
                'email': 'guest@example.com', 'start': self.future(), 'tz': 'UTC'})
        self.assertContains(response, 'could not be sent', status_code=502)

    def test_calendar_lines_are_folded_and_escaped(self):
        import datetime
        from videochat.views import scheduler
        start = datetime.datetime(2027, 1, 5, 9, 0, tzinfo=datetime.timezone.utc)
        ics = scheduler.calendar_file(start, 'https://x.test/r/1', 'Call; with, people', 'line1\n' + 'ż' * 60, 'x.test')
        for line in ics.split('\r\n'):
            self.assertLessEqual(len(line.encode('utf-8')), 75, line)
        self.assertIn('SUMMARY:Call\\; with\\, people', ics)


class SeoTests(RedisTestCase):
    """Search engines and link previews: canonical links, robots, sitemap."""

    @override_settings(SITE_URL='https://qhellou.example')
    def test_canonical_and_previews(self):
        page = self.client.get('/contact?utm=x').content.decode()
        self.assertIn('<link rel="canonical" href="https://qhellou.example/contact">', page)
        self.assertIn('<meta property="og:url" content="https://qhellou.example/contact">', page)
        self.assertIn('content="https://qhellou.example/static/images/og-image', page)
        self.assertNotIn('name="robots"', page)

    def test_rooms_are_not_indexed(self):
        page = self.client.get('/r/room1').content.decode()
        self.assertIn('<meta name="robots" content="noindex">', page)
        self.assertIn('Join my video call on Quick Hellou', page)

    @override_settings(SITE_URL='https://qhellou.example')
    def test_robots_and_sitemap(self):
        robots = self.client.get('/robots.txt').content.decode()
        self.assertIn('Disallow: /r/', robots)
        self.assertIn('Sitemap: https://qhellou.example/sitemap.xml', robots)
        sitemap = self.client.get('/sitemap.xml')
        self.assertEqual(sitemap['Content-Type'], 'application/xml; charset=utf-8')
        self.assertIn('<loc>https://qhellou.example/</loc>', sitemap.content.decode())
        self.assertNotIn('/r/', sitemap.content.decode())

    def test_home_has_one_h1(self):
        self.assertEqual(self.client.get('/').content.decode().count('<h1'), 1)


class InvitationCsrfTests(RedisTestCase):

    def test_invitations_need_the_pages_token(self):
        client = Client(enforce_csrf_checks=True, HTTP_HOST='localhost:8080', HTTP_USER_AGENT='Mozilla/5.0 test')
        response = client.post('/sendinvitation', {'email': 'a@example.com', 'message': 'x'})
        self.assertEqual(response.status_code, 403)
        page = client.get('/r/room1').content.decode()
        import re
        token = re.search(r'<meta name="csrf-token" content="([^"]+)">', page).group(1)
        env = {'EMAIL_HOST': 'smtp.test', 'EMAIL_PORT': '25', 'EMAIL_USE_SSL': 'False',
               'EMAIL_HOST_USER': '', 'SUPPORT_EMAIL': 'no-reply@example.com'}
        with mock.patch.dict('os.environ', env), mock.patch.object(main.smtplib, 'SMTP'):
            response = client.post('/sendinvitation', {'email': 'a@example.com', 'message': 'x'},
                                   HTTP_X_CSRFTOKEN=token)
        self.assertEqual(response.status_code, 200)


class SchedulerHostTests(RedisTestCase):

    @override_settings(SITE_URL='https://qhellou.example')
    def test_links_use_the_site_address_not_the_host_header(self):
        client = Client(HTTP_HOST='evil.example', HTTP_USER_AGENT='Mozilla/5.0 test')
        page = client.get('/scheduler/123456789').content.decode()
        self.assertIn('https://qhellou.example/r/123456789', page)
        self.assertNotIn('evil.example', page)


def google_says(**result):
    """A fake siteverify reply for qhv2.recaptcha (urlopen)."""
    import io
    body = io.BytesIO(json.dumps(result).encode())
    response = mock.MagicMock()
    response.__enter__.return_value = body
    return mock.patch('qhv2.recaptcha.urllib.request.urlopen', return_value=response)


@override_settings(RECAPTCHA_SITE_KEY='site-key', RECAPTCHA_SECRET_KEY='secret-key', RECAPTCHA_MIN_SCORE=0.5)
class RecaptchaTests(RedisTestCase):
    """reCAPTCHA v3 on "Send invitation" and the scheduler (qhv2/recaptcha.py)."""

    ENV = SchedulerTests.ENV
    future = SchedulerTests.future
    send = SchedulerTests.send
    extra = {}

    def invite(self, token='t'):
        env = dict(self.ENV)
        with mock.patch.dict('os.environ', env), mock.patch.object(main.smtplib, 'SMTP') as smtp:
            response = self.client.post('/sendinvitation', {'email': 'a@example.com', 'message': 'x',
                                                            'recaptcha_token': token})
        return response, smtp.return_value.sendmail.called

    def test_invitations_from_people_go_out(self):
        with google_says(success=True, action='invitation', score=0.9):
            response, sent = self.invite()
        self.assertEqual(response.status_code, 200)
        self.assertTrue(sent)

    def test_invitations_from_bots_are_refused(self):
        for result, token in (({'success': True, 'action': 'invitation', 'score': 0.2}, 't'),
                              ({'success': True, 'action': 'schedule', 'score': 0.9}, 't'),
                              ({'success': True, 'action': 'invitation', 'score': 0.9}, '')):
            with google_says(**result):
                response, sent = self.invite(token)
            self.assertEqual(response.status_code, 403, result)
            self.assertFalse(sent)
            self.assertIn('not a robot', response.content.decode())

    def test_the_log_says_why_there_is_no_token(self):
        with self.assertLogs('qhv2.recaptcha', 'WARNING') as logs:
            response, sent = self.invite('error:script not loaded\nforged line')
        self.assertEqual(response.status_code, 403)
        self.assertFalse(sent)
        self.assertIn('browser: script not loaded?forged line; site key site-key', logs.output[0])
        self.assertNotIn('\n', logs.output[0])

    def test_google_down_lets_people_through(self):
        import urllib.error
        with mock.patch('qhv2.recaptcha.urllib.request.urlopen', side_effect=urllib.error.URLError('down')):
            response, sent = self.invite()
        self.assertTrue(sent)

    def test_scheduler_is_checked(self):
        with google_says(success=True, action='schedule', score=0.1):
            response, sent = self.send(recaptcha_token='t')
        self.assertEqual(response.status_code, 403)
        self.assertIsNone(sent)
        self.assertIn('not a robot', response.content.decode())
        self.assertIn('Plan Q1', response.content.decode())
        with google_says(success=True, action='schedule', score=0.9):
            response, sent = self.send(recaptcha_token='t')
        self.assertIsNotNone(sent)

    def test_pages_carry_the_key_and_the_notice(self):
        page = self.client.get('/scheduler/123456789').content.decode()
        self.assertIn('<meta name="recaptcha-site-key" content="site-key">', page)
        self.assertIn('data-recaptcha-action="schedule"', page)
        self.assertIn('class="recaptcha-notice"', page)
        self.assertIn('class="recaptcha-notice"', self.client.get('/r/room1').content.decode())

    def test_policy_allows_google_only_when_on(self):
        from qhv2.security_headers import build_policy
        self.assertIn('https://www.gstatic.com/recaptcha/', build_policy())
        self.assertIn('frame-src https://www.google.com/recaptcha/', build_policy())
        with override_settings(RECAPTCHA_SITE_KEY=''):
            self.assertNotIn('recaptcha', build_policy())
            self.assertIn("frame-src 'none'", build_policy())
            self.assertNotIn('recaptcha-site-key', self.client.get('/scheduler/123456789').content.decode())


class CorsTests(RedisTestCase):

    def test_other_origins_get_no_cors_headers(self):
        response = self.client.post(
            '/join/room1', HTTP_ORIGIN='https://evil.example')
        self.assertNotIn('Access-Control-Allow-Origin', response)


class ClientIpTests(TestCase):
    """The visitor's IP is read from X-Forwarded-For only behind our proxy."""

    def ip(self, remote_addr, forwarded=None):
        from django.test import RequestFactory
        from videochat.views.security import client_ip
        extra = {'REMOTE_ADDR': remote_addr}
        if forwarded is not None:
            extra['HTTP_X_FORWARDED_FOR'] = forwarded
        return client_ip(RequestFactory().get('/', **extra))

    def test_direct_visitor(self):
        self.assertEqual(self.ip('203.0.113.7'), '203.0.113.7')

    def test_direct_visitor_cannot_spoof(self):
        self.assertEqual(self.ip('203.0.113.7', '198.51.100.1'), '203.0.113.7')

    def test_behind_apache_via_docker_gateway(self):
        self.assertEqual(self.ip('192.170.0.1', '203.0.113.7'), '203.0.113.7')

    def test_forged_left_hops_are_ignored(self):
        # The visitor sent "1.2.3.4" themselves; Apache appended their real IP.
        self.assertEqual(self.ip('192.170.0.1', '1.2.3.4, 203.0.113.7'), '203.0.113.7')

    def test_internal_call_without_header(self):
        self.assertEqual(self.ip('192.170.0.12'), '192.170.0.12')


class JoinRateLimitTests(RedisTestCase):

    def test_joins_are_limited_per_visitor(self):
        with mock.patch.object(main, 'JOIN_RATE_LIMIT', 3):
            for i in range(3):
                result = self.join(room_id=f'room{i}', query='')
                self.assertEqual(result['result'], 'SUCCESS')
            self.assertEqual(self.join(room_id='room9')['result'], main.RESPONSE_RATE_LIMITED)

    def test_visitors_behind_apache_have_separate_limits(self):
        with mock.patch.object(main, 'JOIN_RATE_LIMIT', 1):
            for visitor in ('203.0.113.7', '203.0.113.8'):
                response = self.client.post(
                    '/join/room1', REMOTE_ADDR='192.170.0.1', HTTP_X_FORWARDED_FOR=visitor)
                self.assertEqual(json.loads(response.content)['result'], 'SUCCESS')


class ClientTokenTests(RedisTestCase):
    """Room calls need the token /join handed to that client: every participant
    knows the others' client ids, so an id alone must not be enough."""

    def setUp(self):
        super().setUp()
        patcher = mock.patch.object(main, '_post_to_collider')
        self.collider_post = patcher.start()
        self.addCleanup(patcher.stop)
        self.a = self.join()['params']
        self.b = self.join()['params']

    def room(self):
        return main.load_room(main.get_redis_key_for_room('localhost:8080', 'room1'))

    def test_join_returns_a_token(self):
        self.assertTrue(self.a['client_token'])
        self.assertNotEqual(self.a['client_token'], self.b['client_token'])

    def test_leave_needs_the_clients_own_token(self):
        url = '/leave/room1/' + self.a['client_id']
        for query in ('', '?ct=', '?ct=' + self.b['client_token']):
            response = self.client.post(url + query)
            self.assertEqual(response.status_code, 403, query)
            self.assertTrue(self.room().has_client(self.a['client_id']))

        response = self.client.post(url + '?ct=' + self.a['client_token'])
        self.assertEqual(response.status_code, 200)
        self.assertFalse(self.room().has_client(self.a['client_id']))

    def test_message_consume_and_sessionmessage_need_the_token(self):
        a = self.a['client_id']
        session = self.room().get_session_by_client_id(a)
        for url in ('/message/room1/' + a,
                    '/sessionmessage/room1/%s/%s' % (session.id, a),
                    '/consume/room1/%s/%s' % (session.id, a)):
            response = self.client.post(url + '?ct=' + self.b['client_token'],
                                        data='{"type":"candidate"}', content_type='text/plain')
            self.assertEqual(response.status_code, 403, url)
            response = self.client.post(url + '?ct=' + self.a['client_token'],
                                        data='{"type":"candidate"}', content_type='text/plain')
            self.assertEqual(response.status_code, 200, url)

    def test_collider_calls_carry_tokens(self):
        a = self.a['client_id']
        session = self.room().get_session_by_client_id(a)
        self.collider_post.return_value = mock.Mock(status_code=200)
        self.client.post('/leave/room1/%s?ct=%s' % (a, self.a['client_token']))
        urls = [call.args[0] for call in self.collider_post.call_args_list]
        self.assertTrue(any('session-update/room1' in u and 'ct=' in u for u in urls), urls)


SFU_SETTINGS = dict(
    VIDEOCHAT_SFU=True, LIVEKIT_URL='wss://qhellou.example',
    LIVEKIT_API_KEY='qhkey', LIVEKIT_API_SECRET='s' * 64,
    LIVEKIT_TOKEN_TTL=600, SFU_MAX_PARTICIPANTS=30)


def _b64decode(part):
    return base64.urlsafe_b64decode(part + '=' * (-len(part) % 4))


def decode_livekit_token(token, secret):
    """Claims of a LiveKit token, after checking its HS256 signature."""
    header, payload, signature = token.split('.')
    expected = hmac.new(secret.encode(), ('%s.%s' % (header, payload)).encode(),
                        hashlib.sha256).digest()
    if not hmac.compare_digest(expected, _b64decode(signature)):
        raise ValueError('bad signature')
    assert json.loads(_b64decode(header)) == {'alg': 'HS256', 'typ': 'JWT'}
    return json.loads(_b64decode(payload))


@override_settings(**SFU_SETTINGS)
class LiveKitTokenTests(TestCase):

    def test_token_grants_one_room_to_one_identity(self):
        claims = decode_livekit_token(
            livekit.access_token('room1', 'client-a', now=1000), 's' * 64)
        self.assertEqual(claims['iss'], 'qhkey')
        self.assertEqual(claims['sub'], 'client-a')
        self.assertEqual((claims['nbf'], claims['exp']), (1000, 1600))
        self.assertEqual(claims['video'], {
            'roomJoin': True, 'room': 'room1', 'canPublish': True,
            'canSubscribe': True, 'canPublishData': True,
            'canUpdateOwnMetadata': True})
        self.assertNotIn('roomAdmin', claims['video'])
        self.assertNotIn('roomCreate', claims['video'])

    def test_token_is_signed_with_the_secret(self):
        token = livekit.access_token('room1', 'client-a')
        with self.assertRaises(ValueError):
            decode_livekit_token(token, 'another-secret')

    def test_matches_the_official_sdk(self):
        try:
            import jwt
            from livekit import api
        except ImportError:
            self.skipTest('livekit-api not installed')
        token = livekit.access_token('room1', 'client-a', name='Ann')
        claims = jwt.decode(token, 's' * 64, algorithms=['HS256'])
        sdk = jwt.decode(api.AccessToken('qhkey', 's' * 64)
                         .with_identity('client-a').with_name('Ann')
                         .with_grants(api.VideoGrants(room_join=True, room='room1',
                                                      can_publish=True, can_subscribe=True,
                                                      can_publish_data=True,
                                                      can_update_own_metadata=True))
                         .to_jwt(), 's' * 64, algorithms=['HS256'])
        for claims_ in (claims, sdk):
            claims_.pop('nbf'), claims_.pop('exp')
        self.assertEqual(claims, sdk)

    def test_names_are_cleaned(self):
        self.assertEqual(livekit.clean_name('  Ann   Smith \n'), 'Ann Smith')
        self.assertEqual(livekit.clean_name('Zo\u00eb \u202eevil\u0000'), 'Zo\u00eb evil')
        self.assertEqual(livekit.clean_name('x' * 100), 'x' * livekit.MAX_NAME_LENGTH)
        self.assertEqual(livekit.clean_name(None), '')
        self.assertEqual(livekit.clean_name('\u200b \t'), '')

    def test_needs_room_and_identity(self):
        for room_id, identity in (('', 'a'), ('room1', ''), (None, 'a')):
            with self.assertRaises(ValueError):
                livekit.access_token(room_id, identity)

    @override_settings(LIVEKIT_API_SECRET='')
    def test_off_without_keys(self):
        self.assertFalse(livekit.is_enabled())
        self.assertEqual(livekit.room_parameters('room1', 'a'), {})


class SfuJoinTests(RedisTestCase):

    def test_mesh_join_has_no_livekit_params(self):
        params = self.join()['params']
        self.assertNotIn('livekit_token', params)
        self.assertNotIn('livekit_url', params)

    @override_settings(**SFU_SETTINGS)
    def test_join_returns_a_token_for_this_room_and_client(self):
        params = self.join(room_id='room7')['params']
        self.assertEqual(params['livekit_url'], 'wss://qhellou.example')
        claims = decode_livekit_token(params['livekit_token'], 's' * 64)
        self.assertEqual(claims['sub'], params['client_id'])
        self.assertEqual(claims['video']['room'], 'room7')

    @override_settings(**SFU_SETTINGS)
    def test_join_puts_the_display_name_in_the_token(self):
        response = self.client.post('/join/room7?name=%20Ann%E2%80%AE%20B%20')
        claims = decode_livekit_token(
            json.loads(response.content)['params']['livekit_token'], 's' * 64)
        self.assertEqual(claims['name'], 'Ann B')
        self.assertNotIn('guest_name', json.loads(response.content)['params'])

    def join_name(self, query=''):
        params = json.loads(self.client.post('/join/room7' + query).content)['params']
        return decode_livekit_token(params['livekit_token'], 's' * 64).get('name'), params.get('guest_name')

    @override_settings(**SFU_SETTINGS)
    def test_guests_without_a_name_are_numbered_per_room(self):
        self.assertEqual(self.join_name(), ('Guest 1', 'Guest 1'))
        self.assertEqual(self.join_name('?name=Ann'), ('Ann', None))
        self.assertEqual(self.join_name('?name=%20'), ('Guest 2', 'Guest 2'))
        # A rejoin sends the number it got: it keeps it, no new one is used.
        self.assertEqual(self.join_name('?name=Guest%202'), ('Guest 2', None))
        self.assertEqual(self.join_name(), ('Guest 3', 'Guest 3'))
        # Another room counts from 1.
        params = json.loads(self.client.post('/join/room8').content)['params']
        self.assertEqual(params['guest_name'], 'Guest 1')

    @override_settings(**SFU_SETTINGS)
    def test_guest_number_expires_with_rooms(self):
        self.join_name()
        key = [k for k in main.redis_client.keys('guests:*')][0]
        self.assertGreater(main.redis_client.ttl(key), 0)

    @override_settings(**SFU_SETTINGS)
    def test_sfu_join_stores_no_room(self):
        # LiveKit keeps the participants and enforces room.max_participants;
        # a room here would only go stale when a tab closes without /leave.
        for _ in range(3):
            params = self.join()['params']
            self.assertEqual(params['sessions'], [])
        # Only the guest counter ("Guest 1", "Guest 2"), which expires.
        # Guest numbers and host controls (views/host.py) expire with the room.
        kept = [k for k in main.redis_client.keys('*room*') if k.split(b':')[0] in (b'guests', b'host', b'ips')]
        self.assertTrue(all(main.redis_client.ttl(k) > 0 for k in kept), kept)
        self.assertEqual([k for k in main.redis_client.keys('*room*') if k not in kept], [])

    @override_settings(**SFU_SETTINGS)
    def test_a_full_call_from_one_office_fits_the_join_limit(self):
        # One test client = one IP, like 30 people behind one office NAT.
        self.assertGreaterEqual(main.JOIN_RATE_LIMIT, 31)
        for _ in range(30):
            self.assertEqual(self.join()['result'], 'SUCCESS')

    def test_page_params_say_whether_calls_use_the_sfu(self):
        response = self.client.post('/api/video-settings/room1')
        self.assertIs(json.loads(response.content)['sfu'], False)
        with override_settings(**SFU_SETTINGS):
            response = self.client.post('/api/video-settings/room1')
            self.assertIs(json.loads(response.content)['sfu'], True)
            self.assertNotIn(b'livekit_token', response.content)

    @override_settings(**SFU_SETTINGS)
    def test_room_page_has_no_token(self):
        # Only /join (which counts the client in) hands out tokens.
        response = self.client.get('/r/room1')
        self.assertNotIn(b'livekit_token', response.content)


class RoomStorageTests(RedisTestCase):
    """Rooms are stored as JSON, never unpickled."""

    def key(self):
        return main.get_redis_key_for_room('localhost:8080', 'room1')

    def test_room_is_stored_as_json_and_round_trips(self):
        self.join()
        self.join()
        stored = json.loads(main.redis_client.get(self.key()))
        self.assertEqual(stored['v'], 1)
        room = main.load_room(self.key())
        self.assertEqual(room.get_occupancy(), 2)
        self.assertEqual(room.to_dict(), stored)

    def test_pickled_rooms_are_not_unpickled(self):
        main.redis_client.set(self.key(), pickle.dumps(_Exploit()))
        _Exploit.ran = False
        self.assertIsNone(main.load_room(self.key()))
        self.assertFalse(_Exploit.ran)
        # and the room works again after a join
        self.assertEqual(self.join()['result'], 'SUCCESS')


def _mark_exploit_ran():
    _Exploit.ran = True


class _Exploit:
    ran = False

    def __reduce__(self):
        return (_mark_exploit_ran, ())


@override_settings(**SFU_SETTINGS)
class HostControlTests(RedisTestCase):
    """The room's first joiner is its host: lock, admit, remove."""

    def person(self, ip):
        return Client(HTTP_HOST='localhost:8080', HTTP_USER_AGENT='Mozilla/5.0 test', REMOTE_ADDR=ip)

    def join_as(self, client, room='hostroom', secret='', admit='', name=''):
        headers = {}
        if secret:
            headers['HTTP_X_QH_HOST'] = secret
        if admit:
            headers['HTTP_X_QH_ADMIT'] = admit
        query = '?name=' + name if name else ''
        return json.loads(client.post(f'/join/{room}{query}', **headers).content)

    def host_action(self, secret, action='state', room='hostroom', **data):
        return self.client.post(f'/host/{room}', {'action': action, **data}, HTTP_X_QH_HOST=secret)

    def make_host(self):
        joined = self.join_as(self.client)
        self.assertEqual(joined['result'], 'SUCCESS')
        self.assertTrue(joined['params']['is_host'])
        return joined['params']['host_secret']

    def test_first_joiner_is_the_host_and_stays_it(self):
        secret = self.make_host()
        self.assertGreater(len(secret), 20)
        again = self.join_as(self.client, secret=secret)
        self.assertTrue(again['params']['is_host'])
        self.assertNotIn('host_secret', again['params'])  # no new secret
        guest = self.join_as(self.person('10.0.0.2'))
        self.assertFalse(guest['params']['is_host'])
        self.assertNotIn('host_secret', guest['params'])
        self.assertFalse(self.join_as(self.person('10.0.0.2'), secret='guessed')['params']['is_host'])
        # The secret is stored hashed only.
        stored = main.redis_client.get([k for k in main.redis_client.keys('host:*')][0]).decode()
        self.assertNotEqual(stored, secret)

    def test_only_the_host_has_controls(self):
        secret = self.make_host()
        self.assertEqual(self.host_action(secret).status_code, 200)
        self.assertEqual(self.host_action('wrong').status_code, 403)
        self.assertEqual(self.client.post('/host/hostroom', {'action': 'lock'}).status_code, 403)
        self.assertEqual(self.host_action(secret, room='otherroom').status_code, 403)

    def test_locked_room_knock_admit(self):
        secret = self.make_host()
        state = self.host_action(secret, 'lock').json()
        self.assertTrue(state['locked'])
        visitor = self.person('10.0.0.3')
        knocked = self.join_as(visitor, name='Ola')
        self.assertEqual(knocked['result'], 'KNOCK')
        self.assertNotIn('livekit_token', knocked['params'])
        knock = knocked['params']['knock_id']
        self.assertEqual(visitor.post(f'/knock/hostroom/{knock}').json()['state'], 'waiting')
        knocks = self.host_action(secret).json()['knocks']
        self.assertEqual([k['name'] for k in knocks], ['Ola'])
        # The knock id alone is not enough before the host admits it...
        self.assertEqual(self.join_as(visitor, admit=knock)['result'], 'KNOCK')
        self.host_action(secret, 'admit', knock=knock)
        self.assertEqual(visitor.post(f'/knock/hostroom/{knock}').json()['state'], 'admitted')
        # ...nor from another address.
        self.assertEqual(self.join_as(self.person('10.0.0.9'), admit=knock)['result'], 'KNOCK')
        joined = self.join_as(visitor, admit=knock, name='Ola')
        self.assertEqual(joined['result'], 'SUCCESS')
        self.assertIn('livekit_token', joined['params'])
        # Used up.
        self.assertEqual(self.join_as(visitor, admit=knock)['result'], 'KNOCK')
        # The host itself never knocks.
        self.assertEqual(self.join_as(self.client, secret=secret)['result'], 'SUCCESS')

    def test_deny_and_unlock(self):
        secret = self.make_host()
        self.host_action(secret, 'lock')
        visitor = self.person('10.0.0.4')
        knock = self.join_as(visitor)['params']['knock_id']
        self.host_action(secret, 'deny', knock=knock)
        self.assertEqual(visitor.post(f'/knock/hostroom/{knock}').json()['state'], 'denied')
        self.assertEqual(visitor.post(f'/knock/hostroom/{knock}').json()['state'], 'gone')
        self.assertEqual(self.host_action(secret).json()['knocks'], [])
        self.assertFalse(self.host_action(secret, 'unlock').json()['locked'])
        self.assertEqual(self.join_as(visitor)['result'], 'SUCCESS')

    def test_knocks_from_another_address_or_cancelled(self):
        secret = self.make_host()
        self.host_action(secret, 'lock')
        visitor = self.person('10.0.0.5')
        knock = self.join_as(visitor)['params']['knock_id']
        self.assertEqual(self.person('10.0.0.6').post(f'/knock/hostroom/{knock}').json()['state'], 'gone')
        visitor.post(f'/knock/hostroom/{knock}', {'cancel': '1'})
        self.assertEqual(self.host_action(secret).json()['knocks'], [])

    def test_unanswered_knocks_expire(self):
        secret = self.make_host()
        self.host_action(secret, 'lock')
        self.join_as(self.person('10.0.0.7'))
        with mock.patch('videochat.views.host.time') as clock:
            clock.time.return_value = 10 ** 10
            self.assertEqual(self.host_action(secret).json()['knocks'], [])

    def test_remove_disconnects_and_keeps_them_out(self):
        secret = self.make_host()
        visitor = self.person('10.0.0.8')
        joined = self.join_as(visitor)
        identity = joined['params']['client_id']
        with mock.patch.object(livekit, 'remove_participant', return_value=True) as remove:
            state = self.host_action(secret, 'remove', identity=identity).json()
        remove.assert_called_once_with('hostroom', identity)
        self.assertEqual(state['error'], '')
        self.assertFalse(state['locked'])
        # Unlocked room, but they have to knock now; others don't.
        again = self.join_as(visitor)
        self.assertEqual(again['result'], 'KNOCK')
        self.assertEqual(self.join_as(self.person('10.0.0.10'))['result'], 'SUCCESS')
        # Admitting them lifts it.
        self.host_action(secret, 'admit', knock=again['params']['knock_id'])
        self.assertEqual(self.join_as(visitor, admit=again['params']['knock_id'])['result'], 'SUCCESS')
        self.assertEqual(self.join_as(visitor)['result'], 'SUCCESS')

    def test_remove_failure_is_reported(self):
        secret = self.make_host()
        with mock.patch.object(livekit, 'remove_participant', return_value=False):
            self.assertEqual(self.host_action(secret, 'remove', identity='x').json()['error'], 'remove failed')

    def test_knocks_are_rate_limited(self):
        secret = self.make_host()
        self.host_action(secret, 'lock')
        visitor = self.person('10.0.0.11')
        results = [self.join_as(visitor)['result'] for _ in range(12)]
        self.assertEqual(results.count('KNOCK'), 10)
        self.assertIn('RATE_LIMITED', results)

    @override_settings(LIVEKIT_API_URL='https://qhellou.example')
    def test_remove_participant_calls_livekit(self):
        response = mock.Mock(status_code=200, text='{}')
        with mock.patch('videochat.views.livekit.requests.post', return_value=response) as post:
            self.assertTrue(livekit.remove_participant('hostroom', 'abc'))
        url = post.call_args[0][0]
        self.assertEqual(url, 'https://qhellou.example/twirp/livekit.RoomService/RemoveParticipant')
        self.assertEqual(post.call_args[1]['json'], {'room': 'hostroom', 'identity': 'abc'})
        token = post.call_args[1]['headers']['Authorization'].split(' ')[1]
        claims = decode_livekit_token(token, 's' * 64)
        self.assertEqual(claims['video'], {'room': 'hostroom', 'roomAdmin': True})
        self.assertLessEqual(claims['exp'] - claims['nbf'], 60)
        with mock.patch('videochat.views.livekit.requests.post', return_value=mock.Mock(status_code=404, text='')):
            self.assertTrue(livekit.remove_participant('hostroom', 'gone'))
        with mock.patch('videochat.views.livekit.requests.post', return_value=mock.Mock(status_code=401, text='no')):
            self.assertFalse(livekit.remove_participant('hostroom', 'abc'))

    def test_redis_outage_keeps_calls_working(self):
        import redis as redis_module
        with mock.patch.object(main.redis_client, 'set', side_effect=redis_module.RedisError('down')), \
                mock.patch.object(main.redis_client, 'get', side_effect=redis_module.RedisError('down')):
            joined = self.join_as(self.client)
        self.assertEqual(joined['result'], 'SUCCESS')
        self.assertFalse(joined['params']['is_host'])


class CspReportTests(TestCase):
    """Browsers report what the Content-Security-Policy blocked."""

    def setUp(self):
        from django.core.cache import cache
        cache.clear()

    def post(self, body, content_type='application/csp-report'):
        return self.client.post('/csp-report/', body, content_type=content_type)

    def test_pages_ask_for_reports(self):
        response = self.client.get('/')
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
