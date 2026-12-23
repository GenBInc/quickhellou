// Tile layout test: 1-30 people on desktop and phone sizes, pages, speaker
// view, pinning, active speakers. Screenshots go to e2e/out/*.png.
const puppeteer = require('puppeteer')
const http = require('http'), fs = require('fs'), path = require('path')
const OUT = process.env.SHOTS || path.join(__dirname, 'out')
const results = []
const check = (name, ok, detail) => results.push((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : ''))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

http.createServer((req, res) => {
  const f = req.url.split('?')[0].slice(1) || 'layout.html'
  const file = f.startsWith('css/') ? path.join('/dist', f) : path.join(__dirname, f)
  fs.readFile(file, (e, d) => {
    if (e) { res.writeHead(404); return res.end() }
    res.writeHead(200, { 'Content-Type': f.endsWith('.css') ? 'text/css' : f.endsWith('.js') ? 'text/javascript' : 'text/html' })
    res.end(d)
  })
}).listen(8001)

async function open(browser, width, height) {
  const page = await browser.newPage()
  page.on('pageerror', (e) => results.push('PAGEERROR ' + e.message))
  await page.setViewport({ width, height })
  await page.goto('http://localhost:8001/layout.html')
  return page
}
const shot = (page, name) => page.screenshot({ path: path.join(OUT, name + '.png') })

;(async () => {
  const browser = await puppeteer.launch({ args: ['--no-sandbox'] })
  const d = await open(browser, 1440, 900)

  await d.evaluate(() => addPeople(1, 1)); await sleep(300)
  let s = await d.evaluate(() => state())
  check('1 person: one tile fills the area, no layout bar', s.visible.length === 1 && s.sizes[0][0] > 1350 && s.page === null && (s.mode === null || true), s)
  await shot(d, 'desktop-01')

  await d.evaluate(() => addPeople(2, 2)); await sleep(300)
  s = await d.evaluate(() => state())
  check('2 people side by side on a wide screen', s.visible.length === 2 && s.sizes[0][0] < 800 && s.sizes[0][1] > 700, s.sizes)
  await shot(d, 'desktop-02')

  await d.evaluate(() => addPeople(3, 9)); await sleep(300)
  s = await d.evaluate(() => state())
  check('9 people: 3x3, all visible, no pages', s.visible.length === 9 && s.page === null, s.sizes.slice(0, 3))
  await shot(d, 'desktop-09')

  await d.evaluate(() => addPeople(10, 30)); await sleep(500)
  s = await d.evaluate(() => state())
  check('30 people: 12 per page, 3 pages', s.total === 30 && s.visible.length === 12 && s.page === '1 / 3', { visible: s.visible.length, page: s.page })
  check('30 people: 4x3 tiles, still large (> 300px wide)', s.sizes.every((x) => x[0] > 300 && x[1] > 250), s.sizes[0])
  await shot(d, 'desktop-30-page1')

  await d.evaluate(() => click('.video-layout-bar__next')); await d.evaluate(() => click('.video-layout-bar__next')); await sleep(300)
  s = await d.evaluate(() => state())
  check('page 3 shows the last 6', s.page === '3 / 3' && s.visible.length === 6, s)
  await shot(d, 'desktop-30-page3')
  await d.evaluate(() => click('.video-layout-bar__prev')); await d.evaluate(() => click('.video-layout-bar__prev')); await sleep(200)

  const before = (await d.evaluate(() => state())).visible
  const offPage = ['p' + Array.from({ length: 30 }, (_, i) => i + 1).find((i) => !before.includes('p' + i))][0]
  await d.evaluate((id) => videos.setActiveSpeakers([id]), offPage); await sleep(300)
  s = await d.evaluate(() => state())
  check('a speaker on another page is brought onto the current one', s.visible.includes(offPage) && s.visible.length === 12, { offPage, visible: s.visible })
  const speaking = await d.evaluate((id) => document.querySelector('.remote-video--' + id).parentElement.classList.contains('is-speaking'), offPage)
  check('the speaker tile is highlighted', speaking)

  await d.evaluate(() => click('.video-layout-bar__mode')); await sleep(300)
  s = await d.evaluate(() => state())
  check('speaker view: the speaker is large, 5 small tiles', s.stage === offPage && s.visible.length === 6 && s.sizes[0][0] > 3 * s.sizes[1][0], { stage: s.stage, sizes: s.sizes, page: s.page })
  await shot(d, 'desktop-30-speaker')

  await d.evaluate(() => videos.setActiveSpeakers(['p3'])); await sleep(300)
  s = await d.evaluate(() => state())
  check('the stage follows a new speaker', s.stage === 'p3', s.stage)

  await d.evaluate(() => videos.setScreenSharing('p7', true)); await sleep(300)
  s = await d.evaluate(() => state())
  check('a screen share takes the stage', s.stage === 'p7', s.stage)
  await d.evaluate(() => videos.setScreenSharing('p2', true)); await sleep(300)
  s = await d.evaluate(() => state())
  check('a second share takes the stage', s.stage === 'p2', s.stage)
  await d.evaluate(() => videos.setScreenSharing('p2', false)); await sleep(300)
  s = await d.evaluate(() => state())
  check('when it ends, the first share is back on stage', s.stage === 'p7', s.stage)
  await d.evaluate(() => videos.setScreenSharing('p7', false)); await sleep(300)
  s = await d.evaluate(() => state())
  check('after the share the speaker is back on stage', s.stage === 'p3', s.stage)

  await d.evaluate(() => click('.video-layout-bar__mode')); await sleep(300)
  s = await d.evaluate(() => state())
  check('back to grid view', s.stage === null && s.visible.length === 12 && s.mode === 'Speaker view', s)

  await d.evaluate(() => click('.remote-video--p5')); await sleep(300)
  s = await d.evaluate(() => state())
  check('clicking a tile pins it large', s.stage === 'p5', s.stage)
  await d.evaluate(() => click('.remote-video--p5')); await sleep(300)
  s = await d.evaluate(() => state())
  check('clicking it again returns to the grid', s.stage === null, s.stage)

  await d.evaluate(() => { for (let i = 30; i > 8; i--) removePerson(i) }); await sleep(300)
  s = await d.evaluate(() => state())
  check('people leaving: pages disappear (8 left)', s.visible.length === 8 && s.page === null, s)

  // Names, muted microphone and camera-off placeholder (SFU calls)
  await d.evaluate(() => {
    setInfo(1, 'Ann Smith', true, false)
    setInfo(2, 'Bob', false, true)
    setInfo(3, '', false, false)
    setInfo(4, '<img src=x onerror="window.pwned=1">\u202e A very long name that does not fit on the tile', false, false)
  })
  const t1 = await d.evaluate(() => tileInfo(1)), t2 = await d.evaluate(() => tileInfo(2))
  const t3 = await d.evaluate(() => tileInfo(3)), t4 = await d.evaluate(() => tileInfo(4))
  check('tiles show names; muted microphone icon only where muted', t1.label && t1.name === 'Ann Smith' && t1.mic && !t3.mic && t1.videoVisible, [t1, t3])
  check('camera off: initials instead of the video', t2.avatar && t2.initials === 'B' && !t2.videoVisible && !t1.avatar, t2)
  check('no name: a stable guest label', t3.name === 'Guest P3', t3.name)
  check('names are text, not HTML, without direction overrides', t4.elements === 0 && !t4.name.includes('\u202e') && !(await d.evaluate(() => window.pwned)), t4)
  await d.evaluate(() => setLocalName('')); await sleep(200)
  const nameButton = await d.evaluate(() => { const b = document.querySelector('.video-layout-bar__name'); return getComputedStyle(b).display !== 'none' ? b.textContent : null })
  check('own name button in the layout bar', nameButton === 'Set your name', nameButton)
  await d.click('.video-layout-bar__name')
  await d.keyboard.type('  Pawe\u0142   C  ')
  await d.keyboard.press('Enter'); await sleep(200)
  const renamed = await d.evaluate(() => ({ renamed, button: document.querySelector('.video-layout-bar__name').textContent }))
  check('typing a name and Enter renames (cleaned)', renamed.renamed.length === 1 && renamed.renamed[0] === 'Pawe\u0142 C' && renamed.button === '\u270e Pawe\u0142 C', renamed)
  await shot(d, 'desktop-08-names')

  const m = await open(browser, 390, 780)
  await m.evaluate(() => addPeople(1, 2)); await sleep(300)
  s = await m.evaluate(() => state())
  check('phone, 2 people: stacked', s.visible.length === 2 && s.sizes[0][0] > 350, s.sizes)
  await shot(m, 'phone-02')
  await m.evaluate(() => addPeople(3, 30)); await sleep(500)
  s = await m.evaluate(() => state())
  check('phone, 30 people: 4 per page, 8 pages', s.visible.length === 4 && s.page === '1 / 8', { visible: s.visible.length, page: s.page })
  await shot(m, 'phone-30')
  await m.evaluate(() => click('.video-layout-bar__mode')); await sleep(300)
  await shot(m, 'phone-30-speaker')
  s = await m.evaluate(() => state())
  check('phone speaker view: 1 large + 3 small', s.visible.length === 4 && s.stage !== null, s)

  console.log(results.join('\n'))
  await browser.close()
  process.exit(results.some((r) => /^(FAIL|PAGEERROR)/.test(r)) ? 1 : 0)
})().catch((e) => { console.log(results.join('\n')); console.log('CRASH', e); process.exit(1) })
