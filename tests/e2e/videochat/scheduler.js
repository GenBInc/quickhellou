// Setup future talk (views/scheduler.py): the call footer opens it for the
// same room, the script fills in the time zone, and the form posts back.
// Also "Send invitation" in the call, which must carry the CSRF token.
const puppeteer = require('puppeteer');
const BASE = process.env.BASE || 'https://video.test:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
const args = ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors'];

(async () => {
  const b = await puppeteer.launch({args});
  const errors = [];
  const p = await b.newPage(); await p.setViewport({width: 1280, height: 800});
  await p.emulateTimezone('America/New_York');
  p.on('pageerror', (e) => errors.push(e.message));

  // In a call: the footer button points at this room's scheduler, in a new tab.
  await p.goto(BASE + '/', {waitUntil: 'networkidle0'});
  await Promise.all([p.waitForNavigation(), p.click('.join-button.button--quick-talk')]);
  const room = p.url().split('/r/')[1];
  const button = await p.evaluate(() => { const a = document.querySelector('footer .button--setup-future-talk'); return {shown: !!a && getComputedStyle(a).display !== 'none', href: a && a.getAttribute('href'), target: a && a.target}; });
  check('call footer: "Setup future talk" for this room, in a new tab', button.shown && button.href === '/scheduler/' + room && button.target === '_blank', button);

  // "Send invitation" in the call: the form sends the page's CSRF token, so the
  // server answers about the address (400), not with a refused request (403).
  await sleep(3000); // the form is wired up once the call has joined
  const [invite] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith('/sendinvitation')),
    p.evaluate(() => {
      // Passes the field's own check (type=email), not the server's (no dot in the domain).
      document.querySelector('.send-invitation__email').value = 'guest@invalid';
      const message = document.querySelector('.send-invitation__message-editable');
      if (!message.textContent.trim()) message.textContent = 'Join me';
      document.querySelector('.send-invitation-form').requestSubmit();
    }),
  ]);
  await sleep(300);
  const inviteResult = {status: invite.status(), token: !!invite.request().headers()['x-csrftoken'], body: await invite.text(),
    shown: await p.evaluate(() => { const m = document.querySelector('.send-invitation__result-message'); return {text: m.textContent, error: m.classList.contains('js-error'), visible: !document.querySelector('.send-invitation__result').classList.contains('hidden'), button: document.querySelector('.send-invitation__send-button').disabled}; })};
  const link = await p.evaluate(() => ({origin: location.origin, href: document.querySelector('.send-invitation__message-editable a').getAttribute('href')}));
  check('invitation text links to this server', link.href === link.origin + '/r/' + room, link);
  check('send invitation: CSRF token sent and accepted', inviteResult.token && inviteResult.status === 400 && /valid email/.test(inviteResult.body), inviteResult);
  check('send invitation: a refusal is shown as an error, button usable again', inviteResult.shown.visible && inviteResult.shown.error && /valid email/.test(inviteResult.shown.text) && !inviteResult.shown.button, inviteResult.shown);

  // The form.
  await p.goto(BASE + '/scheduler/' + room, {waitUntil: 'networkidle0'});
  const form = await p.evaluate(() => ({
    tz: document.querySelector('input[name=tz]').value,
    hint: document.querySelector('[data-tz]').textContent,
    min: document.querySelector('input[name=start]').min,
    start: document.querySelector('input[name=start]').value,
    room: document.querySelector('.schedule__room a').href,
    switcher: document.querySelector('select.language-switcher').options.length,
  }));
  check('form: the browser\'s time zone, the next full hour, the room link', form.tz === 'America/New_York' && form.hint === 'America/New_York' && /T\d\d:00$/.test(form.start) && form.start > form.min && form.room.endsWith('/r/' + room) && form.switcher === 4, form);

  // A wrong address comes back with the error and the fields kept.
  await p.type('input[name=email]', 'not-an-address');
  await p.type('textarea[name=topic]', 'Plan Q1');
  await Promise.all([p.waitForNavigation({waitUntil: 'networkidle0'}), p.click('.schedule__button')]);
  const bad = await p.evaluate(() => ({error: (document.querySelector('.schedule__error') || {}).textContent, topic: document.querySelector('textarea[name=topic]').value, tz: document.querySelector('input[name=tz]').value}));
  check('wrong address: the error, the fields kept', bad.error === 'Please enter a valid email address.' && bad.topic === 'Plan Q1' && bad.tz === 'America/New_York', bad);

  // A good one is sent (the test stack has no mail server: "could not be sent" proves the post got through).
  await p.evaluate(() => { document.querySelector('input[name=email]').value = 'guest@example.com'; });
  await Promise.all([p.waitForNavigation({waitUntil: 'networkidle0'}), p.click('.schedule__button')]);
  const sent = await p.evaluate(() => ({failure: (document.querySelector('.schedule__failure') || {}).textContent, sent: !!document.querySelector('.schedule__sent'), errors: document.querySelectorAll('.schedule__error').length}));
  check('valid form: accepted and handed to the mail server', sent.errors === 0 && (sent.sent || /could not be sent/.test(sent.failure || '')), sent);

  // /scheduler alone starts a room of its own.
  await p.goto(BASE + '/scheduler', {waitUntil: 'networkidle0'});
  check('/scheduler starts a new room', /\/scheduler\/[0-9]{9}$/.test(p.url()), p.url());

  check('no page errors', errors.length === 0, errors);
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  await b.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
