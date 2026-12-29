// Host controls: the room's first joiner locks the room, lets people in or
// not, and removes someone (who then has to knock to come back).
const puppeteer = require('puppeteer');
const BASE = process.env.BASE || 'https://video.test:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
const args = ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors'];

(async () => {
  const b = await puppeteer.launch({args});
  const errors = [];
  const page = async (ctx, name) => {
    const p = await ctx.newPage(); await p.setViewport({width: 1280, height: 800});
    p.on('pageerror', (e) => errors.push(name + ' ' + e.message));
    p.on('dialog', (d) => d.accept()); // "Remove X from the call?"
    return p;
  };
  const menuItems = (p) => p.evaluate(() => {
    document.querySelector('.button--more').click();
    const items = [...document.querySelectorAll('.call-menu--more .call-menu__item')].filter((i) => !i.hidden).map((i) => i.textContent + (i.getAttribute('aria-checked') === 'true' ? ' [x]' : ''));
    document.querySelector('.button--more').click();
    return items;
  });
  const clickMenu = (p, text) => p.evaluate((text) => {
    document.querySelector('.button--more').click();
    [...document.querySelectorAll('.call-menu--more .call-menu__item')].find((i) => i.textContent === text).click();
  }, text);
  const joinAs = async (name) => {
    const ctx = await b.createBrowserContext();
    const p = await page(ctx, name);
    await p.goto(link, {waitUntil: 'networkidle0'});
    await p.waitForSelector('.prejoin__name-input', {timeout: 10000});
    await p.type('.prejoin__name-input', name);
    await p.keyboard.press('Enter');
    return p;
  };
  const tiles = (p) => p.evaluate(() => [...document.querySelectorAll('.remote-video-label__name')].map((e) => e.textContent));
  const knockCards = (p) => p.evaluate(() => [...document.querySelectorAll('.knock-request')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()));

  // A starts the room: the host.
  const a = await page(b, 'A');
  await a.goto(BASE + '/', {waitUntil: 'networkidle0'});
  await Promise.all([a.waitForNavigation(), a.click('.join-button.button--quick-talk')]);
  await a.waitForFunction(() => { const v = document.querySelector('.local-video'); return v.srcObject && v.videoWidth > 0; }, {timeout: 15000});
  await sleep(1500);
  await a.evaluate(() => { const t = document.querySelector('.invite-waiting-button--thanks'); if (t) t.click(); });
  var link = a.url().split('?')[0];
  check('host has "Lock room" in the menu', (await menuItems(a)).includes('Lock room'), await menuItems(a));

  // G joins the open room: no host controls for G; A can remove G.
  const g = await joinAs('Gosia');
  await a.waitForFunction(() => [...document.querySelectorAll('.remote-video-label__name')].some((e) => e.textContent === 'Gosia'), {timeout: 20000})
    .then(() => check('open room: G joins', true), () => check('open room: G joins', false));
  await sleep(1000);
  check('guest has no "Lock room"', !(await menuItems(g)).includes('Lock room'), await menuItems(g));
  check('host sees Remove on the tile', await a.evaluate(() => !!document.querySelector('.remote-video-wrap .remote-video-remove')));
  check('guest sees no Remove', await g.evaluate(() => !document.querySelector('.remote-video-remove')));

  // A locks the room: H knocks, A admits.
  await clickMenu(a, 'Lock room');
  await sleep(1500);
  check('menu shows the room locked', (await menuItems(a)).includes('Lock room [x]'), await menuItems(a));
  const h = await joinAs('Hania');
  await h.waitForSelector('.knock-screen', {timeout: 10000})
    .then(() => check('locked: H waits for the host', true), () => check('locked: H waits for the host', false));
  check('H is not in the call yet', !(await tiles(a)).includes('Hania'), await tiles(a));
  await a.waitForSelector('.knock-request', {timeout: 10000}).catch(() => {});
  const cards = await knockCards(a);
  check('host sees who knocks', cards.length === 1 && cards[0].startsWith('Hania wants to join'), cards);
  await a.screenshot({path: '/out/host-1-knock.png'});
  await h.screenshot({path: '/out/host-2-waiting.png'});
  await a.evaluate(() => document.querySelector('.knock-request__button--admit').click());
  await h.waitForFunction(() => !document.querySelector('.knock-screen'), {timeout: 15000})
    .then(() => check('admitted: waiting screen goes away', true), () => check('admitted: waiting screen goes away', false));
  await a.waitForFunction(() => [...document.querySelectorAll('.remote-video-label__name')].some((e) => e.textContent === 'Hania'), {timeout: 20000})
    .then(() => check('admitted: H is in the call', true), () => check('admitted: H is in the call', false));

  // K knocks, A denies.
  const k = await joinAs('Kuba');
  await a.waitForFunction(() => [...document.querySelectorAll('.knock-request')].some((c) => c.textContent.includes('Kuba')), {timeout: 10000}).catch(() => {});
  await a.evaluate(() => [...document.querySelectorAll('.knock-request')].find((c) => c.textContent.includes('Kuba')).querySelector('.knock-request__button:not(.knock-request__button--admit)').click());
  await k.waitForFunction(() => /not let in/.test((document.querySelector('.knock-screen') || {}).textContent || ''), {timeout: 10000})
    .then(() => check('denied: K is told', true), () => check('denied: K is told', false));
  await k.screenshot({path: '/out/host-3-denied.png'});
  check('denied: K never joined', !(await tiles(a)).includes('Kuba'), await tiles(a));

  // Unlock, then remove G: G is told, and has to knock to come back.
  await clickMenu(a, 'Lock room');
  await sleep(1500);
  check('unlocked again', (await menuItems(a)).includes('Lock room'), await menuItems(a));
  await a.evaluate(() => {
    const wrap = [...document.querySelectorAll('.remote-video-wrap')].find((w) => (w.querySelector('.remote-video-label__name') || {}).textContent === 'Gosia');
    wrap.querySelector('.remote-video-remove').click();
  });
  await g.waitForFunction(() => /removed you/.test(document.body.innerText), {timeout: 15000})
    .then(() => check('removed: G is told', true), async () => check('removed: G is told', false, await g.evaluate(() => document.body.innerText.slice(0, 300))));
  await a.waitForFunction(() => ![...document.querySelectorAll('.remote-video-label__name')].some((e) => e.textContent === 'Gosia'), {timeout: 15000})
    .then(() => check('removed: G\'s tile is gone', true), () => check('removed: G\'s tile is gone', false));
  await g.waitForFunction(() => { const r = document.querySelector('.rejoin-button'); return r && r.offsetParent !== null; }, {timeout: 10000}).catch(() => {});
  await g.evaluate(() => document.querySelector('.rejoin-button').click());
  await g.waitForSelector('.knock-screen', {timeout: 10000})
    .then(() => check('removed: G has to knock to come back (room unlocked)', true), () => check('removed: G has to knock to come back (room unlocked)', false));
  await g.evaluate(() => document.querySelector('.knock-screen__button').click());
  await sleep(800);
  check('G cancels the knock', await g.evaluate(() => !document.querySelector('.knock-screen')));

  // The host stays the host after a reload.
  await a.reload({waitUntil: 'networkidle0'});
  await a.waitForSelector('.prejoin__name-input, .local-video', {timeout: 10000}).catch(() => {});
  if (await a.$('.prejoin__name-input')) { await a.focus('.prejoin__name-input'); await a.keyboard.press('Enter'); }
  await a.waitForFunction(() => document.querySelector('.mini-video').classList.contains('active') || document.querySelector('.local-video').videoWidth > 0, {timeout: 20000}).catch(() => {});
  await sleep(2500);
  check('host after a reload', (await menuItems(a)).includes('Lock room'), await menuItems(a));
  check('H is not the host', !(await menuItems(h)).includes('Lock room'));

  check('no page errors', errors.length === 0, errors.slice(0, 5));
  await b.close();
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
})().catch((e) => { console.log('CRASH', e); process.exit(2); });
