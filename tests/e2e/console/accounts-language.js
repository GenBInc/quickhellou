// The language switcher under the login and sign-up forms
// (templates/language_form.html): visible, not covered by the form on short
// screens, and switching reloads the page in that language.
const puppeteer = require('puppeteer');
const CONSOLE = 'https://console.test:8081';
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };

(async () => {
  const b = await puppeteer.launch({args: ['--no-sandbox', '--ignore-certificate-errors']});
  for (const path of ['/signup/', '/login/']) {
    const p = await b.newPage(); await p.setViewport({width: 1280, height: 700});
    await p.goto(CONSOLE + path, {waitUntil: 'networkidle0'});
    const layout = await p.evaluate(() => {
      const s = document.querySelector('.language-form__select'); s.scrollIntoView({block: 'center'});
      const r = s.getBoundingClientRect(); const box = document.querySelector('.form__container').getBoundingClientRect();
      return {clickable: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === s, gap: Math.round(r.top - box.bottom)};
    });
    check(path + ': switcher below the form, not covered by it', layout.clickable && layout.gap >= 24, layout);
    await Promise.all([p.waitForNavigation(), p.select('.language-form__select', 'de')]);
    const after = await p.evaluate(() => ({lang: document.documentElement.lang, value: document.querySelector('.language-form__select').value}));
    check(path + ': switching reloads it in German', p.url() === CONSOLE + path && after.lang === 'de' && after.value === 'de', after);
    await p.deleteCookie({name: 'django_language', url: CONSOLE});
    await p.close();
  }
  console.log(failed ? `${failed} FAILED` : 'ALL PASSED');
  await b.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
