// Test page for the mesh (browser-to-browser) call path: e2e/mesh-test.js.
// Not part of the app.
import { PeerConnectionClient } from '../src/ts/com/quickhellou/PeerConnectionClient'
import { PeerConnectionClientEvent } from '../src/ts/com/quickhellou/PeerConnectionClientEvent'
import { LoadingParams } from '../src/ts/com/quickhellou/LoadingParams'
import { RtcSession } from '../src/ts/com/quickhellou/application/model/RtcSession'
import { MediaCommunication } from '../src/ts/com/quickhellou/application/controller/MediaCommunication'
import { ColliderService } from '../src/ts/com/quickhellou/application/service/ColliderService'
import { ColliderServiceEvent } from '../src/ts/com/quickhellou/application/model/ColliderServiceEvent'
import { CallEvent } from '../src/ts/com/quickhellou/CallEvent'
import { Util } from '../src/ts/com/quickhellou/Util'

const w: any = window
w.log = []

// Two peers in this page, signalling wired directly: e2e/mesh-test.js cuts
// the network under them.
w.startPair = async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: 640, height: 360 } })
  const params = new LoadingParams('mesh-room')
  params.peerConnectionConfig = { iceServers: [] }
  const a = new PeerConnectionClient(params, performance.now(), new RtcSession('s1', [], 'b', true))
  const b = new PeerConnectionClient(params, performance.now(), new RtcSession('s1', [], 'a', false))
  await a.init(); await b.init()
  a.addEventListener(PeerConnectionClientEvent.SIGNALING_MESSAGE, (m: any) => b.receiveSignalingMessage(m), null)
  b.addEventListener(PeerConnectionClientEvent.SIGNALING_MESSAGE, (m: any) => a.receiveSignalingMessage(m), null)
  b.addEventListener(PeerConnectionClientEvent.REMOTE_STREAM_ADDED, (d: any) => {
    const v = document.createElement('video'); v.autoplay = true; v.muted = true; v.playsInline = true
    v.srcObject = d.stream || (d.event && d.event.streams && d.event.streams[0]); document.body.appendChild(v); w.video = v
  }, null)
  a.addStream(stream); b.addStream(stream)
  a.startAsInitiator({}); b.startAsReceiver([])
  w.a = a; w.b = b
}
w.pairState = async () => {
  const pcA: RTCPeerConnection = w.a['peerConnection'], pcB: RTCPeerConnection = w.b['peerConnection']
  let frames = 0
  ;(await pcB.getStats()).forEach((r: any) => { if (r.type === 'inbound-rtp' && r.kind === 'video') frames = r.framesDecoded })
  const sdp = pcA.localDescription ? pcA.localDescription.sdp : ''
  return {
    iceA: pcA.iceConnectionState, iceB: pcB.iceConnectionState,
    ufrag: (sdp.match(/a=ice-ufrag:(\S+)/) || [])[1], frames,
    width: w.video ? w.video.videoWidth : 0,
  }
}

// The real MediaCommunication + ColliderService against a collider.
w.startSignaling = async (wssUrl: string, roomId: string, clientId: string, token: string) => {
  const params = new LoadingParams(roomId)
  params.wssUrl = wssUrl
  params.wssPostUrl = wssUrl.replace(/^ws/, 'http').replace(/\/ws$/, '')
  params.roomLink = 'http://localhost/r/' + roomId
  params.mediaConstraints = { audio: true, video: true }
  const mc = new MediaCommunication(params)
  w.mc = mc; w.messages = []; w.callEnded = 0
  mc.addEventListener(CallEvent.WEBSOCKET_CLOSED, () => { w.callEnded++ }, null)
  const collider: ColliderService = ColliderService.getInstance()
  collider.addEventListener(ColliderServiceEvent.MESSAGE, (m: any) => w.messages.push(m), null)
  params.clientID = clientId
  Util.clientToken = token
  await collider.open()
  await collider.register(roomId, clientId)
  w.collider = collider
}
// What a dropped connection does to the page: the socket closes.
w.dropSignaling = () => { w.collider['websocket'].close() }
w.isSignalingOpen = () => w.collider.isOpen()

// A second participant as a bare websocket (the browser sends an Origin
// header; the collider wants one).
w.startOther = (url: string, roomId: string, clientId: string, token: string) => new Promise((resolve: any, reject: any) => {
  const ws = new WebSocket(url)
  ws.onopen = () => {
    ws.send(JSON.stringify({ cmd: 'register', roomid: roomId, roomtype: 'room', clientid: clientId, token }))
    w.other = ws; w.otherRoom = roomId; w.otherId = clientId
    resolve(true)
  }
  ws.onerror = () => reject(new Error('websocket error'))
})
w.otherSend = (to: string, msg: string) => w.other.send(JSON.stringify({ cmd: 'send-to-other', roomid: w.otherRoom, clientid: w.otherId, otherid: to, msg }))
