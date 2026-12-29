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
    const legacy = path === '/widget_test' || path === '/scheduler';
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
  check('no Permissions-Policy warnings', policyWarnings.length === 0, policyWarnings);
  check('no page errors (outside legacy pages)', errors.filter((e) => !/^\/(widget_test|scheduler)/.test(e)).length === 0, errors);
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  await b.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
