// Test page for the tile layout (RemoteVideos + VideoGrid): e2e/run.sh.
import { RemoteVideos } from '../src/ts/com/quickhellou/application/RemoteVideos'
import { RegisterOptions } from '../src/ts/com/quickhellou/application/model/RegisterOptions'

const w: any = window
const colors = ['#e53935', '#8e24aa', '#3949ab', '#039be5', '#00897b', '#7cb342', '#fdd835', '#fb8c00', '#6d4c41', '#546e7a']

function fakeStream(label: string, i: number, width = 640, height = 360): MediaStream {
  const c = document.createElement('canvas'); c.width = width; c.height = height
  const ctx = c.getContext('2d')
  const draw = () => {
    ctx.fillStyle = colors[i % colors.length]; ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#fff'; ctx.font = `bold ${Math.round(height / 4)}px sans-serif`
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(label, width / 2, height / 2)
  }
  draw(); setInterval(draw, 200)
  return (c as any).captureStream(5)
}

w.videos = RemoteVideos.getInstance()
w.addPeople = (from: number, to: number) => {
  for (let i = from; i <= to; i++) {
    const id = 'p' + i
    const o = new RegisterOptions(); o.clientId = id; o.sessionId = id
    w.videos.addRemoteVideo(o)
    const v = w.videos.get(id).element as HTMLVideoElement
    v.srcObject = fakeStream(String(i), i)
    v.classList.add('active')
  }
}
w.removePerson = (i: number) => w.videos.removeRemoteVideo('p' + i)
w.state = () => {
  const tiles = Array.from(document.querySelectorAll('.remote-video-wrap')) as HTMLElement[]
  const visible = tiles.filter((t) => getComputedStyle(t).display !== 'none')
  const bar = document.querySelector('.video-layout-bar') as HTMLElement
  const r = (e: Element) => { const b = e.getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)] }
  return {
    total: tiles.length,
    visible: visible.map((t) => (t.querySelector('video').className.match(/remote-video--(\w+)/) || [])[1]),
    sizes: visible.map(r),
    stage: (document.querySelector('.remote-video-wrap.is-stage video') || { className: '' }).className.replace(/.*remote-video--(\w+).*/, '$1') || null,
    page: bar && getComputedStyle(bar).display !== 'none' && getComputedStyle(bar.querySelector('.video-layout-bar__page')).display !== 'none'
      ? bar.querySelector('.video-layout-bar__page').textContent : null,
    mode: bar ? bar.querySelector('.video-layout-bar__mode').textContent : null,
  }
}
w.click = (sel: string) => (document.querySelector(sel) as HTMLElement).click()
w.renamed = []
w.setInfo = (i: number, displayName: string, audioMuted: boolean, videoMuted: boolean) =>
  w.videos.setParticipantInfo({ sessionId: 'p' + i, displayName, audioMuted, videoMuted })
w.tileInfo = (i: number) => {
  const wrap = document.querySelector('.remote-video--p' + i + '--wrap') as HTMLElement
  const shown = (sel: string) => { const e = wrap.querySelector(sel) as HTMLElement; return !!e && getComputedStyle(e).display !== 'none' }
  return {
    name: wrap.querySelector('.remote-video-label__name').textContent,
    label: shown('.remote-video-label'), mic: shown('.remote-video-label__mic'), avatar: shown('.remote-video-avatar'),
    initials: wrap.querySelector('.remote-video-avatar').textContent,
    videoVisible: getComputedStyle(wrap.querySelector('video')).visibility !== 'hidden',
    elements: wrap.querySelectorAll('img, script').length,
  }
}
w.setLocalName = (name: string) => w.videos.setLocalName(name, (n: string) => { w.renamed.push(n); w.videos.setLocalName(n) })
