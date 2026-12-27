// Browser test of the SFU client: headless Chrome tabs with fake cameras
// join one LiveKit room through SfuCall. Started by e2e/run.sh.
const puppeteer = require('puppeteer')
const crypto = require('crypto')
const http = require('http'), fs = require('fs'), path = require('path')

const URL = process.env.LIVEKIT_URL
// Same token format as videochat/pyserver/videochat/views/livekit.py.
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
function token(identity, name) {
  const now = Math.floor(Date.now() / 1000)
  const body = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({
    iss: process.env.LIVEKIT_API_KEY, sub: identity, nbf: now, exp: now + 600, ...(name ? { name } : {}),
    video: { roomJoin: true, room: 'e2e-room', canPublish: true, canSubscribe: true, canPublishData: true, canUpdateOwnMetadata: true },
  })
  return body + '.' + crypto.createHmac('sha256', process.env.LIVEKIT_API_SECRET).update(body).digest('base64url')
}
const tokens = { 'client-a': token('client-a', 'Ann'), 'client-b': token('client-b', 'Bob'), 'client-c': token('client-c') }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const check = (name, ok, detail) => { results.push((ok ? 'PASS ' : 'FAIL ') + name + (detail ? '  ' + JSON.stringify(detail) : '')) }

http.createServer((req, res) => {
  const f = req.url === '/' ? 'index.html' : req.url.slice(1)
  fs.readFile(path.join(__dirname, f), (e, d) => { if (e) { res.writeHead(404); res.end() } else { res.writeHead(200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }); res.end(d) } })
}).listen(8000)

async function waitFor(page, fn, arg, ms = 20000) {
  await page.bringToFront()
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { const v = await page.evaluate(fn, arg); if (v) return v; await sleep(300) }
  return null
}

;(async () => {
  const browser = await puppeteer.launch({ args: ['--no-sandbox', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'] })
  const a = await browser.newPage(), b = await browser.newPage(), c = await browser.newPage()
  for (const p of [a, b, c]) { p.on('pageerror', (e) => results.push('PAGEERROR ' + e.message)); await p.goto('http://localhost:8000/') }

  const countA = await a.evaluate((u, t) => startParticipant(u, t), URL, tokens['client-a'])
  check('A joins an empty room (count 1)', countA === 1, countA)
  check('A is told it is alone (CALLER_STARTED)', await a.evaluate(() => log.includes('caller_started')))

  const countB = await b.evaluate((u, t) => startParticipant(u, t), URL, tokens['client-b'])
  check('B joins (count 2)', countB === 2, countB)
  check('B knows A was there before it', await b.evaluate(() => present.includes('client-a')))

  const camA = await waitFor(a, () => { const s = tileState('client-b'); return s && s.readyState >= 2 && s.width > 0 ? s : null })
  check('A plays B camera in B tile', !!camA, camA)
  check('A tile has B audio too', !!camA && camA.tracks.includes('audio:live'), camA && camA.tracks)
  const camB = await waitFor(b, () => { const s = tileState('client-a'); return s && s.readyState >= 2 && s.width > 0 ? s : null })
  check('B plays A camera', !!camB, camB)
  check('A was not counted as present for itself', await a.evaluate(() => present.length === 0))

  // Names and muted state on the tiles
  check('A sees B name from the token', await a.evaluate(() => names['client-b'] === 'Bob'))
  check('B sees A name (A was there first)', await b.evaluate(() => names['client-a'] === 'Ann'))
  const info0 = await waitFor(a, () => infos['client-b'])
  check('A gets B info: nothing muted', !!info0 && !info0.audioMuted && !info0.videoMuted, info0)
  await b.evaluate(() => call.setDisplayName('Bob Builder'))
  const renamed = await waitFor(a, () => infos['client-b'] && infos['client-b'].displayName === 'Bob Builder' ? infos['client-b'] : null)
  check('A sees B rename during the call', !!renamed, renamed || await a.evaluate(() => infos['client-b']))
  await b.evaluate(() => { call.toggleAudioMute(); call.toggleVideoMute() })
  const muted = await waitFor(a, () => { const i = infos['client-b']; return i && i.audioMuted && i.videoMuted ? i : null })
  check('A sees B microphone and camera muted', !!muted, muted || await a.evaluate(() => infos['client-b']))
  check('B muting keeps its own tracks alive (preview)', await b.evaluate(() => call['localStream'].getTracks().every((t) => t.readyState === 'live' && !t.enabled)))
  await b.evaluate(() => { call.toggleAudioMute(); call.toggleVideoMute() })
  const unmuted = await waitFor(a, () => { const i = infos['client-b']; return i && !i.audioMuted && !i.videoMuted ? i : null })
  check('A sees B unmuted again', !!unmuted, unmuted || await a.evaluate(() => infos['client-b']))
  const playing = await waitFor(a, () => { const s = tileState('client-b'); return s && s.readyState >= 2 && s.width > 0 ? s : null })
  check('A plays B camera after unmute', !!playing, playing)

  // The SDK is a separate bundle, loaded on demand
  const chunks = await a.evaluate(() => performance.getEntriesByType('resource').map((r) => r.name).filter((u) => /\/chunks\//.test(u)))
  check('LiveKit SDK came as its own chunk', chunks.length === 1, chunks)
  const main = fs.readFileSync('/dist/js/quickhellou.js', 'utf8')
  const appChunks = fs.readdirSync('/dist/js/chunks')
  // Chunks: the LiveKit SDK, and the QR code library of the invitation (InviteQr.ts).
  const sdkChunks = appChunks.filter((name) => /RoomEvent|participantConnected/.test(fs.readFileSync('/dist/js/chunks/' + name, 'utf8')))
  check('App bundle has no LiveKit SDK; it is in dist/js/chunks', !/livekit-client|RoomEvent\.ParticipantConnected|"participantConnected"/.test(main) && sdkChunks.length === 1 && appChunks.every((name) => /^\w+\.[0-9a-f]{8}\.js$/.test(name)), { mainKB: Math.round(main.length / 1024), appChunks })

  await b.evaluate(() => call.broadcast('text_chat_message', 'hello <b>A</b>'))
  const chat = await waitFor(a, () => chat.length ? chat : null)
  check('A receives B chat message, with B\'s name', !!chat && chat[0].text === 'hello <b>A</b>' && chat[0].from === 'Bob Builder', chat)

  // A chat file goes through the SFU (byte stream) with progress.
  const sentFile = await b.evaluate(() => call.sendChatFile(new File([new Uint8Array(400 * 1024).fill(9)], 'notes.bin', { type: 'application/octet-stream' }), () => {}).then(() => 'ok', (e) => String(e)))
  const files = await waitFor(a, () => chatFiles.some((f) => f.blobSize !== null) ? chatFiles : null)
  const done = files && files.find((f) => f.blobSize !== null)
  check('A receives B chat file whole, with B\'s name', sentFile === 'ok' && !!done && done.blobSize === 400 * 1024 && done.name === 'notes.bin' && done.from === 'Bob Builder', { sentFile, last: done, events: files && files.length })

  // Screen sharing (with a tab's sound)
  const kinds = await a.evaluate(() => displayTrackKinds(true))
  check('Share picks the screen even when the audio track comes first', kinds.video === 'video' && kinds.audio === 'audio', kinds)
  const micB = await a.evaluate(() => tileState('client-b').audioTrackId)
  // On stage the share is large: A gets the sharp layer.
  await a.evaluate(() => { const v = tiles['client-b']; v.style.width = '1280px'; v.style.height = '720px' })
  await b.evaluate(() => startScreen())
  const scr = await waitFor(a, (id) => { const s = tileState('client-b'); return s && s.width === 1280 && s.videoTrackId !== id ? s : null }, camA && camA.videoTrackId)
  check('A shows B screen share (1280x720) instead of camera', !!scr, scr || await a.evaluate(() => tileState('client-b')))
  const layers = await b.evaluate(() => { const p = call['displayPublication']; return p && p.track && p.track.sender ? p.track.sender.getParameters().encodings.length : 0 })
  check('B sends the screen as simulcast (sharp + light layer)', layers === 2, layers)
  await a.evaluate(() => { const v = tiles['client-b']; v.style.width = '320px'; v.style.height = '180px' })
  const small = await waitFor(a, () => { const s = tileState('client-b'); return s && s.width > 0 && s.width <= 640 ? s : null })
  check('A small tile gets the light screen layer (640x360)', !!small, small || await a.evaluate(() => tileState('client-b')))
  const sound = await waitFor(a, () => { const s = screenAudio(); return s.length === 1 && s[0] === 'live' ? s : null })
  check('A plays B tab sound from its own element', !!sound, await a.evaluate(() => screenAudio()))
  const micKept = await a.evaluate(() => tileState('client-b').audioTrackId)
  check('B microphone still plays in B tile during the share', !!micB && micKept === micB, { micB, micKept })

  await b.evaluate(() => call.stopDisplayMedia())
  const back = await waitFor(a, (id) => { const s = tileState('client-b'); return s && s.videoTrackId === id && s.width > 0 && s.readyState >= 2 ? s : null }, camA && camA.videoTrackId)
  check('A shows B camera again after sharing ends', !!back, back || await a.evaluate(() => tileState('client-b')))
  const soundGone = await waitFor(a, () => screenAudio().length === 0 ? 'gone' : null)
  check('B tab sound stops with the share', soundGone === 'gone', await a.evaluate(() => screenAudio()))
  check('B stopped its capture tracks', await b.evaluate(() => !call['displayTrack'] && !call['displayAudioTrack']))

  await a.evaluate(() => { const v = tiles['client-b']; v.style.width = '1280px'; v.style.height = '720px' })
  const big = await waitFor(a, () => { const s = tileState('client-b'); return s && s.width === 640 ? s : null })
  check('A big tile gets B full 640x360 camera (adaptive stream)', !!big, big || await a.evaluate(() => tileState('client-b')))
  await a.evaluate(() => { tiles['client-b'].style.display = 'none' })
  const paused = await waitFor(a, () => { const p = call['room'].remoteParticipants.get('client-b').getTrackPublication('camera'); return p && p.isEnabled === false ? 'paused' : null })
  check('A hidden tile pauses B video (no download)', paused === 'paused', paused)
  await a.evaluate(() => { tiles['client-b'].style.display = '' })

  const full = await c.evaluate((u, t) => tryJoin(u, t), URL, tokens['client-c'])
  check('C is refused in a full room (limit 2) and it is recognised', /^full=true/.test(full), full)

  const down = await c.evaluate((t) => tryJoin('ws://nothing-listens-here.invalid:7880', t), tokens['client-c'])
  check('An unreachable server is not taken for a full room', /^full=false/.test(down), down)

  await b.evaluate(() => call.hangup(true))
  const hung = await waitFor(a, () => hangups.length ? hangups : null)
  check('A gets REMOTE_HANGUP for B', !!hung && hung[0] === 'client-b', hung)
  check('B hangup is not reported as a dropped connection', !(await b.evaluate(() => log.some((l) => l.startsWith('error')))))

  // Two people take the last place (limit 2, A is in) at the same moment:
  // one gets in, the other is told the room is full (not a generic error).
  let raceOk = 0
  const races = []
  for (let i = 0; i < 3; i++) {
    const [d, e] = await Promise.all([browser.newPage(), browser.newPage()])
    for (const p of [d, e]) await p.goto('http://localhost:8000/')
    const r = await Promise.all([
      d.evaluate((u, t) => tryJoin(u, t), URL, token('race-d' + i)),
      e.evaluate((u, t) => tryJoin(u, t), URL, token('race-e' + i)),
    ])
    races.push(r)
    if (r.filter((x) => x === 'joined').length === 1 && r.filter((x) => /^full=true/.test(x)).length === 1) raceOk++
    for (const p of [d, e]) { await p.evaluate(() => lastCall.hangup()); await p.close() } // the winner leaves
    await sleep(1500)
  }
  check('Race for the last place: one joins, the other gets the full room page', raceOk === 3, races)

  results.push('log A: ' + JSON.stringify(await a.evaluate(() => log)))
  console.log(results.join('\n'))
  await browser.close()
  process.exit(results.some((r) => /^(FAIL|PAGEERROR)/.test(r)) ? 1 : 0)
})().catch((e) => { console.log(results.join('\n')); console.log('CRASH', e); process.exit(1) })
