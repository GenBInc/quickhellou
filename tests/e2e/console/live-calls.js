const puppeteer = require('puppeteer');
const CONSOLE = 'https://console.test:8081';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };

(async () => {
  const b = await puppeteer.launch({args: ['--no-sandbox', '--ignore-certificate-errors']});
  const errors = [];
  const watch = (p, name) => {
    p.on('pageerror', (e) => errors.push(name + ' PAGEERROR ' + e.message));
    p.on('console', (m) => {
      if (m.type() !== 'error') return;
      const url = (m.location() && m.location().url) || '';
      if (/Failed to load resource/.test(m.text()) && /\/media\//.test(url)) return; // uploads: none in a fresh database
      errors.push(name + ' console ' + m.text().slice(0, 200) + ' ' + url);
    });
  };

  // Operator signs in and goes Available.
  const opCtx = await b.createBrowserContext();
  const op = await opCtx.newPage(); await op.setViewport({width: 1280, height: 800}); watch(op, 'op');
  await op.goto(CONSOLE + '/login/', {waitUntil: 'networkidle0'});
  await op.type('#login-input', 'op@example.com');
  await op.type('#password-input', 'pw-e2e-123');
  await Promise.all([op.waitForNavigation(), op.click('.login__submit')]);
  check('operator signed in', op.url().includes('/dashboard'), op.url());
  check('switch says Away', (await op.$eval('.live-toggle', (e) => e.textContent.trim())) === 'Away');
  await op.click('.live-toggle');
  await sleep(1500);
  check('switch says Available', (await op.$eval('.live-toggle', (e) => [e.textContent.trim(), e.getAttribute('aria-pressed')].join())) === 'Available,true');

  // Visitor on the customer's site.
  const vCtx = await b.createBrowserContext();
  const v = await vCtx.newPage(); await v.setViewport({width: 1280, height: 800}); watch(v, 'visitor');
  await v.goto('http://shop.test/', {waitUntil: 'networkidle0'});
  await v.waitForSelector('#qh_iframe', {timeout: 10000});
  const frameEl = await v.$('#qh_iframe');
  const f = await frameEl.contentFrame();
  await f.waitForSelector('.widget_base', {visible: true, timeout: 15000});
  check('widget badge shows in the frame', true);
  await f.waitForFunction(() => document.querySelector('.qh-root').classList.contains('qh-live-online'), {timeout: 25000})
    .then(() => check('badge shows operator online', true), () => check('badge shows operator online', false));
  await v.screenshot({path: '/out/1-site.png'});

  // Open the widget: badge -> panel.
  await f.click('.widget_base');
  await sleep(1200);
  console.log('frame class after badge:', await v.$eval('#qh_iframe', (e) => e.className));
  const visible = await f.evaluate(() => [...document.querySelectorAll('button, a, .qh-live-strip')]
    .filter((e) => e.offsetParent !== null).map((e) => (e.className + ' | ' + e.textContent.trim().replace(/\s+/g, ' ')).slice(0, 120)));
  console.log('visible controls:', JSON.stringify(visible, null, 1));
  await v.screenshot({path: '/out/2-open.png'});

  const strip = await f.$('.qh-live-strip');
  const stripShown = strip && await f.evaluate((e) => e.offsetParent !== null, strip);
  if (!stripShown) {
    // The strip is on the schedule panel: open it.
    const sched = await f.evaluateHandle(() => [...document.querySelectorAll('button, a, div')].find((e) => e.offsetParent !== null && /schedule|book|appointment/i.test(e.textContent) && e.children.length < 4));
    if (sched.asElement()) { await sched.asElement().click(); await sleep(1200); }
  }
  check('strip grammar', (await f.$eval('.qh-live-strip', (e) => e.textContent.replace(/\s+/g, ' ').trim())) === 'Anna is online: video call now');
  check('"video call now" strip visible', await f.$eval('.qh-live-strip', (e) => e.offsetParent !== null));
  await v.screenshot({path: '/out/3-strip.png'});
  await f.click('.qh-live-strip');
  await sleep(800);
  check('frame is large for the live panel', (await v.$eval('#qh_iframe', (e) => e.className)).includes('js-expanded--large'));
  check('live panel shows the form', await f.$eval('#qh_l_frame', (e) => e.dataset.stage + ' ' + (e.offsetParent !== null || getComputedStyle(e).display !== 'none')) === 'form true');
  await f.type('.qh-live__stage--form input[name=name]', 'Jan Visitor');
  await f.type('.qh-live__stage--form input[name=email_or_phone]', 'jan@example.com');
  await v.screenshot({path: '/out/4-form.png'});
  await f.click('.qh-live__stage--form button[type=submit]');
  await f.waitForFunction(() => document.querySelector('#qh_l_frame').dataset.stage === 'ringing', {timeout: 8000})
    .then(() => check('visitor sees ringing', true), async () => check('visitor sees ringing', false, await f.$eval('.qh-live__error', (e) => e.textContent)));
  await v.screenshot({path: '/out/5-ringing.png'});
  console.log('cancel style:', await f.$eval('.qh-live__cancel', (e) => { const c = getComputedStyle(e); return [c.boxShadow, c.backgroundColor, c.border].join(' / '); }));

  // Operator gets the call.
  await op.waitForSelector('.live-call', {timeout: 12000}).then(() => check('operator sees the call card', true), () => check('operator sees the call card', false));
  const card = await op.$eval('.live-call', (e) => e.textContent.replace(/\s+/g, ' ')).catch(() => '');
  check('card names the caller and widget', card.includes('Jan Visitor') && card.includes('jan@example.com') && card.includes('Shop'), card);
  check('title flashes', (await op.title()).includes('Incoming call'), await op.title());
  await sleep(600);
  await op.screenshot({path: '/out/6-operator-ringing.png'});

  const newTab = new Promise((resolve) => opCtx.once('targetcreated', resolve));
  await op.click('.live-call__button--accept');
  const target = await Promise.race([newTab, sleep(8000).then(() => null)]);
  check('accept opens a new tab', !!target);
  if (target) {
    await sleep(2500);
    const url = target.url();
    check('new tab goes to the video chat room', /^https:\/\/video\.test:8080\/r\/[\w-]+\?name=/.test(url), url);
  }
  await sleep(800);
  check('card shows "You took the call"', (await op.$eval('.live-call', (e) => e.textContent).catch(() => '')).includes('You took the call'));
  await op.screenshot({path: '/out/7-operator-accepted.png'});

  await f.waitForFunction(() => document.querySelector('#qh_l_frame').dataset.stage === 'accepted', {timeout: 8000})
    .then(() => check('visitor sees accepted', true), () => check('visitor sees accepted', false));
  const vText = await f.$eval('.qh-live__stage--accepted', (e) => e.textContent.replace(/\s+/g, ' ').trim());
  check('visitor sees the operator name', vText.includes('Anna'), vText);
  await v.screenshot({path: '/out/8-visitor-accepted.png'});
  const vTab = new Promise((resolve) => vCtx.once('targetcreated', resolve));
  await f.click('.qh-live__join');
  const vt = await Promise.race([vTab, sleep(5000).then(() => null)]);
  await sleep(1500);
  check('Join opens the room', !!vt && /video\.test:8080\/r\//.test(vt.url()), vt && vt.url());

  // A second visitor calls; the operator declines: the visitor is told the
  // team got their details, and the call is in the history.
  const v2Ctx = await b.createBrowserContext();
  const v2 = await v2Ctx.newPage(); await v2.setViewport({width: 1280, height: 800}); watch(v2, 'visitor2');
  await v2.goto('http://shop.test/', {waitUntil: 'networkidle0'});
  await v2.waitForSelector('#qh_iframe', {timeout: 10000});
  const f2 = await (await v2.$('#qh_iframe')).contentFrame();
  await f2.waitForSelector('.widget_base', {visible: true, timeout: 15000});
  await f2.waitForFunction(() => document.querySelector('.qh-root').classList.contains('qh-live-online'), {timeout: 25000}).catch(() => {});
  await f2.click('.widget_base');
  await sleep(1200);
  const strip2 = await f2.$('.qh-live-strip');
  if (!(strip2 && await f2.evaluate((e) => e.offsetParent !== null, strip2))) {
    const sched = await f2.evaluateHandle(() => [...document.querySelectorAll('button, a, div')].find((e) => e.offsetParent !== null && /schedule|book|appointment/i.test(e.textContent) && e.children.length < 4));
    if (sched.asElement()) { await sched.asElement().click(); await sleep(1200); }
  }
  await f2.click('.qh-live-strip');
  await sleep(800);
  await f2.type('.qh-live__stage--form input[name=name]', 'Ola Second');
  await f2.type('.qh-live__stage--form input[name=email_or_phone]', '600 100 200');
  await f2.click('.qh-live__stage--form button[type=submit]');
  await op.bringToFront();
  await op.waitForFunction(() => [...document.querySelectorAll('.live-call')].some((c) => c.textContent.includes('Ola Second') && c.querySelector('.live-call__button--decline')), {timeout: 12000})
    .then(() => check('operator sees the second call', true), () => check('operator sees the second call', false));
  await op.evaluate(() => [...document.querySelectorAll('.live-call')].find((c) => c.textContent.includes('Ola Second')).querySelector('.live-call__button--decline').click());
  await f2.waitForFunction(() => document.querySelector('#qh_l_frame').dataset.stage === 'ended', {timeout: 10000})
    .then(() => check('declined: visitor sees the end', true), () => check('declined: visitor sees the end', false));
  const ended = await f2.$eval('.qh-live__stage--ended', (e) => e.innerText.replace(/\s+/g, ' ').trim());
  check('declined: visitor is told the team will get back to them', ended.includes('we will get back to you at 600 100 200') && !ended.includes('Book a time and we will call you'), ended);
  check('declined: booking still offered', await f2.$eval('.qh-live__book', (e) => e.offsetParent !== null));
  await v2.screenshot({path: '/out/9-visitor-declined.png'});

  await op.goto(CONSOLE + '/dashboard/calls/', {waitUntil: 'networkidle0'});
  const history = await op.$$eval('.call-history__row', (rows) => rows.map((r) => r.innerText.replace(/\s+/g, ' ').trim()));
  check('history lists both calls, newest first', history.length === 2 && history[0].includes('Ola Second') && history[0].includes('Declined') && history[1].includes('Jan Visitor') && history[1].includes('Answered by Anna Operator'), history);
  check('history menu item is active', await op.$eval('.aside__navi-item--activated', (e) => e.textContent.trim()) === 'Calls');
  const stats = await op.$$eval('.call-stats__number', (e) => e.map((n) => n.textContent.trim()));
  check('history counts the week', stats.join() === '2,1,1', stats);
  await op.goto(CONSOLE + '/dashboard/calls/?show=unanswered', {waitUntil: 'networkidle0'});
  const unanswered = await op.$$eval('.call-history__row', (rows) => rows.map((r) => r.innerText));
  check('"Not answered" shows only the declined call', unanswered.length === 1 && unanswered[0].includes('Ola Second'), unanswered);
  await op.screenshot({path: '/out/10-call-history.png', fullPage: true});

  // Operator goes Away: the badge dot goes off (status is cached for 5 s, polled every 20 s).
  await op.goto(CONSOLE + '/dashboard/', {waitUntil: 'networkidle0'});
  await sleep(1000);
  await op.click('.live-toggle');
  await sleep(1000);
  check('switch back to Away', (await op.$eval('.live-toggle', (e) => e.textContent.trim())) === 'Away');

  const unexpected = errors.filter((e) => !/video\.test|ERR_NAME_NOT_RESOLVED|favicon|File not found/.test(e));
  check('no page errors', unexpected.length === 0, unexpected.slice(0, 8));
  await b.close();
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
})().catch((e) => { console.log('CRASH', e); process.exit(1); });
