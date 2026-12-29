// Phone-style interruptions: the browser pauses the self view, or Android
// ends the camera track. The preview must move again, and others must keep
// receiving live video.
const puppeteer = require('puppeteer');
const BASE = process.env.BASE || 'https://video.test:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
const args = ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors'];

const moving = (p, sel) => p.evaluate((sel) => new Promise((resolve) => {
  const v = document.querySelector(sel);
  const t0 = v.currentTime;
  setTimeout(() => { const t = v.srcObject && v.srcObject.getVideoTracks()[0]; resolve({advanced: +(v.currentTime - t0).toFixed(2), paused: v.paused, track: t ? t.readyState + (t.enabled ? '' : ':off') : 'none', w: v.videoWidth}); }, 1500);
}), sel);

(async () => {
  const b = await puppeteer.launch({args});
  const errors = [];
  const page = async (ctx, name) => {
    const p = await ctx.newPage(); await p.setViewport({width: 1280, height: 800});
    p.on('pageerror', (e) => errors.push(name + ' ' + e.message));
    return p;
  };
  // A alone in the room: the big self view (as on the phone screenshot).
  const a = await page(b, 'A');
  await a.goto(BASE + '/', {waitUntil: 'networkidle0'});
  await Promise.all([a.waitForNavigation(), a.click('.join-button.button--quick-talk')]);
  await a.waitForFunction(() => { const v = document.querySelector('.local-video'); return v.srcObject && v.videoWidth > 0; }, {timeout: 15000});
  await sleep(1500);
  check('alone: self view moves', (await moving(a, '.local-video')).advanced > 1);

  await a.evaluate(() => document.querySelector('.local-video').pause());
  check('paused by the "browser": frozen', (await moving(a, '.local-video')).advanced === 0);
  await a.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await sleep(300);
  let s = await moving(a, '.local-video');
  check('page visible again: self view moves again', s.advanced > 1 && !s.paused, s);

  // Android ends the camera (another app took it): stop() + 'ended'.
  const oldId = await a.evaluate(() => { const t = document.querySelector('.local-video').srcObject.getVideoTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); return t.id; });
  await a.waitForFunction((oldId) => { const t = document.querySelector('.local-video').srcObject.getVideoTracks()[0]; return t && t.id !== oldId && t.readyState === 'live'; }, {timeout: 10000}, oldId)
    .then(() => check('camera ended: reopened', true), () => check('camera ended: reopened', false));
  await sleep(1000);
  s = await moving(a, '.local-video');
  check('camera ended: self view moves again', s.advanced > 1 && s.track === 'live', s);

  // In a call: G joins, then A's camera ends again; G must keep seeing A move.
  const link = a.url();
  const gctx = await b.createBrowserContext();
  const g = await page(gctx, 'G');
  await g.goto(link, {waitUntil: 'networkidle0'});
  await g.waitForSelector('.prejoin__name-input', {timeout: 10000});
  await g.focus('.prejoin__name-input');
  await g.keyboard.press('Enter');
  await a.waitForFunction(() => document.querySelector('.mini-video').classList.contains('active'), {timeout: 20000}).catch(() => {});
  await g.waitForFunction(() => [...document.querySelectorAll('.remote-video')].some((v) => v.videoWidth > 0), {timeout: 20000}).catch(() => {});
  await sleep(2000);
  const gSees = () => g.evaluate(() => new Promise((resolve) => { const v = [...document.querySelectorAll('.remote-video')].find((x) => x.videoWidth > 0); if (!v) return resolve({none: true}); const t0 = v.currentTime; setTimeout(() => resolve({advanced: +(v.currentTime - t0).toFixed(2)}), 1500); }));
  check('in call: G sees A move', (await gSees()).advanced > 1);
  const oldMini = await a.evaluate(() => { const t = document.querySelector('.mini-video').srcObject.getVideoTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); return t.id; });
  await a.waitForFunction((oldId) => { const t = document.querySelector('.mini-video').srcObject.getVideoTracks()[0]; return t && t.id !== oldId && t.readyState === 'live'; }, {timeout: 10000}, oldMini)
    .then(() => check('in call, camera ended: reopened', true), () => check('in call, camera ended: reopened', false));
  await sleep(2500);
  s = await moving(a, '.mini-video');
  check('in call, camera ended: self view moves', s.advanced > 1, s);
  const gs = await gSees();
  check('in call, camera ended: G keeps seeing A move', gs.advanced > 1, gs);

  // Microphone ended too.
  const oldMic = await a.evaluate(() => { const s = [...document.querySelectorAll('.mini-video, .local-video')].map((v) => v.srcObject).find((x) => x && x.getAudioTracks().length); const t = s.getAudioTracks()[0]; t.stop(); t.dispatchEvent(new Event('ended')); return t.id; });
  await sleep(3000);
  const mic = await a.evaluate((oldId) => { const s = [...document.querySelectorAll('.mini-video, .local-video')].map((v) => v.srcObject).find((x) => x && x.getAudioTracks().length); const t = s && s.getAudioTracks()[0]; return t ? {same: t.id === oldId, state: t.readyState + (t.enabled ? '' : ':off')} : null; }, oldMic);
  check('microphone ended: reopened', mic && !mic.same && mic.state === 'live', mic);

  check('no page errors', errors.length === 0, errors.slice(0, 5));
  await b.close();
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
})().catch((e) => { console.log('CRASH', e); process.exit(1); });
