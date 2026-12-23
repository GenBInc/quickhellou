// TURN over TLS on 443/tcp through the SNI router (livekit/sni-router.cfg):
// two browsers that may only use relay candidates call each other through
// turns:turn.qhellou.com:443, and HTTPS on the same port still reaches
// Apache with the real client address. Started by e2e/run.sh.
const puppeteer = require('puppeteer')
const crypto = require('crypto')
const http = require('http'), fs = require('fs'), path = require('path')

const URL = process.env.LIVEKIT_URL
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
function token(identity) {
  const now = Math.floor(Date.now() / 1000)
  const body = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({
    iss: process.env.LIVEKIT_API_KEY, sub: identity, nbf: now, exp: now + 600,
    video: { roomJoin: true, room: 'turn-room', canPublish: true, canSubscribe: true },
  })
  return body + '.' + crypto.createHmac('sha256', process.env.LIVEKIT_API_SECRET).update(body).digest('base64url')
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail) => { results.push((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? '  ' + JSON.stringify(detail) : '')) }

http.createServer((req, res) => {
  const f = req.url === '/' ? 'index.html' : req.url.slice(1)
  fs.readFile(path.join(__dirname, f), (e, d) => { if (e) { res.writeHead(404); res.end() } else { res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(d) } })
}).listen(8000)

;(async () => {
  // Through the router to Apache (SNI qhellou.com): the real vhost proxies
  // /rtc to LiveKit, which refuses a request without a token (401).
  const https = require('https')
  const viaApache = await new Promise((resolve) => {
    https.get({ host: 'qhellou.com', port: 443, path: '/rtc/validate', rejectUnauthorized: false }, (r) => resolve(r.statusCode)).on('error', (e) => resolve(String(e)))
  })
  check('HTTPS on 443 still reaches Apache and its /rtc proxy (401 from LiveKit)', viaApache === 401, viaApache)

  // Chrome checks the TURN server's certificate; the test one is self-signed
  // (on the server it is the Let's Encrypt one, which includes the TURN name).
  const browser = await puppeteer.launch({ args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--ignore-certificate-errors'] })
  const a = await browser.newPage(), b = await browser.newPage()
  for (const p of [a, b]) { p.on('pageerror', (e) => results.push('PAGEERROR ' + e.message)); await p.goto('http://localhost:8000/') }
  await a.evaluate((u, t) => relayJoin(u, t), URL, token('relay-a'))
  await b.evaluate((u, t) => relayJoin(u, t), URL, token('relay-b'))
  const servers = await a.evaluate(() => relayIceServers)
  check('LiveKit advertises TURN/TLS on 443 for the TURN name', JSON.stringify(servers).includes('turns:turn.qhellou.com:443?transport=tcp'), servers)
  let state = null
  for (let i = 0; i < 40; i++) {
    await a.bringToFront()
    state = await a.evaluate(() => relayState())
    if (state.width > 0 && state.used.length >= 1) break
    await sleep(500)
  }
  check('Relay-only call: A receives B video', state.width > 0, state)
  check('...and every connection is relayed over TLS', state.used.length >= 1 && state.used.every((u) => u === 'relay/tls'), state.used)

  console.log(results.join('\n'))
  await browser.close()
  process.exit(results.some((r) => /^(FAIL|PAGEERROR)/.test(r)) ? 1 : 0)
})().catch((e) => { console.log(results.join('\n')); console.log('CRASH', e); process.exit(1) })
