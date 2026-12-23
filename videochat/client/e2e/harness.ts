// Test page for SfuCall: e2e/run.sh loads it in headless Chrome (not part of the app).
import { SfuCall } from '../src/ts/com/quickhellou/application/controller/SfuCall'
import { CallEvent } from '../src/ts/com/quickhellou/CallEvent'

const w: any = window
w.log = []
w.tiles = {}
w.chat = []
w.hangups = []
w.infos = {}
w.names = {}

w.startParticipant = async (url: string, token: string) => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: 640, height: 360 } })
  const call = new SfuCall((identity: string) => w.tiles[identity] || null)
  w.call = call
  call.addEventListener(CallEvent.REMOTE_CLIENT_REGISTERED, (o: any) => {
    const v = document.createElement('video')
    v.autoplay = true; v.playsInline = true; v.muted = true
    v.style.width = '320px'; v.style.height = '180px'
    document.body.appendChild(v)
    w.tiles[o.clientId] = v
    w.names[o.clientId] = o.displayName
    w.log.push('registered ' + o.clientId)
  }, null)
  call.addEventListener(CallEvent.REMOTE_PARTICIPANT_INFO, (info: any) => { w.infos[info.sessionId] = info }, null)
  call.addEventListener(CallEvent.REMOTE_STREAM_ADDED, (d: any) => w.log.push('stream ' + d.sessionId), null)
  call.addEventListener(CallEvent.REMOTE_TEXT_CHAT_MESSAGE, (m: string) => w.chat.push(m), null)
  call.addEventListener(CallEvent.REMOTE_HANGUP, (id: string) => w.hangups.push(id), null)
  call.addEventListener(CallEvent.CALLER_STARTED, () => w.log.push('caller_started'), null)
  call.addEventListener(CallEvent.ERROR, (e: any) => w.log.push('error ' + e), null)
  call.setLocalStream(stream)
  w.present = []
  const count = await call.connect(url, token, (id: string) => w.present.push(id))
  return count
}

w.tileState = (identity: string) => {
  const v: HTMLVideoElement = w.tiles[identity]
  if (!v) return null
  const s = v.srcObject as MediaStream
  return {
    readyState: v.readyState, width: v.videoWidth, height: v.videoHeight,
    tracks: s ? s.getTracks().map((t) => t.kind + ':' + t.readyState) : [],
    videoTrackId: s && s.getVideoTracks()[0] ? s.getVideoTracks()[0].id : null,
  }
}

w.startScreen = async () => {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720
  const ctx = c.getContext('2d')
  setInterval(() => { ctx.fillStyle = '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'); ctx.fillRect(0, 0, 1280, 720) }, 100)
  const track = (c as any).captureStream(10).getVideoTracks()[0]
  await w.call.addDisplayMediaTracks(track)
}

w.tryJoin = async (url: string, token: string) => {
  const call = new SfuCall(() => null)
  w.lastCall = call
  try { await call.join(url, token); return 'joined' } catch (e) { return 'full=' + (await SfuCall.isRoomFull(url, token, e)) + ' ' + e.message }
}
w.__Sfu = SfuCall
