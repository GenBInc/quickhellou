// Console pages under the Content-Security-Policy: no violations, hashed
// static files cached for a year, Raleway served locally, no third-party requests.
const puppeteer = require('puppeteer');
const CONSOLE = 'https://console.test:8081';
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };

(async () => {
  const b = await puppeteer.launch({args: ['--no-sandbox', '--ignore-certificate-errors']});
  const p = await b.newPage(); await p.setViewport({width: 1280, height: 800});
  const problems = [];
  const external = new Set();
  const statics = new Map();
  p.on('console', (m) => { if (/Failed to load resource/.test(m.text()) && m.location() && /\/media\//.test(m.location().url || '')) return; if (/Content Security Policy|Refused to/i.test(m.text())) problems.push(p.url() + ' :: ' + m.text().slice(0, 220)); else if (m.type() === 'error') problems.push(p.url() + ' :: console ' + m.text().slice(0, 160)); });
  p.on('pageerror', (e) => problems.push(p.url() + ' :: PAGEERROR ' + e.message.slice(0, 200)));
  p.on('request', (r) => { const u = new URL(r.url()); if (!['console.test:8081'].includes(u.host) && u.protocol.startsWith('http')) external.add(u.host); });
  p.on('response', (r) => { if (r.status() >= 400) console.log('HTTP', r.status(), r.url()); if (r.url().includes('/static/')) statics.set(r.url(), {status: r.status(), cache: r.headers()['cache-control'] || ''}); });
  await p.evaluateOnNewDocument(() => {
    document.addEventListener('securitypolicyviolation', (e) => console.error('Refused to (CSP event) ' + e.violatedDirective + ' ' + e.blockedURI + ' ' + (e.sourceFile || '') + ':' + e.lineNumber));
  });

  const visit = async (path) => {
    const resp = await p.goto(CONSOLE + path, {waitUntil: 'networkidle0'});
    await p.evaluate(() => document.fonts.ready);
    return resp;
  };

  let r = await visit('/login/');
  const csp = r.headers()['content-security-policy'] || '';
  check('login page has a CSP', csp.includes("script-src 'self'"), csp.slice(0, 80));
  check('Permissions-Policy', (r.headers()['permissions-policy'] || '').includes('camera=()'));
  check('HSTS', (r.headers()['strict-transport-security'] || '').includes('max-age=31536000'));
  const css = await p.$$eval('link[rel=stylesheet]', (ls) => ls.map((l) => l.getAttribute('href')));
  check('stylesheets have hashed names', css.length > 0 && css.every((h) => /\.[0-9a-f]{12}\.css$/.test(h)), css);
  await visit('/signup/');

  await visit('/login/');
  await p.type('#login-input', 'op@example.com');
  await p.type('#password-input', 'pw-e2e-123');
  await Promise.all([p.waitForNavigation({waitUntil: 'networkidle0'}), p.click('.login__submit')]);
  check('signed in', p.url().includes('/dashboard'));
  const raleway = await p.evaluate(() => [...document.fonts].filter((f) => f.family.replace(/"/g, '') === 'Raleway' && f.status === 'loaded').length);
  check('Raleway loaded from the console', raleway > 0, raleway);
  const scripts = await p.$$eval('script[src]', (ss) => ss.map((s) => s.getAttribute('src')));
  check('scripts have hashed names', scripts.every((h) => /\.[0-9a-f]{12}\.js$/.test(h)), scripts);

  // Every page the console links to (no actions: skip delete / logout / POST links).
  const seen = new Set(['/dashboard/']);
  const queue = ['/dashboard/'];
  let pages = 0;
  while (queue.length && pages < 40) {
    const path = queue.shift();
    const resp = await visit(path);
    pages++;
    if (resp.status() >= 400) problems.push(path + ' :: HTTP ' + resp.status());
    const links = await p.$$eval('a[href]', (as) => as.filter((a) => !a.dataset.postUrl).map((a) => a.getAttribute('href')));
    for (const h of links) {
      if (!h || !h.startsWith('/dashboard') || /delete|remove|logout|reject|cancel|accept|status|pause|del_icon|calendar\/.+\.ics|live\//i.test(h)) continue;
      const clean = h.split('#')[0];
      if (!seen.has(clean)) { seen.add(clean); queue.push(clean); }
    }
  }
  console.log('pages visited:', pages, [...seen].join(' '));

  // data-click: the template page's "Browse" opens the file chooser.
  await visit('/dashboard/widgets/template/create');
  const browse = await p.$('[data-click="#icon-input"]');
  if (browse) {
    console.log('browse:', JSON.stringify(await p.evaluate((e) => { const r = e.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return [e.outerHTML.slice(0, 200), r.width, r.height, top && top.outerHTML.slice(0, 120), !!document.querySelector('#icon-input')]; }, browse)));
    await p.evaluate(() => { window.__clicked = []; document.querySelector('#icon-input').addEventListener('click', () => window.__clicked.push('input')); document.addEventListener('click', (e) => window.__clicked.push('doc:' + e.target.tagName + ':' + e.defaultPrevented), true); });
    const chooser = p.waitForFileChooser({timeout: 3000}).then(() => true, () => false);
    await browse.click();
    await new Promise((r) => setTimeout(r, 500));
    console.log('clicks:', JSON.stringify(await p.evaluate(() => window.__clicked)), 'url', p.url());
    check('data-click opens the file chooser', await chooser);
  } else {
    check('template page has the Browse button', false);
  }

  // The widget page: copy button is a real button with an SVG icon.
  const widgetLink = [...seen].find((h) => /widgets\/edit\/\d+/.test(h));
  if (widgetLink) {
    await visit(widgetLink);
    check('copy button with SVG icon', !!(await p.$('button.widget-code-box__copy svg')), widgetLink);
  }

  // data-post-url: the widget list's pause switch posts and reloads.
  await visit('/dashboard/widgets/');
  const pauseUrl = await p.$eval('input[data-post-url*="pause"]', (e) => e.dataset.postUrl).catch(() => '');
  check('widget switch posts to pause', pauseUrl.includes('/pause/'), pauseUrl);
  await Promise.all([p.waitForNavigation({waitUntil: 'networkidle0'}).catch(() => null), p.$eval('input[data-post-url*="pause"]', (e) => e.click())]);
  const after = await p.$eval('input[data-post-url*="pause"]', (e) => e.dataset.postUrl).catch(() => '');
  check('widget is paused after the click', after.includes('/unpause/'), after);
  await Promise.all([p.waitForNavigation({waitUntil: 'networkidle0'}).catch(() => null), p.$eval('input[data-post-url*="pause"]', (e) => e.click())]);

  const bad = [...statics].filter(([u, v]) => v.status >= 400);
  check('no static file failed', bad.length === 0, bad.slice(0, 5));
  const hashed = [...statics].filter(([u]) => /\.[0-9a-f]{12}\.(css|js|woff2)$/.test(u));
  check('hashed files cached for a year', hashed.length > 0 && hashed.every(([u, v]) => /max-age=315360\d\d/.test(v.cache)), hashed.slice(0, 3).map(([u, v]) => u.split('/').pop() + ' ' + v.cache));
  check('no third-party requests', external.size === 0, [...external]);
  check('no CSP violations or errors', problems.length === 0, problems.slice(0, 10));
  await b.close();
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
})().catch((e) => { console.log('CRASH', e); process.exit(1); });
