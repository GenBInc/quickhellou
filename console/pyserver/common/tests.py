"""Languages of the console: pages, the widget, emails and the catalogs."""
import ast
import gettext as gnu_gettext
import os
import re

from django.conf import settings
from django.core import mail
from django.core.cache import cache
from django.test import Client, TestCase, override_settings
from django.utils import translation

from dashboard.models import Communication, Widget, WidgetTemplate
from dashboard.tests import BookingTestCase, LiveCallTests, make_admin


def tr(language, text):
    with translation.override(language):
        return translation.gettext(text)


def page_language(response):
    return re.search(r'<html lang="([^"]+)"', response.content.decode()).group(1)


class PageLanguageTests(TestCase):

    def test_browser_language(self):
        response = self.client.get('/login/', HTTP_ACCEPT_LANGUAGE='pl-PL,pl;q=0.9,en;q=0.5')
        self.assertEqual(page_language(response), 'pl')
        self.assertNotEqual(tr('pl', 'Password'), 'Password')
        self.assertContains(response, tr('pl', 'Password'))

    def test_unknown_language_is_english(self):
        response = self.client.get('/login/', HTTP_ACCEPT_LANGUAGE='fr-FR,fr;q=0.9')
        self.assertEqual(page_language(response), 'en')
        self.assertContains(response, 'Password')

    def test_chosen_language_beats_the_browser(self):
        response = self.client.post('/language/', {'language': 'de', 'next': '/login/'},
                                    HTTP_ACCEPT_LANGUAGE='pl')
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response.cookies['django_language'].value, 'de')
        self.assertEqual(response.cookies['django_language']['samesite'], 'Lax')
        response = self.client.get('/login/', HTTP_ACCEPT_LANGUAGE='pl')
        self.assertEqual(page_language(response), 'de')
        self.assertContains(response, 'class="language-form')

    def test_operator_language_is_saved_and_used(self):
        operator = make_admin('lang-op@example.com')
        self.client.force_login(operator)
        self.client.post('/language/', {'language': 'es', 'next': '/dashboard/'})
        operator.profile.refresh_from_db()
        self.assertEqual(operator.profile.language, 'es')
        # On another device, with a Polish browser and no cookie.
        other = Client()
        other.force_login(operator)
        response = other.get('/dashboard/', HTTP_ACCEPT_LANGUAGE='pl', follow=True)
        self.assertEqual(page_language(response), 'es')

    def test_unknown_language_is_not_saved(self):
        operator = make_admin('lang-op2@example.com')
        self.client.force_login(operator)
        self.client.post('/language/', {'language': 'xx', 'next': '/dashboard/'})
        operator.profile.refresh_from_db()
        self.assertEqual(operator.profile.language, '')

    def test_next_must_stay_on_this_site(self):
        response = self.client.post('/language/', {'language': 'de', 'next': 'https://evil.example/'})
        self.assertNotIn('evil.example', response.get('Location', ''))


class WidgetLanguageTests(TestCase):

    def setUp(self):
        cache.clear()
        self.operator = make_admin('widget-op@example.com')
        self.widget = Widget.objects.create(
            name='shop', url='shop.example.com', client_board=self.operator.client_board,
            template=WidgetTemplate.objects.create(name='t'), lang='de')

    def test_widget_speaks_its_language(self):
        response = self.client.get('/dashboard/widget_content/%d' % self.widget.id,
                                   HTTP_ACCEPT_LANGUAGE='pl')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers.get('Content-Language'), 'de')

    def test_widget_can_follow_the_browser(self):
        self.widget.lang = Widget.LANG_AUTO
        self.widget.save()
        response = self.client.get('/dashboard/widget_content/%d' % self.widget.id,
                                   HTTP_ACCEPT_LANGUAGE='es')
        self.assertEqual(response.headers.get('Content-Language'), 'es')


class BookingLanguageTests(BookingTestCase):

    def test_visitor_gets_emails_in_the_language_they_booked_in(self):
        self.widget.lang = Widget.LANG_AUTO
        self.widget.save()
        mail.outbox.clear()
        response = self.client.post('/dashboard/edit_widget_contact_form_view/%d' % self.widget.id, {
            'datetime': '2031-01-15 04:00 AM', 'timezone': 'America/New_York', 'name': 'Visitor',
            'email_address': 'visitor@example.com', 'message': '',
        }, REMOTE_ADDR='203.0.113.1', HTTP_ACCEPT_LANGUAGE='es')
        self.assertEqual(response.status_code, 200)
        appointment = self.appointments().get()
        self.assertEqual(appointment.language, 'es')
        visitor = [m for m in mail.outbox if m.to == ['visitor@example.com']]
        admin = [m for m in mail.outbox if m.to == [settings.ADMIN_EMAIL]]
        self.assertEqual(visitor[0].subject, tr('es', 'QuickHellou - New Appointment'))
        self.assertNotEqual(visitor[0].subject, 'QuickHellou - New Appointment')
        self.assertEqual(visitor[0].extra_headers['Content-Language'], 'es')
        self.assertEqual(admin[0].subject, 'QuickHellou - New Appointment')

    def test_cancel_page_in_the_booking_language(self):
        appointment = Communication.objects.create(
            client_board=self.operator.client_board, widget=self.widget, caller=self.operator,
            caller_name='Visitor', datetime='2031-01-15T09:00:00Z', language='pl')
        response = self.client.get('/dashboard/appointment/cancel/%s' % appointment.uuid,
                                   HTTP_ACCEPT_LANGUAGE='de')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(page_language(response), 'pl')


@override_settings(LIVE_CALL_EMAILS_IN_BACKGROUND=False)
class MissedCallLanguageTests(TestCase):

    setUp = LiveCallTests.setUp
    poll = LiveCallTests.poll
    ring = LiveCallTests.ring
    call_status = LiveCallTests.call_status

    def test_operator_gets_it_in_their_language(self):
        self.operator.profile.language = 'de'
        self.operator.profile.save()
        self.poll()
        call = self.ring(name='Jan').json()['call']
        self.console.post(f'/dashboard/live/call/{call}/decline')
        message = mail.outbox[-1]
        with translation.override('de'):
            subject = translation.gettext('QuickHellou - Missed video call from %(name)s') % {'name': 'Jan'}
        self.assertEqual(message.subject, subject)
        self.assertNotIn('Missed video call', message.subject)


class RobotsTests(TestCase):

    def test_robots_keeps_private_pages_out(self):
        response = self.client.get('/robots.txt')
        self.assertEqual(response['Content-Type'], 'text/plain; charset=utf-8')
        for path in ('/dashboard/', '/api/', '/admin/'):
            self.assertIn('Disallow: ' + path, response.content.decode())


class CatalogTests(TestCase):

    def test_catalogs_are_compiled_and_complete(self):
        # Every string translated, and the .mo matches the .po (scripts/i18n.sh).
        def text(lines):
            return ''.join(ast.literal_eval(line) for line in lines if line.startswith('"'))

        for lang in ('pl', 'de', 'es'):
            base = os.path.join(settings.BASE_DIR, 'locale', lang, 'LC_MESSAGES', 'django')
            po = open(base + '.po', encoding='utf-8').read()
            self.assertNotIn('#, fuzzy', po, lang)
            untranslated, msgids = [], []
            for block in po.split('\n\n'):
                fields, current = {}, None
                for line in block.split('\n'):
                    match = re.match(r'^(msgid|msgid_plural|msgstr(?:\[\d\])?) (".*")$', line)
                    if match:
                        current = match.group(1)
                        fields[current] = [match.group(2)]
                    elif line.startswith('"') and current:
                        fields[current].append(line)
                msgid = text(fields.get('msgid', []))
                if not msgid:
                    continue
                msgids.append(msgid)
                strings = [text(v) for k, v in fields.items() if k.startswith('msgstr')]
                if not strings or not all(strings):
                    untranslated.append(msgid)
            self.assertEqual(untranslated, [], lang + ': untranslated')
            with open(base + '.mo', 'rb') as f:
                catalog = gnu_gettext.GNUTranslations(f)._catalog
            compiled = {key[0] if isinstance(key, tuple) else key for key in catalog}
            self.assertEqual([m for m in msgids if m not in compiled], [], lang + ': .mo out of date')


class AccountEmailTests(TestCase):

    def signup(self, **headers):
        cache.clear()
        return self.client.post('/signup/', {
            'email': 'new-owner@example.com', 'full_name': 'Ada Owner',
            'password': 'a-long-Passw0rd!', 'confirm_password': 'a-long-Passw0rd!',
        }, **headers)

    def test_signup_emails(self):
        self.signup()
        welcome = [m for m in mail.outbox if m.to == ['new-owner@example.com']][0]
        admin = [m for m in mail.outbox if m.to == [settings.ADMIN_EMAIL]][0]
        self.assertEqual(welcome.subject, 'Welcome to QuickHellou!')
        self.assertEqual(admin.subject, 'QuickHellou - New User')
        html = welcome.alternatives[0][0]
        self.assertNotIn('href=""', html)
        self.assertNotRegex(html, r'<a [^>]*></a>')
        self.assertIn('/login/', welcome.body)
        self.assertNotIn('/accounts/login/', welcome.body)
        self.assertNotIn('</p>', welcome.body)
        self.assertIn('Email: new-owner@example.com', admin.body)
        self.assertIn('Ada Owner', admin.body)

    def test_welcome_email_in_the_visitors_language(self):
        self.signup(HTTP_ACCEPT_LANGUAGE='de')
        welcome = [m for m in mail.outbox if m.to == ['new-owner@example.com']][0]
        self.assertEqual(welcome.subject, tr('de', 'Welcome to QuickHellou!'))
        self.assertNotEqual(welcome.subject, 'Welcome to QuickHellou!')

    def test_password_reset_email(self):
        make_admin('forgetful@example.com')
        cache.clear()
        self.client.post('/forgot-password/', {'email': 'forgetful@example.com'})
        message = mail.outbox[-1]
        self.assertIn('/reset-password/', message.body)
        self.assertNotIn('passsword', message.alternatives[0][0])
