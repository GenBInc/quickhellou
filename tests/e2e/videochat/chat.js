const puppeteer = require('puppeteer');
const fs = require('fs');
const BASE = process.env.BASE || 'https://video.test:8080';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, info) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info === undefined ? '' : '  ' + JSON.stringify(info))); if (!ok) failed++; };
fs.writeFileSync('/tmp/report.pdf', Buffer.alloc(3 * 1024 * 1024 + 123, 7));
fs.writeFileSync('/tmp/evil.html', '<script>parent.pwned=1</script><h1>hi</h1>');
fs.writeFileSync('/tmp/huge.bin', Buffer.alloc(26 * 1024 * 1024, 1));
(async () => {
  const b = await puppeteer.launch({args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--ignore-certificate-errors']});
  const a = await b.newPage(); await a.setViewport({width: 1280, height: 800});
  const errors = []; a.on('pageerror', (e) => errors.push('A ' + e.message));
  await a.goto(BASE + '/', {waitUntil: 'networkidle0'});
  await Promise.all([a.waitForNavigation(), a.click('.join-button.button--quick-talk')]);
  const link = a.url();
  await sleep(5000);
  await a.evaluate(() => { const c = [...document.querySelectorAll('.overlay-waiting button, .overlay-waiting a')].find(e => /close/i.test(e.textContent)); c && c.click(); });
  const ctx = await b.createBrowserContext();
  const g = await ctx.newPage(); await g.setViewport({width: 1280, height: 800});
  // The test reads received files with fetch(blob:); the page's CSP allows no
  // such fetch (a click on the download link is not affected).
  await g.setBypassCSP(true);
  g.on('pageerror', (e) => errors.push('G ' + e.message));
  await g.goto(link, {waitUntil: 'networkidle0'}); await sleep(800);
  await g.click('.confirm-join-button'); await sleep(7000);

  // 1. Text: Shift+Enter keeps a line break, Enter sends, links work.
  await a.evaluate(() => document.querySelector('.button--chat-window').click());
  check('A: chat opens', await a.evaluate(() => !document.querySelector('.text-chat-window').classList.contains('hidden')));
  check('A: attach button shown (group call)', await a.evaluate(() => !document.querySelector('.chat__attach').hidden));
  await a.focus('.chat__input');
  await a.keyboard.type('Hello there');
  await a.keyboard.down('Shift'); await a.keyboard.press('Enter'); await a.keyboard.up('Shift');
  await a.keyboard.type('see https://example.com/a?b=1&c=2.');
  await a.keyboard.press('Enter');
  await sleep(1500);
  check('A: input cleared after Enter', await a.evaluate(() => document.querySelector('.chat__input').value === ''));
  const gToast = await g.evaluate(() => { const t = document.querySelector('.chat-toast'); return {shown: t && !t.hidden, text: t && t.textContent}; });
  check('B: preview of the message while chat closed', gToast.shown && /Hello there/.test(gToast.text), gToast);
  check('B: unread badge 1', await g.evaluate(() => { const x = document.querySelector('.chat-badge'); return !x.hidden && x.textContent === '1'; }));
  await g.click('.chat-toast');
  await sleep(300);
  const gMsg = await g.evaluate(() => { const m = document.querySelector('.chat-msg--in'); return {from: m.querySelector('.chat-msg__from').textContent, text: m.querySelector('.chat-msg__bubble').innerText, href: (m.querySelector('a') || {}).href}; });
  check('B: message text with line break', gMsg.text === 'Hello there\nsee https://example.com/a?b=1&c=2.', gMsg.text);
  check('B: sender name is the tile name', /^Guest [0-9]+$/.test(gMsg.from), gMsg.from);
  check('B: link without the full stop', gMsg.href === 'https://example.com/a?b=1&c=2', gMsg.href);
  check('B: opening the chat clears the badge', await g.evaluate(() => document.querySelector('.chat-badge').hidden));

  // 2. Paste a screenshot (Ctrl+V in the message box).
  await a.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 320; c.height = 200;
    const x = c.getContext('2d'); x.fillStyle = '#4285f4'; x.fillRect(0, 0, 320, 200); x.fillStyle = '#fce509'; x.fillRect(40, 40, 120, 80);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'image.png', {type: 'image/png'}));
    const input = document.querySelector('.chat__input'); input.focus();
    input.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true}));
  });
  await sleep(300);
  const chip = await a.evaluate(() => [...document.querySelectorAll('.chat-chip__name')].map((e) => e.textContent));
  check('A: pasted screenshot waits as a chip with a time name', chip.length === 1 && /^Pasted image \d\d-\d\d-\d\d\.png$/.test(chip[0]), chip);
  check('A: send button enabled', await a.evaluate(() => !document.querySelector('.chat__send').disabled));
  await a.screenshot({path: '/out/chat-1-composer.png'});
  await a.keyboard.type('my screen');
  await a.keyboard.press('Enter');
  await g.waitForFunction(() => { const i = document.querySelector('.chat-image img'); return i && i.naturalWidth === 320; }, {timeout: 15000}).catch(() => {});
  const img = await g.evaluate(() => { const i = document.querySelector('.chat-image img'); return i ? {w: i.naturalWidth, alt: i.alt} : null; });
  check('B: picture shown in the chat', img && img.w === 320, img);
  check('B: text after the picture', await g.evaluate(() => [...document.querySelectorAll('.chat-msg--in .chat-msg__bubble')].pop().innerText === 'my screen'));
  check('A: sent picture shown too', await a.evaluate(() => !!document.querySelector('.chat-msg--out .chat-image img')));
  await g.click('.chat-image');
  await sleep(300);
  check('B: picture opens large', await g.evaluate(() => !document.querySelector('.chat-lightbox').hidden));
  await g.screenshot({path: '/out/chat-3-lightbox.png'});
  await g.keyboard.press('Escape');
  check('B: Escape closes it', await g.evaluate(() => document.querySelector('.chat-lightbox').hidden));

  // 3. Attach with the paperclip: a 3 MB file and an HTML file.
  const [chooser] = await Promise.all([a.waitForFileChooser(), a.click('.chat__attach')]);
  await chooser.accept(['/tmp/report.pdf', '/tmp/evil.html']);
  await sleep(300);
  check('A: two files waiting', await a.evaluate(() => document.querySelectorAll('.chat-chip').length === 2));
  await a.click('.chat__send');
  await g.waitForFunction(() => document.querySelectorAll('.chat-msg--in .chat-file__download').length >= 2, {timeout: 30000}).catch(() => {});
  const files = await g.evaluate(async () => Promise.all([...document.querySelectorAll('.chat-msg--in .chat-file__download')].map(async (l) => {
    const blob = await (await fetch(l.href)).blob(); return {name: l.download, size: blob.size, type: blob.type};
  })));
  check('B: 3 MB file arrives whole', files.some((f) => f.name === 'report.pdf' && f.size === 3 * 1024 * 1024 + 123), files);
  check('B: HTML file is a plain download, never a page', files.some((f) => f.name === 'evil.html' && f.type === 'application/octet-stream'), files);
  check('B: nothing ran', await g.evaluate(() => !window.pwned));
  await g.screenshot({path: '/out/chat-2-received.png'});

  // 4. Too big, and drag and drop on the call.
  const [chooser2] = await Promise.all([a.waitForFileChooser(), a.click('.chat__attach')]);
  await chooser2.accept(['/tmp/huge.bin']);
  await sleep(300);
  check('A: a 26 MB file is refused with a note', await a.evaluate(() => /larger than 25 MB/.test(document.querySelector('.chat__messages').textContent) && document.querySelectorAll('.chat-chip').length === 0));
  await g.evaluate(() => document.querySelector('.chat__close').click());
  await g.evaluate(() => {
    const dt = new DataTransfer(); dt.items.add(new File(['notes'], 'notes.txt', {type: 'text/plain'}));
    const video = document.querySelector('.column--video');
    video.dispatchEvent(new DragEvent('dragenter', {dataTransfer: dt, bubbles: true, cancelable: true}));
    window.__dropShown = !document.querySelector('.chat-drop').hidden;
    video.dispatchEvent(new DragEvent('drop', {dataTransfer: dt, bubbles: true, cancelable: true}));
  });
  await sleep(300);
  check('B: dragging files shows the drop hint', await g.evaluate(() => window.__dropShown));
  check('B: dropped file opens the chat and waits to be sent', await g.evaluate(() => !document.querySelector('.text-chat-window').classList.contains('hidden') && [...document.querySelectorAll('.chat-chip__name')].map((e) => e.textContent).join() === 'notes.txt'));

  // 5. Ctrl+V anywhere on the call (not in a text box).
  await g.evaluate(() => { document.querySelector('.chat__close').click(); document.activeElement && document.activeElement.blur();
    const dt = new DataTransfer(); dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'image.png', {type: 'image/png'}));
    document.body.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true})); });
  await sleep(300);
  check('B: Ctrl+V on the call opens the chat with the file', await g.evaluate(() => !document.querySelector('.text-chat-window').classList.contains('hidden') && document.querySelectorAll('.chat-chip').length === 2));
  // 6. Pasting text keeps working as text.
  await g.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'plain words'); dt.items.add(new File(['x'], 'image.png', {type: 'image/png'}));
    const input = document.querySelector('.chat__input'); input.focus();
    window.__textPasteKept = input.dispatchEvent(new ClipboardEvent('paste', {clipboardData: dt, bubbles: true, cancelable: true})); });
  check('B: pasting copied text is not turned into a file', await g.evaluate(() => window.__textPasteKept === true && document.querySelectorAll('.chat-chip').length === 2));
  await g.screenshot({path: '/out/chat-4-tray.png'});
  await g.setViewport({width: 390, height: 780}); await sleep(500); await g.screenshot({path: '/out/chat-5-phone.png'});
  check('no page errors', errors.length === 0, errors);
  await b.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log('CRASH', e.message); process.exit(2); });
