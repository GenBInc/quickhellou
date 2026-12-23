// Browser test of the mesh (browser-to-browser) call path, started by
// e2e/run.sh:
// 1. ICE restart: two peers in headless Chrome lose the network for 15 s
//    (iptables); the initiator restarts ICE and media flows again.
// 2. Signalling reconnect: the page's collider websocket drops; it reopens
//    and registers again by itself, and messages reach it afterwards.
// Chrome is driven over a pipe, so cutting the network does not cut the test.
const puppeteer = require('puppeteer')
const crypto = require('crypto')
const { execSync } = require('child_process')
const http = require('http'), fs = require('fs'), path = require('path')

const COLLIDER = process.env.COLLIDER_WS
const SECRET = process.env.COLLIDER_SECRET
// Same as goserver/src/collider/tokens.go and videochat/views/security.py.
const clientToken = (rid, cid) => crypto.createHmac('sha256', SECRET).update('client:' + rid + '/' + cid).digest('hex').slice(0, 32)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail) => { results.push((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')) }
const network = (on) => execSync(on
  ? 'iptables -D INPUT -j DROP; iptables -D OUTPUT -j DROP'
  : 'iptables -I INPUT -j DROP; iptables -I OUTPUT -j DROP')

http.createServer((req, res) => {
  const f = req.url === '/' ? 'mesh.html' : req.url.slice(1)
  fs.readFile(path.join(__dirname, f), (e, d) => { if (e) { res.writeHead(404); res.end() } else { res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(d) } })
}).listen(8000)

async function waitFor(page, fn, arg, ms) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { const v = await page.evaluate(fn, arg); if (v) return v; await sleep(300) }
  return null
}

;(async () => {
  const browser = await puppeteer.launch({ pipe: true, args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  const page = await browser.newPage()
  page.on('pageerror', (e) => results.push('PAGEERROR ' + e.message))
  await page.goto('http://localhost:8000/')

  // 1. ICE restart
  await page.evaluate(() => startPair())
  const up = await waitFor(page, async () => { const s = await pairState(); return s.iceA === 'connected' && s.frames > 0 && s.width > 0 ? s : null }, null, 20000)
  check('mesh peers connect and play video', !!up, up || await page.evaluate(() => pairState()))
  network(false)
  const down = await waitFor(page, async () => { const s = await pairState(); return /disconnected|failed/.test(s.iceA) ? s : null }, null, 15000)
  check('cutting the network breaks the connection', !!down, down || await page.evaluate(() => pairState()))
  await sleep(10000) // past the first restart attempt (3 s after "disconnected")
  network(true)
  const back = await waitFor(page, async (before) => {
    const s = await pairState()
    return /connected|completed/.test(s.iceA) && s.ufrag !== before.ufrag && s.frames > before.frames + 30 ? s : null
  }, up, 40000)
  check('it comes back by an ICE restart (new ICE credentials) and video plays again', !!back, back || await page.evaluate(() => pairState()))

  // 2. Signalling reconnect
  const room = 'mesh-ws-room'
  await page.evaluate((u, r, t) => startSignaling(u, r, 'c1', t), COLLIDER, room, clientToken(room, 'c1'))
  const other = await browser.newPage()
  await other.goto('http://localhost:8000/')
  await other.evaluate((u, r, t) => startOther(u, r, 'c2', t), COLLIDER, room, clientToken(room, 'c2'))
  await sleep(300)
  await other.evaluate(() => otherSend('c1', 'hello-before'))
  check('the page gets messages over the collider', !!(await waitFor(page, () => messages.includes('hello-before'), null, 5000)))
  await page.evaluate(() => dropSignaling())
  const reopened = await waitFor(page, () => isSignalingOpen(), null, 10000)
  check('a dropped signalling channel reopens by itself', !!reopened)
  await sleep(500)
  await other.evaluate(() => otherSend('c1', 'hello-after'))
  const after = await waitFor(page, () => messages.includes('hello-after') ? messages : null, null, 5000)
  check('...registered again: messages reach the page after the reconnect', !!after, after || await page.evaluate(() => messages))
  check('...and the call was not ended', (await page.evaluate(() => callEnded)) === 0)

  console.log(results.join('\n'))
  await browser.close()
  process.exit(results.some((r) => /^(FAIL|PAGEERROR)/.test(r)) ? 1 : 0)
})().catch((e) => { try { network(true) } catch (x) {} console.log(results.join('\n')); console.log('CRASH', e); process.exit(1) })
