// Rejoin after hanging up: the self view (mini video) keeps moving and the
// camera is opened once, with and without background blur.
const puppeteer = require('puppeteer');
const BASE = process.env.BASE || 'https://video.test:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
const args = ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-webgl'];

// Counts getUserMedia calls and keeps the tracks they returned.
const instrument = () => {
  window.__gum = 0;
  window.__gumTracks = [];
  const orig = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    window.__gum++;
    const s = await orig(c);
    window.__gumTracks.push(...s.getTracks());
    return s;
  };
};

// Frames the mini video painted in |ms|, plus what it plays.
const miniState = (p, ms = 2000) => p.evaluate((ms) => new Promise((resolve) => {
  const v = document.querySelector('.mini-video');
  let frames = 0;
  const t0 = v.currentTime;
  const tick = () => { frames++; if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(tick); };
  if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(tick);
  setTimeout(() => {
    const s = v.srcObject;
    const vt = s && s.getVideoTracks()[0];
    resolve({
      frames, advanced: +(v.currentTime - t0).toFixed(2), paused: v.paused,
      active: v.classList.contains('active'),
      track: vt ? vt.readyState + (vt.muted ? '/muted' : '') : 'none',
      gum: window.__gum,
      liveCameras: window.__gumTracks.filter((t) => t.kind === 'video' && t.readyState === 'live').length,
      liveMics: window.__gumTracks.filter((t) => t.kind === 'audio' && t.readyState === 'live').length,
    });
  }, ms);
}), ms);

const hangupAndRejoin = async (a, g) => {
  await a.mouse.move(400, 300);
  await a.evaluate(() => document.querySelector('.button--hangup').click());
  await a.waitForFunction(() => { const b = document.querySelector('.rejoin-button'); return b && b.offsetParent !== null; }, {timeout: 10000});
  await sleep(800);
  await a.evaluate(() => document.querySelector('.rejoin-button').click());
  await a.waitForFunction(() => document.querySelector('.mini-video').classList.contains('active'), {timeout: 20000}).catch(() => {});
  await sleep(2500);
};

(async () => {
  const b = await puppeteer.launch({args});
  const errors = [];
  const page = async (ctx, name) => {
    const p = await ctx.newPage(); await p.setViewport({width: 1280, height: 800});
    await p.evaluateOnNewDocument(instrument);
    p.on('pageerror', (e) => errors.push(name + ' ' + e.message));
    p.on('console', (m) => { if (/blur|mediapipe|processor|error/i.test(m.text())) console.log(`  [${name}] ${m.text().slice(0, 250)}`); });
    return p;
  };
  const a = await page(b, 'A');
  await a.goto(BASE + '/', {waitUntil: 'networkidle0'});
  await Promise.all([a.waitForNavigation(), a.click('.join-button.button--quick-talk')]);
  const link = a.url();
  await sleep(2000);
  await a.evaluate(() => { const t = document.querySelector('.invite-waiting-button--thanks'); if (t) t.click(); });

  const gctx = await b.createBrowserContext();
  const g = await page(gctx, 'G');
  await g.goto(link, {waitUntil: 'networkidle0'});
  await g.waitForSelector('.prejoin__name-input', {timeout: 10000});
  await g.focus('.prejoin__name-input');
  await g.keyboard.press('Enter'); // no name
  await a.waitForFunction(() => document.querySelector('.mini-video').classList.contains('active'), {timeout: 20000}).catch(() => {});
  await sleep(2500);

  const labels = (p) => p.evaluate(() => ({
    remote: [...document.querySelectorAll('.remote-video-label__name')].map((e) => e.textContent),
    own: (document.querySelector('.video-layout-bar__name') || {}).textContent,
  }));
  await g.waitForFunction(() => document.querySelectorAll('.remote-video-label__name').length > 0, {timeout: 10000}).catch(() => {});
  let la = await labels(a), lg = await labels(g);
  check('guests: A is Guest 1, G is Guest 2 (both see the same)', la.remote.includes('Guest 2') && lg.remote.includes('Guest 1'), {la, lg});
  check('guests: own name button shows the number', /Guest 1/.test(la.own || '') && /Guest 2/.test(lg.own || ''), {la, lg});

  let s = await miniState(a);
  check('first join: self view moves', s.active && s.frames > 10 && s.advanced > 1, s);
  const firstGum = s.gum;

  for (let round = 1; round <= 2; round++) {
    await hangupAndRejoin(a, g);
    s = await miniState(a);
    check(`rejoin ${round}: self view moves`, s.active && s.frames > 10 && s.advanced > 1 && !s.paused, s);
    check(`rejoin ${round}: camera not opened again`, s.gum === firstGum, s);
    check(`rejoin ${round}: one live camera and one live microphone`, s.liveCameras === 1 && s.liveMics === 1, s);
  }
  await sleep(1500);
  lg = await labels(g);
  check('guests: A keeps Guest 1 after rejoining', lg.remote.includes('Guest 1') && !lg.remote.some((n) => /Guest [3-9]/.test(n)), lg);
  check('G still sees A after the rejoins', await g.evaluate(() => [...document.querySelectorAll('.remote-video')].some((v) => v.videoWidth > 0)));

  // With background blur on.
  await a.mouse.move(400, 300);
  console.log('controls:', JSON.stringify(await a.evaluate(() => ({more: document.querySelectorAll('.button--more').length, blurItems: document.querySelectorAll('.call-menu__item--blur').length, menus: [...document.querySelectorAll('.call-menu')].map((m) => m.hidden), moreVisible: [...document.querySelectorAll('.button--more')].map((b) => b.offsetParent !== null)}))));
  await a.evaluate(() => document.querySelector('.button--more').click());
  await sleep(300);
  await a.evaluate(() => document.querySelector('.call-menu__item--blur').click());
  for (const wait of [300, 5000]) {
    await sleep(wait);
    console.log('blur item after', wait, JSON.stringify(await a.evaluate(() => { const i = document.querySelector('.call-menu__item--blur'); const v = document.querySelector('.mini-video'); const t = v.srcObject && v.srcObject.getVideoTracks()[0]; return {hidden: i.hidden, disabled: i.disabled, checked: i.getAttribute('aria-checked'), notices: [...document.querySelectorAll('.call-notice')].filter((n) => !n.hidden).map((n) => n.textContent), miniLabel: t && t.label, localLabel: (() => { const l = document.querySelector('.local-video'); const lt = l.srcObject && l.srcObject.getVideoTracks()[0]; return lt && lt.label; })()}; })));
  }
  await a.waitForFunction(() => { const v = document.querySelector('.mini-video'); const t = v.srcObject && v.srcObject.getVideoTracks()[0]; return t && t.readyState === 'live' && !window.__gumTracks.includes(t) && v.videoWidth > 0; }, {timeout: 180000, polling: 500})
    .then(() => check('blur: self view shows the blurred copy', true), () => check('blur: self view shows the blurred copy', false));
  await sleep(2000);
  s = await miniState(a);
  check('blur: self view moves', s.frames > 1 && s.advanced > 1, s);
  await hangupAndRejoin(a, g);
  await sleep(3000);
  s = await miniState(a);
  const blurredAgain = await a.evaluate(() => { const v = document.querySelector('.mini-video'); const t = v.srcObject && v.srcObject.getVideoTracks()[0]; return !!t && !window.__gumTracks.includes(t); });
  check('blur rejoin: self view moves', s.active && s.frames > 1 && s.advanced > 1, s);
  check('blur rejoin: still blurred', blurredAgain);
  check('blur rejoin: camera not opened again, one live camera', s.gum === firstGum && s.liveCameras === 1, s);
  await a.screenshot({path: '/out/rejoin2-blur.png'});

  check('no page errors', errors.length === 0, errors.slice(0, 5));
  await b.close();
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
})().catch((e) => { console.log('CRASH', e); process.exit(1); });
