import json
import uuid
from unittest import mock

import fakeredis
from django.conf import settings
from django.test import Client, TestCase

from videochat.views import main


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
        with mock.patch.object(main, '_post_to_collider') as post:
            self.client.post('/leave/room1/someclient?wshpp=evil.example:443')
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
        for _ in range(main.MAX_ROOM_OCCUPANCY):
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
