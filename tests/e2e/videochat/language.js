// Languages (docs/i18n.md): pages follow the browser's language, the switcher
// keeps a choice in a cookie, the call screen is translated too, and a
// switch during a call asks first.
const puppeteer = require('puppeteer');
const BASE = process.env.BASE || 'https://video.test:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
const args = ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors'];

(async () => {
  const b = await puppeteer.launch({args});
  const errors = [];
  const page = async (ctx, name, lang) => {
    const p = await ctx.newPage(); await p.setViewport({width: 1280, height: 800});
    if (lang) await p.setExtraHTTPHeaders({'Accept-Language': lang});
    p.on('pageerror', (e) => errors.push(name + ' ' + e.message));
    return p;
  };
  const lang = (p) => p.evaluate(() => document.documentElement.lang);

  // P's browser is Polish.
  const pctx = await b.createBrowserContext();
  const p = await page(pctx, 'P', 'pl-PL,pl;q=0.9');
  await p.goto(BASE + '/', {waitUntil: 'networkidle0'});
  const home = await p.evaluate(() => {
    const s = document.querySelector('select.language-switcher');
    return {start: document.querySelector('.join-button').textContent.trim(), options: s ? [...s.options].map((o) => o.value + ':' + o.textContent) : null, value: s && s.value};
  });
  check('P: home page in Polish (browser language)', (await lang(p)) === 'pl' && home.start === 'Rozpocznij czat wideo', home);
  check('P: switcher lists the four languages, Polish selected', home.options && home.options.join() === 'en:English,pl:Polski,de:Deutsch,es:Español' && home.value === 'pl', home);

  // The switcher is a menu of our own (the select is hidden): it opens upwards
  // with the current language marked.
  await p.click('.lang-menu.home__language .lang-menu__button');
  const menu = await p.evaluate(() => {
    const list = document.querySelector('.home__language .lang-menu__list');
    const button = document.querySelector('.home__language .lang-menu__button');
    const r = list.getBoundingClientRect();
    return {open: !list.hidden && button.getAttribute('aria-expanded') === 'true', above: r.bottom <= button.getBoundingClientRect().top,
      items: [...list.querySelectorAll('[role=option]')].map((o) => o.dataset.value + (o.getAttribute('aria-selected') === 'true' ? '*' : '')).join(),
      focused: document.activeElement && document.activeElement.dataset.value, selectHidden: document.querySelector('select.language-switcher').hidden};
  });
  check('P: language menu opens above its button, Polish marked and focused', menu.open && menu.above && menu.items === 'en,pl*,de,es' && menu.focused === 'pl' && menu.selectHidden, menu);
  await p.keyboard.press('Escape');
  const closed = await p.evaluate(() => document.querySelector('.home__language .lang-menu__list').hidden && document.activeElement.classList.contains('lang-menu__button'));
  check('P: Escape closes the menu and returns to its button', closed, closed);

  // The switcher: German, kept in a cookie.
  await p.click('.home__language .lang-menu__button');
  await Promise.all([p.waitForNavigation({waitUntil: 'networkidle0'}), p.click('.home__language .lang-menu__option[data-value=de]')]);
  const cookie = (await pctx.cookies(BASE)).find((c) => c.name === 'django_language');
  check('P: switcher reloads the page in German and keeps it in a cookie', (await lang(p)) === 'de' && cookie && cookie.value === 'de' && /Videochat starten/.test(await p.evaluate(() => document.querySelector('.join-button').textContent)), cookie);

  // P starts a call: the call screen is German.
  await Promise.all([p.waitForNavigation(), p.click('.join-button.button--quick-talk')]);
  const link = p.url();
  await p.waitForFunction(() => !document.querySelector('.view--videos').classList.contains('hidden'), {timeout: 15000}).catch(() => {});
  await p.evaluate(() => document.querySelector('.invite-waiting-button--thanks').click());

  // G's browser is English: the same link, in English.
  const gctx = await b.createBrowserContext();
  const g = await page(gctx, 'G');
  await g.goto(link, {waitUntil: 'networkidle0'});
  const gJoin = await g.evaluate(() => ({join: document.querySelector('.confirm-join-button').textContent, name: document.querySelector('.prejoin__name-input') && document.querySelector('.prejoin__name-input').closest('label').textContent}));
  check('G: the same room in English', (await lang(g)) === 'en' && gJoin.join === 'Join now' && /Your name/.test(gJoin.name), gJoin);
  await g.click('.confirm-join-button');
  await p.waitForFunction(() => document.querySelectorAll('.remote-video-label__name').length >= 1, {timeout: 15000}).catch(() => {});
  await sleep(1500);
  const names = await p.evaluate(() => [...document.querySelectorAll('.remote-video-label__name')].map((e) => e.textContent));
  check('P: the unnamed guest is "Gast <n>"', names.length === 1 && /^Gast \d+$/.test(names[0]), names);

  await p.evaluate(() => { document.dispatchEvent(new MouseEvent('mousemove')); });
  await p.click('.button--more');
  await sleep(200);
  const more = await p.evaluate(() => [...document.querySelectorAll('.call-menu--more .call-menu__item')].filter((x) => !x.hidden).map((x) => x.textContent));
  check('P: More menu in German, with "Sprache: Deutsch"', more.includes('Einstellungen') && more.includes('Sprache: Deutsch'), more);
  await p.evaluate(() => [...document.querySelectorAll('.call-menu__item')].find((x) => x.textContent === 'Sprache: Deutsch').click());
  await sleep(300);
  const settings = await p.evaluate(() => { const s = document.querySelector('.call-settings__language select.language-switcher'); return {shown: !!s && s.offsetParent !== null, focused: document.activeElement === s, value: s && s.value}; });
  check('P: the Language item opens Settings at the language list', settings.shown && settings.value === 'de', settings);

  // A switch during the call asks first; "Cancel" keeps the call.
  let asked = '';
  const dismiss = async (d) => { asked = d.message(); await d.dismiss(); };
  p.once('dialog', dismiss);
  await p.select('.call-settings__language select.language-switcher', 'pl');
  await sleep(1000);
  const stayed = await p.evaluate(() => ({lang: document.documentElement.lang, value: document.querySelector('.call-settings__language select.language-switcher').value, inCall: document.querySelectorAll('.remote-video-wrap').length}));
  check('P: switching during the call asks first; cancel keeps the call and the language', /Sprache/.test(asked) && stayed.lang === 'de' && stayed.value === 'de' && stayed.inCall >= 1, {asked, stayed});

  p.once('dialog', (d) => d.accept());
  await Promise.all([p.waitForNavigation({waitUntil: 'networkidle0'}), p.select('.call-settings__language select.language-switcher', 'pl')]);
  const after = await p.evaluate(() => ({lang: document.documentElement.lang, join: document.querySelector('.confirm-join-button').textContent}));
  check('P: OK reloads the room in Polish', after.lang === 'pl' && after.join === 'Dołącz teraz', after);

  check('no page errors', errors.length === 0, errors);
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  await b.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
