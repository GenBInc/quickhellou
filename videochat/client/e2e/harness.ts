// Test page for SfuCall: e2e/run.sh loads it in headless Chrome (not part of the app).
import { SfuCall, loadLiveKit } from '../src/ts/com/quickhellou/application/controller/SfuCall'
import { CallEvent } from '../src/ts/com/quickhellou/CallEvent'
import { MediaCommunication } from '../src/ts/com/quickhellou/application/controller/MediaCommunication'

const w: any = window
w.log = []
w.tiles = {}
w.chat = []
w.chatFiles = []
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
  call.addEventListener(CallEvent.REMOTE_TEXT_CHAT_MESSAGE, (m: any) => w.chat.push(m), null)
  call.addEventListener(CallEvent.REMOTE_CHAT_FILE, (f: any) => w.chatFiles.push({ id: f.id, from: f.from, name: f.name, size: f.size, progress: f.progress, blobSize: f.blob ? f.blob.size : null }), null)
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
    audioTrackId: s && s.getAudioTracks()[0] ? s.getAudioTracks()[0].id : null,
  }
}

// A shared tab's sound: a tone, as a track like getDisplayMedia gives.
w.toneTrack = () => {
  const ctx = new AudioContext()
  const osc = ctx.createOscillator(); const dest = ctx.createMediaStreamDestination()
  osc.connect(dest); osc.start()
  return dest.stream.getAudioTracks()[0]
}

// Screen sound plays from its own hidden element, not from the tile.
w.screenAudio = () => [...document.querySelectorAll('[data-qh-screen-audio]')].map((e: any) =>
  e.srcObject ? e.srcObject.getAudioTracks().map((t: any) => t.readyState).join(',') : 'no-stream')

// getDisplayMedia with a tab's sound: Chrome lists the audio track first.
w.displayTrackKinds = (audioFirst: boolean) => {
  const c = document.createElement('canvas'); c.width = 64; c.height = 64
  const video = (c as any).captureStream(1).getVideoTracks()[0]
  const audio = w.toneTrack()
  const stream = new MediaStream(audioFirst ? [audio, video] : [video, audio])
  const picked = MediaCommunication.displayTracks(stream)
  return { first: stream.getTracks()[0].kind, video: picked.video && picked.video.kind, audio: picked.audio && picked.audio.kind }
}

w.startScreen = async () => {
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720
  const ctx = c.getContext('2d')
  setInterval(() => { ctx.fillStyle = '#' + Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0'); ctx.fillRect(0, 0, 1280, 720) }, 100)
  const track = (c as any).captureStream(10).getVideoTracks()[0]
  await w.call.addDisplayMediaTracks(track, w.toneTrack())
}

w.tryJoin = async (url: string, token: string) => {
  const call = new SfuCall(() => null)
  w.lastCall = call
  try { await call.join(url, token); return 'joined' } catch (e) { return 'full=' + (await SfuCall.isRoomFull(url, token, e)) + ' ' + e.message }
}
w.__Sfu = SfuCall

// TURN-only call (turn-tls-test.js): ICE may use relay candidates only, so
// media must go through the TURN server LiveKit advertises.
w.relayJoin = async (url: string, token: string) => {
  const lk = await loadLiveKit()
  const room = new lk.Room()
  room.on(lk.RoomEvent.TrackSubscribed, (track: any) => {
    const el = track.attach(); el.muted = true; document.body.appendChild(el); w.relayVideo = el
  })
  await room.connect(url, token, { rtcConfig: { iceTransportPolicy: 'relay' } })
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { width: 640, height: 360 } })
  await room.localParticipant.publishTrack(stream.getVideoTracks()[0], { source: lk.Track.Source.Camera })
  w.relayRoom = room
  const engine: any = (room as any).engine
  w.relayIceServers = (engine.pcManager.publisher.pc || engine.pcManager.publisher._pc).getConfiguration().iceServers.map((s: any) => s.urls)
  return true
}
w.relayState = async () => {
  const engine: any = w.relayRoom.engine
  const used: string[] = []
  // One peer connection, or a publisher and a subscriber one.
  for (const t of [engine.pcManager.publisher, engine.pcManager.subscriber].filter(Boolean)) {
    const pc: RTCPeerConnection = t.pc || t._pc
    const stats: any = await pc.getStats()
    stats.forEach((r: any) => {
      if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
        const local = stats.get(r.localCandidateId)
        used.push(local.candidateType + '/' + (local.relayProtocol || local.protocol))
      }
    })
  }
  const v: HTMLVideoElement = w.relayVideo
  return { used, width: v ? v.videoWidth : 0, iceServers: w.relayIceServers }
}
