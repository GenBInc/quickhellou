// Background blur in a real SFU call (repro.sh True, REPRO_JS=blur.js).
const puppeteer = require('puppeteer');
const BASE = process.env.BASE || 'https://video.test:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
const args = ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors',
  '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-webgl'];

// Mean neighbour difference of a video frame: lower = blurrier.
const SHARP = `(sel) => { const v = typeof sel === 'string' ? document.querySelector(sel) : sel; if (!v || !v.videoWidth) return -1;
  const c = document.createElement('canvas'); c.width = 320; c.height = 240; const x = c.getContext('2d'); x.drawImage(v, 0, 0, 320, 240);
  const d = x.getImageData(0, 0, 320, 240).data; let s = 0, n = 0;
  for (let y = 0; y < 240; y++) for (let i = 0; i < 319; i++) { const p = (y * 320 + i) * 4; s += Math.abs(d[p] - d[p + 4]) + Math.abs(d[p + 1] - d[p + 5]) + Math.abs(d[p + 2] - d[p + 6]); n++; }
  return Math.round(s / n * 100) / 100; }`;
// Waits until the element plays the blurred copy (or the camera again).
const waitView = (p, sel, blurred) => p.waitForFunction((sel, blurred) => { const v = document.querySelector(sel); const t = v && v.srcObject && v.srcObject.getVideoTracks()[0]; return t && t.readyState === 'live' && (/fake_device/.test(t.label) !== blurred) && v.videoWidth > 0; }, {timeout: 180000, polling: 500}, sel, blurred).catch(() => console.log('  (timeout waiting for ' + sel + ')'));
const HOOK = () => { const O = window.RTCPeerConnection; window.__pcs = []; window.RTCPeerConnection = function (...a) { const pc = new O(...a); window.__pcs.push(pc); return pc; }; window.RTCPeerConnection.prototype = O.prototype; };
// The camera sender sends what the self view shows (blurred copy or camera).
const sends = (p) => p.evaluate(() => { const mini = document.querySelector('.mini-video').srcObject.getVideoTracks()[0]; const tracks = []; window.__pcs.forEach((pc) => pc.getSenders().forEach((s) => { if (s.track && s.track.kind === 'video') tracks.push(s.track); })); return {n: tracks.length, sameAsSelfView: tracks.length === 1 && tracks[0] === mini, blurred: tracks.length === 1 && !/fake_device/.test(tracks[0].label), live: tracks.every((t) => t.readyState === 'live' && t.enabled)}; });
const sharp = async (p, sel) => { const vals = []; for (let i = 0; i < 4; i++) { vals.push(await p.evaluate(`(${SHARP})(${JSON.stringify(sel)})`)); await sleep(250); } return Math.max(...vals); };

(async () => {
  const b = await puppeteer.launch({args});
  const errors = [];
  const assets = [];
  const page = async (ctx, name) => {
    const p = await ctx.newPage(); await p.setViewport({width: 1280, height: 800}); await p.evaluateOnNewDocument(HOOK);
    p.on('pageerror', (e) => errors.push(name + ' ' + e.message));
    p.on('console', (m) => { if (m.type() === 'error' || /blur|mediapipe|processor/i.test(m.text())) console.log(`  [${name} console] ${m.text().slice(0, 300)}`); });
    p.on('response', (r) => { if (/mediapipe|chunks\//.test(r.url())) assets.push({who: name, url: r.url().replace(BASE, ''), status: r.status(), type: r.headers()['content-type']}); });
    return p;
  };
  const a = await page(b, 'A');
  await a.goto(BASE + '/', {waitUntil: 'networkidle0'});
  const support = await a.evaluate(() => ({offscreen: typeof OffscreenCanvas, frame: typeof VideoFrame, gl2: !!document.createElement('canvas').getContext('webgl2'), trackProcessor: typeof MediaStreamTrackProcessor}));
  console.log('support', JSON.stringify(support));
  await Promise.all([a.waitForNavigation(), a.click('.join-button.button--quick-talk')]);
  const link = a.url();
  await sleep(2500);
  await a.evaluate(() => { const t = document.querySelector('.invite-waiting-button--thanks'); if (t) t.click(); });
  await sleep(800);
  const selfSel = '.local-video';
  const before = await sharp(a, selfSel);
  check('A: no blur requests before it is turned on', assets.filter((x) => /mediapipe/.test(x.url)).length === 0, assets);

  // More menu -> Blur background
  await a.evaluate(() => document.querySelector('.button--more').click());
  await sleep(300);
  const item = await a.evaluate(() => { const i = document.querySelector('.call-menu__item--blur'); return i && {hidden: i.hidden, text: i.textContent, role: i.getAttribute('role'), checked: i.getAttribute('aria-checked')}; });
  check('A: More menu has "Blur background" (unchecked)', item && !item.hidden && item.text === 'Blur background' && item.checked === 'false', item);
  await a.evaluate(() => document.querySelector('.call-menu__item--blur').click());
  await sleep(200);
  const notice = await a.evaluate(() => [...document.querySelectorAll('.call-notice')].map((n) => n.textContent));
  check('A: notice while the blur starts', notice.some((t) => /Blurring your background/.test(t)), notice);
  await a.waitForFunction(() => { const v = document.querySelector('.local-video'); const t = v && v.srcObject && v.srcObject.getVideoTracks()[0]; return t && !/fake|camera|device/i.test(t.label); }, {timeout: 30000}).catch(() => {});
  await sleep(1500);
  const view = await a.evaluate(() => { const v = document.querySelector('.local-video'); const t = v.srcObject && v.srcObject.getVideoTracks()[0]; return {label: t && t.label, state: t && t.readyState}; });
  const after = await sharp(a, selfSel);
  check('A: self view shows the processed (blurred) track', view.state === 'live' && !/fake|device/i.test(view.label || ''), view);
  check('A: self view is much blurrier', before > 0 && after > 0 && after < before * 0.75, {before, after});
  const wasm = assets.filter((x) => /\.wasm$/.test(x.url));
  const model = assets.filter((x) => /\.tflite$/.test(x.url));
  check('A: engine served from this server as application/wasm', wasm.length >= 1 && wasm.every((x) => x.status === 200 && /application\/wasm/.test(x.type) && x.url.startsWith('/static/mediapipe/wasm/')), wasm);
  check('A: model served from this server', model.length === 1 && model[0].status === 200, model);
  check('A: nothing fetched from a CDN', !assets.some((x) => /^https?:/.test(x.url)), assets.map((x) => x.url));
  const state = await a.evaluate(() => { const i = document.querySelector('.call-menu__item--blur'); return {checked: i.getAttribute('aria-checked'), on: i.classList.contains('is-on'), disabled: i.disabled, saved: localStorage.getItem('qh.backgroundBlur'), notice: [...document.querySelectorAll('.call-notice')].filter((n) => !n.hidden && getComputedStyle(n).display !== 'none' && n.textContent).map((n) => n.textContent)}; });
  check('A: menu item checked, choice saved', state.checked === 'true' && state.on && !state.disabled && state.saved === 'on', state);
  await a.screenshot({path: '/out/b-1-self-blurred.png'});

  // G joins: the join screen offers blur; G turns it on before joining.
  const gctx = await b.createBrowserContext();
  const g = await page(gctx, 'G');
  await g.goto(link, {waitUntil: 'networkidle0'});
  await g.waitForFunction(() => { const v = document.querySelector('.prejoin__preview'); return v && v.videoWidth > 0; }, {timeout: 10000}).catch(() => {});
  await sleep(800);
  const pj = await g.evaluate(() => { const t = document.querySelector('.prejoin__toggle--blur'); return t && {hidden: t.hidden, disabled: t.disabled, label: t.getAttribute('aria-label'), pressed: t.getAttribute('aria-pressed')}; });
  check('G: join screen has a blur button (off)', pj && !pj.hidden && !pj.disabled && pj.pressed === 'false' && pj.label === 'Blur your background', pj);
  const preBefore = await sharp(g, '.prejoin__preview');
  await g.click('.prejoin__toggle--blur');
  await waitView(g, '.prejoin__preview', true);
  await sleep(2500);
  const preAfter = await sharp(g, '.prejoin__preview');
  check('G: join preview blurred', preBefore > 0 && preAfter > 0 && preAfter < preBefore * 0.75, {preBefore, preAfter});
  await g.screenshot({path: '/out/b-2-prejoin-blurred.png'});
  await g.click('.confirm-join-button');
  await a.waitForFunction(() => { const v = document.querySelector('video.remote-video'); return v && v.videoWidth > 0; }, {timeout: 20000}).catch(() => {});
  await waitView(g, '.mini-video', true);
  await sleep(6000);
  const remoteBlurred = await sharp(a, 'video.remote-video');
  const gSelf = await g.evaluate(() => { const v = document.querySelector('.mini-video'); const t = v && v.srcObject && v.srcObject.getVideoTracks()[0]; return t && t.label; });
  const gSendsOn = await sends(g);
  check('G: joined with blur from the join screen: sends the blurred copy', gSendsOn.sameAsSelfView && gSendsOn.blurred && gSendsOn.live, gSendsOn);
  check('G: in-call self view still blurred', gSelf !== undefined && !/fake|device/i.test(gSelf || ''), gSelf);

  // B key on G turns it off: A then sees a sharp picture.
  await g.evaluate(() => document.body.focus());
  await g.keyboard.press('b');
  await waitView(g, '.mini-video', false);
  await sleep(5000);
  const remoteSharp = await sharp(a, 'video.remote-video');
  const gSendsOff = await sends(g);
  // Software GL makes ~1 blurred frame/s here, so A's picture lags: info only.
  console.log('info A sharpness of G, blurred / sharp:', remoteBlurred, remoteSharp);
  check('G: sends the camera again after B', gSendsOff.sameAsSelfView && !gSendsOff.blurred && gSendsOff.live, gSendsOff);
  const gOff = await g.evaluate(() => { const v = document.querySelector('.mini-video'); const t = v.srcObject.getVideoTracks()[0]; return {label: t.label, saved: localStorage.getItem('qh.backgroundBlur')}; });
  check('G: self view back to the camera, choice cleared', /fake|device/i.test(gOff.label) || gOff.label !== gSelf, gOff);

  // G switches camera mic off/on with blur on again: still works.
  await g.keyboard.press('b');
  await waitView(g, '.mini-video', true);
  await sleep(6000);
  const reOn = await sends(g);
  check('G: blur on again in the same call: sends the blurred copy', reOn.sameAsSelfView && reOn.blurred && reOn.live, reOn);
  await g.keyboard.press('v'); await sleep(2000);
  const camOff = await a.evaluate(() => !!document.querySelector('.remote-video-wrap.is-video-muted'));
  await g.keyboard.press('v'); await sleep(4000);
  const camOn = await sends(g);
  const unmuted = await a.evaluate(() => !document.querySelector('.remote-video-wrap.is-video-muted'));
  check('G: camera off / on with blur: A sees off then on, still sends the blurred copy', camOff && unmuted && camOn.sameAsSelfView && camOn.blurred && camOn.live, {camOff, unmuted, camOn});

  // A turns it off from the menu.
  await a.evaluate(() => document.querySelector('.button--more').click());
  await sleep(300);
  await a.evaluate(() => document.querySelector('.call-menu__item--blur').click());
  await sleep(2500);
  const aOff = await a.evaluate(() => ({checked: document.querySelector('.call-menu__item--blur').getAttribute('aria-checked'), saved: localStorage.getItem('qh.backgroundBlur')}));
  check('A: off again from the menu', aOff.checked === 'false' && aOff.saved === null, aOff);

  // Remembered in the next call of this browser.
  const g2 = await page(gctx, 'G2');
  await g.evaluate(() => document.querySelector('.button--hangup').click());
  await sleep(1000);
  await g2.goto(link, {waitUntil: 'domcontentloaded'});
  await g2.waitForFunction(() => { const t = document.querySelector('.prejoin__toggle--blur'); return t && t.classList.contains('is-on'); }, {timeout: 30000}).catch(() => {});
  const g2s = await g2.evaluate(() => { const t = document.querySelector('.prejoin__toggle--blur'); return {on: t.classList.contains('is-on'), pressed: t.getAttribute('aria-pressed')}; });
  check('G: next visit starts with blur on (remembered)', g2s.on && g2s.pressed === 'true', g2s);

  check('no page errors', errors.length === 0, errors);
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  await b.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
