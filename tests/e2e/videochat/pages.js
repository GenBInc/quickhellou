// Refactor check: every page renders with external CSS / JS only.
const puppeteer = require('puppeteer');
const BASE = process.env.BASE || 'https://video.test:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (n, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + n + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
(async () => {
  const b = await puppeteer.launch({args: ['--no-sandbox', '--ignore-certificate-errors', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']});
  const errors = [];
  const policyWarnings = [];
  for (const path of ['/', '/r/123456789', '/contact', '/problem', '/policy', '/terms-of-use', '/full', '/widget_test', '/scheduler']) {
    const p = await b.newPage(); await p.setViewport({width: 1280, height: 800});
    const failedAssets = [];
    const jsLoaded = [];
    p.on('pageerror', (e) => errors.push(path + ' ' + e.message));
    // Chrome warns about policy features it does not know (security_headers.py).
    p.on('console', (m) => { if (/Permissions-Policy/.test(m.text())) policyWarnings.push(path + ' ' + m.text()); });
    p.on('response', (r) => { const u = r.url(); if (u.startsWith(BASE) && r.status() >= 400) failedAssets.push(r.status() + ' ' + u.replace(BASE, '')); if (/\.js(\?|$)/.test(u) && u.startsWith(BASE)) jsLoaded.push(u.replace(BASE, '')); });
    const res = await p.goto(BASE + path, {waitUntil: 'networkidle0'});
    const html = await res.text();
    const inlineScripts = (html.match(/<script(?![^>]*\bsrc=)[^>]*>/g) || []).length;
    const inlineStyles = (html.match(/<style/g) || []).length;
    const styleAttrs = (html.match(/\sstyle="/g) || []).length;
    check(`${path}: status ${res.status()}, no inline <script>, <style> or style=""`, res.status() === 200 && !inlineScripts && !inlineStyles && !styleAttrs, {inlineScripts, inlineStyles, styleAttrs});
    const legacy = path === '/widget_test';
    if (!legacy) check(`${path}: all its files load`, failedAssets.length === 0, failedAssets);
    else console.log(`info ${path} (legacy page) missing files: ${JSON.stringify(failedAssets)}`);
    const info = await p.evaluate(() => ({
      css: [...document.styleSheets].map((s) => (s.href || '').split('/').pop()),
      shell: document.documentElement.classList.contains('app-shell'),
      mainVisible: (() => { const m = document.querySelector('div.main'); return m ? getComputedStyle(m).opacity : null; })(),
      loader: !!document.querySelector('div.loader'),
      zoom: document.querySelector('meta[name=viewport]').content,
      icons: document.querySelectorAll('link[rel~=icon], link[rel=apple-touch-icon], link[rel=manifest]').length,
    }));
    if (path === '/') {
      await sleep(500);
      const home = await p.evaluate(() => ({vis: getComputedStyle(document.querySelector('div.main')).opacity, features: getComputedStyle(document.querySelector('.features')).maxWidth, reveal: document.documentElement.classList.contains('js-reveal'), gtag: typeof window.gtag, gtagScript: !!document.querySelector('script[src*="googletagmanager"]')}));
      check('/: home.css styles the features, app visible, loader gone', info.css.some(n => /^home\.[0-9a-f]{12}\.css$/.test(n)) && home.features === '1120px' && home.vis === '1' && !info.loader, {info, home});
      check('/: scroll reveal and analytics started from home.js', home.reveal && home.gtag === 'function' && home.gtagScript, home);
      await p.evaluate(() => { document.querySelector('.whats-new summary').click(); });
      await sleep(200);
      const opened = await p.evaluate(() => document.querySelector('.whats-new').open);
      await p.mouse.click(40, 700); await sleep(200);
      const closed = await p.evaluate(() => !document.querySelector('.whats-new').open);
      check('/: "What\'s new" opens, closes on an outside click (WhatsNew.ts)', opened && closed, {opened, closed});
    }
    if (path === '/r/123456789') {
      await p.waitForFunction(() => getComputedStyle(document.querySelector('div.main')).opacity === '1', {timeout: 15000}).catch(() => {});
      const call = await p.evaluate(() => ({vis: getComputedStyle(document.querySelector('div.main')).opacity, gtag: typeof window.gtag, info: getComputedStyle(document.querySelector('.info-div')).display, ver: getComputedStyle(document.querySelector('a.footer__version')).fontSize}));
      check('/r/: call page starts (main shown), info box hidden, footer version styled', call.vis === '1' && call.info === 'none' && call.ver === '12px' && call.gtag === 'function', {call, css: info.css, zoom: info.zoom});
    }
    if (['/contact', '/problem', '/policy', '/terms-of-use', '/full'].includes(path)) {
      check(`${path}: text page: no JS, zoom allowed, scrolls normally`, jsLoaded.length === 0 && !info.shell && !/user-scalable=no/.test(info.zoom) && info.icons === 4, {jsLoaded, shell: info.shell, zoom: info.zoom, icons: info.icons});
    }
    await p.close();
  }
  {
    // Tall screen: the features title is in view on landing. It has to appear
    // after the page is shown, not behind the loader.
    const p = await b.newPage(); await p.setViewport({width: 1400, height: 1600});
    await p.evaluateOnNewDocument(() => {
      window.titleLog = [];
      const tick = () => {
        const main = document.querySelector('div.main.js-visible');
        const title = document.querySelector('.features__title');
        if (main && title) window.titleLog.push([performance.now(), +getComputedStyle(title).opacity]);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await p.goto(BASE + '/', {waitUntil: 'load'});
    await sleep(4000);
    const r = await p.evaluate(() => {
      const log = window.titleLog; const at = (f) => { const e = log.find(f); return e ? Math.round(e[0] - log[0][0]) : null; };
      return {top: document.querySelector('.features__title').getBoundingClientRect().top, first: log[0][1], startsMs: at((e) => e[1] > 0), endsMs: at((e) => e[1] === 1)};
    });
    check('/: on a tall screen the features title animates in after the page is shown', r.top < 1500 && r.first === 0 && r.startsMs > 1000 && r.endsMs > r.startsMs, r);
    await p.close();
  }
  for (const lang of ['en', 'pl', 'de', 'es']) {
    // Phone: the top menu is one row of unbroken labels in every language.
    const p = await b.newPage(); await p.setViewport({width: 360, height: 740});
    await p.setExtraHTTPHeaders({'Accept-Language': lang});
    await p.goto(BASE + '/', {waitUntil: 'load'});
    await sleep(2500);
    const r = await p.evaluate(() => {
      const links = [...document.querySelectorAll('.top-menu-buttons .top-menu-link')];
      const boxes = links.map((l) => l.getBoundingClientRect());
      const mids = boxes.map((x) => x.top + x.height / 2);
      return {
        lang: document.documentElement.lang,
        labels: links.map((l) => l.textContent.trim()),
        heights: boxes.map((x) => Math.round(x.height)),
        spread: Math.max(...mids) - Math.min(...mids),
        right: Math.max(...boxes.map((x) => x.right)),
      };
    });
    await p.screenshot({path: `/out/home-phone-${lang}.png`});
    check(`/: phone top menu on one line (${lang})`, r.lang.startsWith(lang) && r.spread < 4 && Math.max(...r.heights) < 45 && r.right <= 345, r);
    await p.close();
  }
  check('no Permissions-Policy warnings', policyWarnings.length === 0, policyWarnings);
  check('no page errors (outside legacy pages)', errors.filter((e) => !/^\/widget_test/.test(e)).length === 0, errors);
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  await b.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
