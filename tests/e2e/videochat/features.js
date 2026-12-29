const puppeteer = require('puppeteer');
const BASE = process.env.BASE || 'https://video.test:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
const args = ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors'];

(async () => {
  const b = await puppeteer.launch({args});
  const errors = [];
  const page = async (ctx, name, w = 1280, h = 800) => {
    const p = await ctx.newPage(); await p.setViewport({width: w, height: h});
    p.on('pageerror', (e) => errors.push(name + ' ' + e.message));
    return p;
  };
  // A starts the call from the home page.
  const a = await page(b, 'A');
  await a.goto(BASE + '/', {waitUntil: 'networkidle0'});
  await Promise.all([a.waitForNavigation(), a.click('.join-button.button--quick-talk')]);
  const link = a.url();
  await a.waitForFunction(() => { const q = document.querySelector('.invite-qr'); return q && !q.hidden && q.querySelector('svg path'); }, {timeout: 10000}).catch(() => {});
  const qr = await a.evaluate(() => { const q = document.querySelector('.invite-qr'); const svg = q && q.querySelector('svg'); return {shown: q && !q.hidden && getComputedStyle(q).display !== 'none', viewBox: svg && svg.getAttribute('viewBox'), path: svg ? svg.querySelector('path').getAttribute('d').length : 0, text: q && q.innerText, link: document.querySelector('.room-link-href-waiting').href}; });
  check('A: invite box shows a QR code of the link', qr.shown && qr.path > 200 && /Scan to join/.test(qr.text), qr);
  const chunks = await a.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /chunks\//.test(n)).map((n) => n.split('/').pop()));
  check('A: QR library loaded on demand (own chunk)', chunks.length >= 1, chunks);
  await a.screenshot({path: '/out/f-1-invite-qr.png'});
  await a.evaluate(() => document.querySelector('.invite-waiting-button--thanks').click());

  // G opens the link: the join screen.
  const gctx = await b.createBrowserContext();
  const g = await page(gctx, 'G');
  await g.goto(link, {waitUntil: 'networkidle0'});
  await g.waitForFunction(() => { const v = document.querySelector('.prejoin__preview'); return v && v.videoWidth > 0; }, {timeout: 10000}).catch(() => {});
  const pre = await g.evaluate(() => ({
    shown: !document.querySelector('.confirm-join-div').classList.contains('hidden'),
    preview: document.querySelector('.prejoin__preview').videoWidth,
    name: !!document.querySelector('.prejoin__name-input'),
    cams: document.querySelectorAll('select[data-kind=videoinput] option').length,
    mics: [...document.querySelectorAll('select[data-kind=audioinput] option')].map((o) => o.textContent),
    speakerRow: !document.querySelector('[data-row=audiooutput]').hidden,
    toggles: document.querySelectorAll('.prejoin__toggle--mic, .prejoin__toggle--cam').length,
  }));
  check('G: join screen with camera preview', pre.shown && pre.preview > 0, pre);
  check('G: name field, camera and microphone lists', pre.name && pre.cams >= 1 && pre.mics.length >= 1, pre);
  check('G: microphone and camera buttons on the preview', pre.toggles === 2, pre);
  await g.click('.prejoin__name-input'); // a click lets the level meter's audio run
  await sleep(1200);
  const meter = await g.evaluate(() => document.querySelector('.mic-meter__bar').style.transform);
  check('G: microphone level meter moves (fake mic beeps)', /scaleX\(0\.[0-9]*[1-9]|scaleX\(1/.test(meter), meter);
  await g.click('.prejoin__toggle--mic');
  await sleep(300);
  const micOff = await g.evaluate(() => ({toggle: document.querySelector('.prejoin__toggle--mic').classList.contains('is-off'), icon: document.querySelector('.mute-audio').classList.contains('on'), hint: document.querySelector('.device-settings__hint').textContent}));
  check('G: mic off on the join screen = mic button off too', micOff.toggle && micOff.icon && /off/.test(micOff.hint), micOff);
  await g.click('.prejoin__toggle--mic');
  await g.screenshot({path: '/out/f-2-prejoin.png'});
  await g.type('.prejoin__name-input', 'Bob Builder', {delay: 10});
  await g.evaluate(() => { document.querySelector('.prejoin__name-input').value = 'Bob Builder'; });
  await g.keyboard.press('Enter'); // Enter in the name field joins
  await a.waitForFunction(() => [...document.querySelectorAll('.remote-video-label__name')].some((e) => e.textContent === 'Bob Builder'), {timeout: 15000}).catch(() => {});
  check('A: sees G under the name typed on the join screen', await a.evaluate(() => [...document.querySelectorAll('.remote-video-label__name')].some((e) => e.textContent === 'Bob Builder')));
  check('G: join screen gone, preview stopped', await g.evaluate(() => document.querySelector('.confirm-join-div').classList.contains('hidden') && !document.querySelector('.prejoin__preview').srcObject));
  await sleep(1500);

  // Toolbar
  const bar = await g.evaluate(() => ['button--hand', 'button--react', 'button--more'].map((c) => { const e = document.querySelector('.icons .' + c); return e && !e.classList.contains('hidden'); }));
  check('G: hand, reactions and More buttons in group calls', bar.every(Boolean), bar);

  // Raise hand
  await g.evaluate(() => document.querySelector('.button--hand').click());
  await a.waitForFunction(() => document.querySelector('.remote-video-wrap.is-hand-raised'), {timeout: 8000}).catch(() => {});
  const hand = await a.evaluate(() => ({tile: !!document.querySelector('.remote-video-wrap.is-hand-raised'), mark: (document.querySelector('.is-hand-raised .remote-video-label__hand') || {}).textContent, chip: (document.querySelector('.video-layout-bar__hands') || {}).textContent, chipShown: !document.querySelector('.video-layout-bar__hands').classList.contains('hidden'), note: [...document.querySelectorAll('.reaction-bubble--note')].map((e) => e.textContent)}));
  check('A: G\'s tile shows the raised hand', hand.tile && hand.mark === '\u270B', hand);
  check('A: "✋ 1" above the tiles', hand.chipShown && hand.chip === '\u270B 1', hand);
  check('A: note "Bob Builder raised a hand"', hand.note.some((t) => /Bob Builder raised a hand/.test(t)), hand.note);
  check('G: hand button shown as raised', await g.evaluate(() => document.querySelector('.button--hand').classList.contains('is-raised') && document.querySelector('.button--hand').getAttribute('aria-label') === 'Lower hand (H)'));
  await a.screenshot({path: '/out/f-3-hand.png'});

  // A late joiner sees the hand that is already up.
  const cctx = await b.createBrowserContext();
  const c = await page(cctx, 'C');
  await c.goto(link, {waitUntil: 'networkidle0'});
  await c.click('.confirm-join-button');
  await c.waitForFunction(() => document.querySelectorAll('.remote-video-wrap').length >= 2, {timeout: 15000}).catch(() => {});
  await sleep(1500);
  const late = await c.evaluate(() => ({raised: [...document.querySelectorAll('.remote-video-wrap.is-hand-raised .remote-video-label__name')].map((e) => e.textContent), notes: document.querySelectorAll('.reaction-bubble--note').length}));
  check('G: own camera still in the self view after a third person joined', await g.evaluate(() => { const m = document.querySelector('.mini-video'); return !!m.srcObject && m.videoWidth > 0; }));
  check('C (joined later): sees Bob\'s hand up, without a "raised" note', late.raised.length === 1 && late.raised[0] === 'Bob Builder' && late.notes === 0, late);

  // H lowers it
  await g.keyboard.press('h');
  await a.waitForFunction(() => !document.querySelector('.remote-video-wrap.is-hand-raised'), {timeout: 8000}).catch(() => {});
  check('G: H lowers the hand; A sees it down', await a.evaluate(() => !document.querySelector('.remote-video-wrap.is-hand-raised') && document.querySelector('.video-layout-bar__hands').classList.contains('hidden')));

  // Reactions
  await a.evaluate(() => { document.dispatchEvent(new MouseEvent('mousemove')); });
  await a.click('.button--react');
  await sleep(200);
  const picker = await a.evaluate(() => { const m = document.querySelector('.call-menu--reactions'); return {shown: !m.hidden, emojis: [...m.querySelectorAll('button')].map((x) => x.textContent)}; });
  check('A: reactions menu with 6 emojis', picker.shown && picker.emojis.length === 6, picker);
  await a.screenshot({path: '/out/f-4-reactions.png'});
  await a.click('.call-menu__emoji');
  await g.waitForFunction(() => document.querySelector('.reaction-bubble--float'), {timeout: 6000}).catch(() => {});
  const got = await g.evaluate(() => [...document.querySelectorAll('.reaction-bubble--float')].map((e) => e.textContent));
  check('G: A\'s 👍 rises with A\'s name', got.some((t) => /^\u{1F44D}Guest [0-9]+$/u.test(t)), got);
  check('A: own reaction shown as "You"', await a.evaluate(() => [...document.querySelectorAll('.reaction-bubble--float')].some((e) => /You$/.test(e.textContent))));
  await g.screenshot({path: '/out/f-5-reaction-seen.png'});
  await a.mouse.click(5, 300);
  await sleep(200);
  check('A: click outside closes the menu', await a.evaluate(() => document.querySelector('.call-menu--reactions').hidden));

  // Connection bars
  await a.waitForFunction(() => document.querySelector('.remote-video-wrap[data-quality]'), {timeout: 10000}).catch(() => {});
  const q = await a.evaluate(() => [...document.querySelectorAll('.remote-video-wrap')].map((w) => [w.getAttribute('data-quality'), (w.querySelector('.remote-video-label__quality') || {}).title]));
  check('A: connection bars on the tiles', q.length >= 2 && q.every((x) => ['excellent', 'good'].includes(x[0]) && /Connection:/.test(x[1])), q);

  // Shortcuts
  const gMutedOnA = () => a.evaluate(() => { const w = [...document.querySelectorAll('.remote-video-wrap')].find((x) => x.querySelector('.remote-video-label__name').textContent === 'Bob Builder'); return w.classList.contains('is-audio-muted'); });
  await g.keyboard.press('m');
  await sleep(1500);
  check('G: M mutes (icon and A sees the muted mic)', await g.evaluate(() => document.querySelector('.mute-audio').classList.contains('on')) && await gMutedOnA());
  await g.keyboard.down('Space');
  await sleep(1500);
  const talking = {notice: await g.evaluate(() => { const n = document.querySelector('.call-notice'); return !n.hidden && n.textContent; }), onA: !(await gMutedOnA())};
  check('G: holding Space talks (A sees the mic on, hint shown)', talking.onA && /hold Space/.test(talking.notice), talking);
  await g.keyboard.up('Space');
  await sleep(1500);
  check('G: releasing Space mutes again', await gMutedOnA() && await g.evaluate(() => document.querySelector('.call-notice').hidden));
  await g.keyboard.press('m');
  await g.evaluate(() => document.querySelector('.button--chat-window').click());
  await g.focus('.chat__input');
  await g.keyboard.type('mvh');
  await sleep(300);
  check('G: typing m/v/h in the chat changes nothing', await g.evaluate(() => !document.querySelector('.mute-audio').classList.contains('on') && !document.querySelector('.mute-video').classList.contains('on') && !document.querySelector('.button--hand').classList.contains('is-raised') && document.querySelector('.chat__input').value === 'mvh'));
  await g.evaluate(() => { document.querySelector('.chat__input').value = ''; document.querySelector('.chat__input').blur(); });
  await g.keyboard.press('c');
  await sleep(200);
  check('G: C closes the chat', await g.evaluate(() => document.querySelector('.text-chat-window').classList.contains('hidden')));
  await g.keyboard.press('v');
  await sleep(1200);
  check('G: V turns the camera off (A sees initials)', await a.evaluate(() => [...document.querySelectorAll('.remote-video-wrap.is-video-muted .remote-video-label__name')].some((e) => e.textContent === 'Bob Builder')));
  await g.keyboard.press('v');
  await g.keyboard.press('?');
  await sleep(200);
  const help = await g.evaluate(() => { const h = document.querySelector('.shortcuts-help'); return h && !h.hidden ? [...h.querySelectorAll('kbd')].map((k) => k.textContent) : null; });
  check('G: ? lists the shortcuts', help && help.includes('M') && help.includes('Space') && help.includes('P'), help);
  await g.screenshot({path: '/out/f-6-shortcuts.png'});
  await g.keyboard.press('Escape');
  check('G: Esc closes the list', await g.evaluate(() => document.querySelector('.shortcuts-help').hidden));

  // Settings: switch microphone, choose speaker
  await g.evaluate(() => { document.dispatchEvent(new MouseEvent('mousemove')); });
  await g.click('.button--more');
  await sleep(200);
  const more = await g.evaluate(() => [...document.querySelectorAll('.call-menu--more .call-menu__item')].filter((x) => !x.hidden).map((x) => x.textContent));
  check('G: More menu: settings, picture-in-picture, shortcuts', more.includes('Settings') && more.includes('Picture-in-picture') && more.includes('Keyboard shortcuts') && !more.includes('Switch camera'), more);
  await g.evaluate(() => [...document.querySelectorAll('.call-menu__item')].find((x) => x.textContent === 'Settings').click());
  await sleep(800);
  const settings = await g.evaluate(() => ({shown: !document.querySelector('.call-settings').hidden, mics: [...document.querySelectorAll('.call-settings select[data-kind=audioinput] option')].map((o) => [o.value, o.textContent]), current: document.querySelector('.call-settings select[data-kind=audioinput]').value, label: document.querySelector('.mini-video').srcObject.getAudioTracks()[0].label}));
  check('G: settings dialog with the microphone list', settings.shown && settings.mics.length >= 1, settings);
  await g.screenshot({path: '/out/f-7-settings.png'});
  if (settings.mics.length >= 2) {
    const other = settings.mics.find((m) => m[0] !== settings.current && m[0] !== 'default' && m[0] !== 'communications') || settings.mics.find((m) => m[0] !== settings.current);
    await g.select('.call-settings select[data-kind=audioinput]', other[0]);
    await sleep(2500);
    const after = await g.evaluate(() => ({label: document.querySelector('.mini-video').srcObject.getAudioTracks()[0].label, live: document.querySelector('.mini-video').srcObject.getAudioTracks()[0].readyState, err: document.querySelector('.call-settings .device-settings__error').hidden}));
    check('G: microphone switched during the call', after.label === other[1] && after.live === 'live' && after.err, {other, after});
    check('A: still hears G (mic not shown muted)', !(await gMutedOnA()));
    const saved = await g.evaluate(() => JSON.parse(localStorage.getItem('qh.devices') || '{}').audioinput);
    check('G: choice kept for the next call', saved === other[0], saved);
  } else {
    console.log('SKIP microphone switch: one fake microphone only');
  }
  const speakers = await g.evaluate(() => [...document.querySelectorAll('.call-settings select[data-kind=audiooutput] option')].map((o) => o.value));
  if (speakers.length) {
    await g.select('.call-settings select[data-kind=audiooutput]', speakers[speakers.length - 1]);
    await sleep(500);
    const sinks = await g.evaluate(() => [...document.querySelectorAll('video.remote-video')].map((v) => v.sinkId));
    check('G: speaker choice applied to every tile', sinks.length >= 2 && sinks.every((s) => s === speakers[speakers.length - 1]), {speakers, sinks});
  } else {
    console.log('SKIP speaker: none listed');
  }
  await g.keyboard.press('Escape');
  check('G: Esc closes settings', await g.evaluate(() => document.querySelector('.call-settings').hidden));

  // Picture-in-picture
  const pipOk = await g.evaluate(() => !!document.pictureInPictureEnabled);
  if (pipOk) {
    await g.evaluate(() => { document.dispatchEvent(new MouseEvent('mousemove')); });
    await g.click('.button--more');
    await sleep(200);
    const items = await g.$$('.call-menu--more .call-menu__item');
    for (const it of items) { if ((await it.evaluate((x) => x.textContent)) === 'Picture-in-picture') { await it.click(); break; } }
    await sleep(1200);
    const pip = await g.evaluate(() => { const e = document.pictureInPictureElement; return e ? e.className : null; });
    check('G: picture-in-picture shows a tile', !!pip && /remote-video/.test(pip), pip);
    await g.keyboard.press('p');
    await sleep(600);
    check('G: P closes it', await g.evaluate(() => !document.pictureInPictureElement));
  } else {
    console.log('SKIP picture-in-picture: not enabled in this headless browser');
  }

  // Leaving lowers the hand
  await g.keyboard.press('h');
  await a.waitForFunction(() => document.querySelector('.remote-video-wrap.is-hand-raised'), {timeout: 6000}).catch(() => {});
  await g.evaluate(() => document.querySelector('.button--hangup').click());
  await sleep(2500);
  check('A: hand gone when G leaves', await a.evaluate(() => !document.querySelector('.remote-video-wrap.is-hand-raised') && document.querySelector('.video-layout-bar__hands').classList.contains('hidden')));
  check('G: hand, reaction buttons hidden after leaving', await g.evaluate(() => document.querySelector('.button--hand').classList.contains('hidden') && !document.querySelector('.button--hand').classList.contains('is-raised')));

  // Phone layout: join screen and toolbar
  const pctx = await b.createBrowserContext();
  const ph = await page(pctx, 'P', 390, 844);
  await ph.emulate({viewport: {width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2}, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'});
  await ph.goto(link, {waitUntil: 'networkidle0'});
  await sleep(1500);
  await ph.screenshot({path: '/out/f-8-phone-prejoin.png'});
  const fits = await ph.evaluate(() => { const r = document.querySelector('.prejoin').getBoundingClientRect(); return {w: r.width, right: r.right, vw: innerWidth}; });
  check('Phone: join card fits the width', fits.right <= fits.vw && fits.w > 300, fits);
  await ph.click('.confirm-join-button');
  await sleep(5000);
  await ph.evaluate(() => { document.dispatchEvent(new Event('touchstart')); });
  await sleep(600);
  const row = await ph.evaluate(() => { const els = [...document.querySelectorAll('.icons > div')].filter((d) => getComputedStyle(d).display !== 'none'); const r = els.map((e) => e.getBoundingClientRect()); return {n: els.length, left: Math.min(...r.map((x) => x.left)), right: Math.max(...r.map((x) => x.right)), vw: innerWidth}; });
  check('Phone: all call buttons fit on one row', row.left >= 0 && row.right <= row.vw, row);
  await ph.screenshot({path: '/out/f-9-phone-call.png'});

  check('no page errors', errors.length === 0, errors);
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  await b.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
