// Connection notices: going offline during a call shows it, the call comes
// back by itself when the network does, and says so.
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
    return p;
  };
  const notice = (p) => p.evaluate(() => { const n = document.querySelector('.call-notice'); return n && !n.hidden ? n.textContent.trim() : ''; });
  const notices = [];
  const watchNotices = (p) => p.evaluate(() => {
    window.__notices = [];
    const n = document.querySelector('.call-notice');
    new MutationObserver(() => { if (!n.hidden && n.textContent.trim()) window.__notices.push(n.textContent.trim()); })
      .observe(n, {childList: true, subtree: true, characterData: true, attributes: true});
  });

  const a = await page(b, 'A');
  await a.goto(BASE + '/', {waitUntil: 'networkidle0'});
  await Promise.all([a.waitForNavigation(), a.click('.join-button.button--quick-talk')]);
  await a.waitForFunction(() => { const v = document.querySelector('.local-video'); return v.srcObject && v.videoWidth > 0; }, {timeout: 15000});
  await sleep(1500);
  await a.evaluate(() => { const t = document.querySelector('.invite-waiting-button--thanks'); if (t) t.click(); });
  const link = a.url().split('?')[0];

  const gctx = await b.createBrowserContext();
  const g = await page(gctx, 'G');
  await g.goto(link, {waitUntil: 'networkidle0'});
  await g.waitForSelector('.prejoin__name-input', {timeout: 10000});
  await g.focus('.prejoin__name-input');
  await g.keyboard.press('Enter');
  await g.waitForFunction(() => [...document.querySelectorAll('.remote-video')].some((v) => v.videoWidth > 0), {timeout: 20000}).catch(() => {});
  await sleep(2000);
  await watchNotices(g);

  // G loses the network.
  await g.setOfflineMode(true);
  await g.waitForFunction(() => window.__notices.some((t) => /offline|Reconnecting/.test(t)), {timeout: 20000}).catch(() => {});
  const offlineText = await notice(g);
  check('offline: G is told', /You are offline|Connection lost\. Reconnecting/.test(offlineText), offlineText);
  await g.screenshot({path: '/out/connection-1-offline.png'});
  await sleep(4000);

  // Back online: LiveKit reconnects and says so; the call goes on.
  await g.setOfflineMode(false);
  await g.waitForFunction(() => window.__notices.includes('Reconnected'), {timeout: 30000})
    .then(() => check('online again: "Reconnected"', true), async () => check('online again: "Reconnected"', false, await g.evaluate(() => window.__notices)));
  await sleep(3500);
  check('notices are gone afterwards', (await notice(g)) === '', await notice(g));
  const moving = await g.evaluate(() => new Promise((resolve) => {
    const v = [...document.querySelectorAll('.remote-video')].find((x) => x.videoWidth > 0);
    if (!v) return resolve({none: true});
    const t0 = v.currentTime; setTimeout(() => resolve({advanced: +(v.currentTime - t0).toFixed(2)}), 1500);
  }));
  check('G sees A move again', moving.advanced > 1, moving);
  console.log('notices seen:', JSON.stringify(await g.evaluate(() => [...new Set(window.__notices)])));

  check('no page errors', errors.length === 0, errors.slice(0, 5));
  await b.close();
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
})().catch((e) => { console.log('CRASH', e); process.exit(2); });
