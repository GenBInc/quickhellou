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

    def test_scheduler_page_renders(self):
        # Used to raise AttributeError: checkIfRedirect got the view, not the request.
        self.assertEqual(self.client.get('/scheduler').status_code, 200)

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
        self.assertEqual([k for k in main.redis_client.keys('*room*') if not k.startswith(b'guests:')], [])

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
