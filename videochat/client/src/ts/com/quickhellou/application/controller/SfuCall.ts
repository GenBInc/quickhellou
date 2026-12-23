import type {
  DisconnectReason,
  LocalTrackPublication,
  Participant,
  RemoteParticipant,
  RemoteTrack,
  RemoteTrackPublication,
  Room,
  Track,
  TrackPublication,
  TrackPublishOptions,
} from 'livekit-client'
import { EventDispatcherService } from '../../../genb/base/services/EventDispatcherService'
import { Log } from '../../../genb/base/utils/Log'
import { CallEvent } from '../../CallEvent'
import { RegisterOptions } from '../model/RegisterOptions'
import { VideoTrackEventOptions } from '../model/VideoTrackEventOptions'
import { MediaQuality } from './MediaQuality'
import { ParticipantInfo } from '../model/ParticipantInfo'
import { ChatContent } from '../ChatContent'
import { DisplayName } from '../DisplayName'

type LiveKit = typeof import('livekit-client')

/** The LiveKit SDK once loadLiveKit() has fetched it. */
let lk: LiveKit = null
let lkLoading: Promise<LiveKit> = null

/**
 * Fetches the LiveKit SDK (about 170 KB gzipped) as its own bundle
 * (js/chunks/<id>.<hash>.js), so pages that make no SFU call (mesh calls,
 * contact, policy) do not download it.
 * Safe to call many times; MediaCommunication starts it early.
 *
 * @export
 * @returns {Promise<LiveKit>}
 */
export function loadLiveKit(): Promise<LiveKit> {
  if (!lkLoading) {
    lkLoading = new Promise<LiveKit>((resolve: (sdk: LiveKit) => void, reject: (e: any) => void): void => {
      // require.ensure: webpack moves the SDK into a chunk (tsconfig compiles
      // to CommonJS, where import() would be bundled inline).
      ;(require as any).ensure(
        [],
        (): void => {
          lk = require('livekit-client')
          resolve(lk)
        },
        (reason: any): void => {
          lkLoading = null // let a later call try again
          reject(reason)
        }
      )
    })
  }
  return lkLoading
}

/** connect() failed because the room has no free place. */
export class RoomFullError extends Error {
  public isRoomFull: boolean = true
  constructor() {
    super('The room is full.')
    Object.setPrototypeOf(this, RoomFullError.prototype)
  }
}

/** Finds the video element of a remote participant's tile, if it exists yet. */
export type TileElementLookup = (identity: string) => HTMLVideoElement | null

/**
 * A call through the LiveKit SFU (docs/livekit.md).
 *
 * Every participant sends its camera once, as simulcast (three qualities), to
 * the server; the server forwards to each viewer the quality that fits the
 * size of that viewer's tile and pauses videos nobody can see (adaptive
 * stream). That keeps upload constant and download bounded however many
 * people join, up to the room limit (30).
 *
 * It dispatches the same events as Call, keyed by the remote participant's
 * identity (its client id from /join) where Call uses a session id: one tile
 * per participant.
 *
 * @export
 * @class SfuCall
 * @extends {EventDispatcherService}
 */
export class SfuCall extends EventDispatcherService {
  /** LiveKit data topic of text chat messages. */
  public static CHAT_TOPIC: string = 'chat'
  /** LiveKit byte stream topic of files sent in the chat. */
  public static FILE_TOPIC: string = 'chat-file'
  /** Error from the server when room.max_participants is reached. */
  private static ROOM_FULL_PATTERN: RegExp = /max participants|room is full/i
  /**
   * Waits before retrying a failed join. Two people taking the last place at
   * once can both pass the server's first room size check; the one refused
   * later gets an error that does not say "full", and on retry the server
   * refuses it like any join to a full room, which join() recognises.
   */
  public static JOIN_RETRY_DELAYS_MS: number[] = [1000, 2500]

  private room: Room
  private localStream: MediaStream
  private cameraTrack: MediaStreamTrack
  private displayTrack: MediaStreamTrack
  private displayPublication: LocalTrackPublication
  /** Sound of a shared tab, sent next to the screen. */
  private displayAudioTrack: MediaStreamTrack
  private displayAudioPublication: LocalTrackPublication
  /** Hidden elements playing other people's shared tab sound, by track sid. */
  private screenAudio: Map<string, HTMLMediaElement> = new Map<string, HTMLMediaElement>()
  /** The screen share publish in progress, if any. */
  private displayPublishing: Promise<void> = null
  /** Camera was switched off by the user before or during screen sharing. */
  private cameraOffAfterShare: boolean = false
  private startTime: number
  private isHangingUp: boolean = false
  /** The current room's connect() succeeded. */
  private isRoomConnected: boolean = false
  private findTileElement: TileElementLookup
  private registered: Set<string> = new Set<string>()
  /** Remote participants whose screen share is shown. */
  private sharing: Set<string> = new Set<string>()
  /** Last ParticipantInfo sent per identity, to send changes only. */
  private infos: Map<string, string> = new Map<string, string>()
  private textEncoder: TextEncoder = new TextEncoder()
  private textDecoder: TextDecoder = new TextDecoder()

  constructor(findTileElement: TileElementLookup) {
    super()
    this.findTileElement = findTileElement
  }

  /**
   * True when connect() failed because the room has no free place.
   *
   * The server refuses the websocket of a participant over
   * room.max_participants, which the SDK reports like an unreachable
   * server. If the server then accepts the same token on /rtc/validate
   * (it checks the token, not the room size), it is up and the token is
   * fine: the room is full.
   *
   * @static
   * @param {string} url LiveKit URL given to connect()
   * @param {string} token token given to connect()
   * @param {*} reason what connect() rejected with
   * @returns {Promise<boolean>}
   * @memberof SfuCall
   */
  public static async isRoomFull(url: string, token: string, reason: any): Promise<boolean> {
    if (reason && reason.isRoomFull) {
      return true
    }
    const message: string = reason && reason.message ? reason.message : String(reason)
    if (SfuCall.ROOM_FULL_PATTERN.test(message)) {
      return true
    }
    if (!reason || reason.reasonName !== 'ServerUnreachable') {
      return false
    }
    const validateUrl: string =
      url.replace(/^ws/, 'http').replace(/\/+$/, '') +
      '/rtc/validate?access_token=' + encodeURIComponent(token)
    try {
      const response: Response = await fetch(validateUrl)
      return response.ok
    } catch (e) {
      return false // really unreachable
    }
  }

  /**
   * Joins the room like connect(), retrying a failed attempt (see
   * JOIN_RETRY_DELAYS_MS) unless the room is full.
   *
   * @param {string} url LiveKit URL from /join (wss://<host>)
   * @param {string} token LiveKit access token from /join
   * @param {function} [presentAtJoin] see connect()
   * @returns {Promise<number>} people in the call, including this client;
   *   rejects with a RoomFullError when there is no free place
   * @memberof SfuCall
   */
  public async join(
    url: string,
    token: string,
    presentAtJoin?: (identity: string) => void
  ): Promise<number> {
    const delays: number[] = SfuCall.JOIN_RETRY_DELAYS_MS
    for (let attempt: number = 0; ; attempt++) {
      try {
        return await this.connect(url, token, presentAtJoin)
      } catch (reason) {
        if (this.isHangingUp) {
          throw reason
        }
        if (await SfuCall.isRoomFull(url, token, reason)) {
          throw new RoomFullError()
        }
        if (attempt >= delays.length) {
          throw reason
        }
        Log.warn('SfuCall: join failed, retrying', reason)
        await new Promise<void>((resolve: () => void): void => {
          window.setTimeout(resolve, delays[attempt])
        })
        if (this.isHangingUp) {
          throw reason
        }
      }
    }
  }

  /**
   * Joins the room and publishes the local tracks.
   *
   * @param {string} url LiveKit URL from /join (wss://<host>)
   * @param {string} token LiveKit access token from /join
   * @param {function} [presentAtJoin] told about everyone already in the
   *   room, before their tiles are created
   * @returns {Promise<number>} people in the call, including this client
   * @memberof SfuCall
   */
  public async connect(
    url: string,
    token: string,
    presentAtJoin?: (identity: string) => void
  ): Promise<number> {
    const sdk: LiveKit = await loadLiveKit()
    this.isHangingUp = false
    this.registered.clear()
    this.sharing.clear()
    this.infos.clear()
    const room: Room = new sdk.Room({
      // Per-tile quality and pausing hidden videos: see attachVideo().
      adaptiveStream: true,
      // Stop encoding layers that no viewer subscribes to.
      dynacast: true,
      publishDefaults: {
        simulcast: true,
        videoSimulcastLayers: [sdk.VideoPresets.h180, sdk.VideoPresets.h360],
        videoEncoding: sdk.VideoPresets.h720.encoding,
        screenShareEncoding: sdk.ScreenSharePresets.h1080fps15.encoding,
        // Opus: redundancy against packet loss, no packets during silence.
        red: true,
        dtx: true,
      },
      // Leave on pagehide too: mobile Safari fires no beforeunload, and the
      // others would see a frozen tile until the server times it out.
      disconnectOnPageLeave: true,
      // A chat file can be no bigger than this, compressed or not.
      dataStream: { maxPayloadByteLength: ChatContent.MAX_FILE_BYTES },
    })
    this.room = room
    this.setupRoomEvents()

    this.isRoomConnected = false
    try {
      await room.connect(url, token)
    } catch (reason) {
      Log.warn('SfuCall: connecting to LiveKit failed', reason && reason.message ? reason.message : reason)
      // join() may retry with a new Room: this one must not report anything.
      room.removeAllListeners()
      if (this.room === room) {
        this.room = null
      }
      throw reason
    }
    this.isRoomConnected = true
    this.startTime = window.performance.now()
    Log.log('SfuCall: connected to', this.room.name)
    // Before any track event can create their tiles (during the publish).
    if (presentAtJoin) {
      this.room.remoteParticipants.forEach((participant: RemoteParticipant) => {
        presentAtJoin(participant.identity)
      })
    }

    await this.publishLocalTracks()

    this.room.remoteParticipants.forEach((participant: RemoteParticipant) => {
      this.registerParticipant(participant)
      participant.trackPublications.forEach((publication: RemoteTrackPublication) => {
        if (publication.track) {
          this.onTrackSubscribed(publication.track, publication, participant)
        }
      })
    })
    if (this.room.remoteParticipants.size === 0) {
      this.dispatchEvent(CallEvent.CALLER_STARTED)
    }
    return this.room.remoteParticipants.size + 1
  }

  /**
   * Sets the camera and microphone stream; published once connected.
   *
   * @param {MediaStream} stream
   * @memberof SfuCall
   */
  public setLocalStream(stream: MediaStream): void {
    this.localStream = stream
    this.cameraTrack = stream.getVideoTracks()[0]
    if (this.isConnected()) {
      this.publishLocalTracks().catch((reason: any): void => {
        this.dispatchEvent(CallEvent.ERROR, `Publishing local media failed: ${reason}`)
      })
    }
  }

  public toggleAudioUnMute(): void {
    this.setMicrophoneOn(true)
  }

  public toggleAudioMute(): void {
    const tracks: MediaStreamTrack[] = this.getLocalAudioTracks()
    if (tracks.length > 0) {
      this.setMicrophoneOn(!tracks[0].enabled)
    }
  }

  public toggleVideoMute(): void {
    if (!this.cameraTrack) {
      return
    }
    if (this.displayTrack) {
      // The camera is off while sharing the screen; this decides whether it
      // comes back when the sharing ends.
      this.cameraOffAfterShare = !this.cameraOffAfterShare
      return
    }
    this.setPublishedTrackOn(this.cameraTrack, !this.cameraTrack.enabled)
  }

  /**
   * Changes the name the others see on this participant's tile.
   *
   * @param {string} name already cleaned (DisplayName.clean)
   * @returns {Promise<void>}
   * @memberof SfuCall
   */
  public async setDisplayName(name: string): Promise<void> {
    if (this.isConnected()) {
      await this.room.localParticipant.setName(name)
    }
  }

  public getStartTime(): number {
    return this.startTime
  }

  /** True once hangup() was called (until the next connect). */
  public isHungUp(): boolean {
    return this.isHangingUp
  }

  /**
   * Shares the screen as its own track; viewers show it instead of the camera.
   *
   * @param {MediaStreamTrack} track the screen
   * @param {MediaStreamTrack} [audio] a shared tab's sound
   * @memberof SfuCall
   */
  public async addDisplayMediaTracks(
    track: MediaStreamTrack,
    audio?: MediaStreamTrack
  ): Promise<void> {
    if (this.cameraTrack && !this.displayTrack) {
      this.cameraOffAfterShare = !this.cameraTrack.enabled
      // Not muted through LiveKit: viewers show the screen, not a muted camera.
      this.cameraTrack.enabled = false
    }
    this.displayTrack = track
    this.displayAudioTrack = audio || null
    MediaQuality.setContentHint(track, true)
    track.addEventListener('ended', () => {
      this.stopDisplayMedia()
    })
    this.dispatchEvent(
      CallEvent.LOCAL_VIDEO_MEDIA_CHANGE,
      new VideoTrackEventOptions(track, VideoTrackEventOptions.SCREEN_CAPTURE)
    )
    try {
      await this.publishDisplayTracks()
    } catch (reason) {
      Log.warn('SfuCall: screen share publish failed', reason)
      this.stopDisplayMedia()
    }
  }

  public stopDisplayMedia(): void {
    const track: MediaStreamTrack = this.displayTrack
    if (!track) {
      return
    }
    this.displayTrack = null
    const audio: MediaStreamTrack = this.displayAudioTrack
    this.displayAudioTrack = null
    const publications: LocalTrackPublication[] = [
      this.displayPublication,
      this.displayAudioPublication,
    ]
    this.displayPublication = null
    this.displayAudioPublication = null
    publications.forEach((publication: LocalTrackPublication) => {
      if (publication && publication.track && this.isConnected()) {
        this.room.localParticipant.unpublishTrack(publication.track).catch(
          (reason: any): void => {
            Log.warn('SfuCall: screen share unpublish failed', reason)
          }
        )
      }
    })
    track.stop()
    if (audio) {
      audio.stop()
    }
    if (this.cameraTrack) {
      this.setPublishedTrackOn(this.cameraTrack, !this.cameraOffAfterShare)
      this.dispatchEvent(
        CallEvent.LOCAL_VIDEO_MEDIA_CHANGE,
        new VideoTrackEventOptions(this.cameraTrack)
      )
    }
  }

  /**
   * Sends a message to everyone in the room (text chat).
   *
   * @param {string} type PeerConnectionResponseType of the message
   * @param {*} data
   * @memberof SfuCall
   */
  public broadcast(type: string, data: any): void {
    if (!this.isConnected()) {
      Log.warn('SfuCall: not connected, message not sent')
      return
    }
    const payload = this.textEncoder.encode(JSON.stringify({ type, data }))
    this.room.localParticipant
      .publishData(payload, { reliable: true, topic: SfuCall.CHAT_TOPIC })
      .catch((reason: any): void => {
        this.dispatchEvent(CallEvent.ERROR, `Sending message failed: ${reason}`)
      })
  }

  /**
   * Sends a file to everyone in the room (text chat), straight through the
   * SFU: nothing is stored on the server.
   *
   * @param {File} file
   * @param {(progress: number) => void} onProgress 0..1
   */
  public async sendChatFile(file: File, onProgress: (progress: number) => void): Promise<void> {
    if (!this.isConnected()) {
      throw new Error('not connected')
    }
    if (file.size > ChatContent.MAX_FILE_BYTES) {
      throw new Error('file too large')
    }
    await (this.room.localParticipant as any).sendFile(file, {
      topic: SfuCall.FILE_TOPIC,
      mimeType: file.type || 'application/octet-stream',
      onProgress,
    })
  }

  /** Whether files can go out now. */
  public canSendChatFiles(): boolean {
    return this.isConnected()
  }

  /**
   * Leaves the room.
   *
   * @returns {Promise<any>}
   * @memberof SfuCall
   */
  public hangup(async: boolean = true): Promise<any> {
    this.isHangingUp = true
    this.registered.clear()
    if (this.displayTrack) {
      this.displayTrack.stop()
      this.displayTrack = null
      if (this.displayAudioTrack) {
        this.displayAudioTrack.stop()
        this.displayAudioTrack = null
      }
      this.displayPublication = null
      this.displayAudioPublication = null
      // Sharing switched the camera off: a rejoin starts with it as it was.
      if (this.cameraTrack) {
        this.cameraTrack.enabled = !this.cameraOffAfterShare
      }
    }
    this.screenAudio.clear()
    SfuCall.removeScreenAudioElements()
    if (!this.room) {
      return Promise.resolve()
    }
    // Local tracks belong to the page (preview, rejoin): keep them running.
    return this.room.disconnect(false)
  }

  private isConnected(): boolean {
    // lk is loaded whenever there is a room.
    return !!this.room && this.room.state === lk.ConnectionState.Connected
  }

  private getLocalAudioTracks(): MediaStreamTrack[] {
    return this.localStream ? this.localStream.getAudioTracks() : []
  }

  private setMicrophoneOn(on: boolean): void {
    this.getLocalAudioTracks().forEach((track: MediaStreamTrack) => {
      this.setPublishedTrackOn(track, on)
    })
  }

  /**
   * Turns a local track on or off. Once it is published this goes through
   * LiveKit (mute / unmute), so the others see the muted state on its tile;
   * the track itself only gets disabled (camera light stays as it was, the
   * preview and a later unmute keep working).
   */
  private setPublishedTrackOn(track: MediaStreamTrack, on: boolean): void {
    const publication: LocalTrackPublication = this.findPublication(track)
    if (!publication) {
      track.enabled = on // published later in this state (publishLocalTracks)
      return
    }
    const change: Promise<any> = on ? publication.unmute() : publication.mute()
    Promise.resolve(change).catch((reason: any): void => {
      Log.warn('SfuCall: mute change failed', reason)
    })
    track.enabled = on
  }

  private findPublication(track: MediaStreamTrack): LocalTrackPublication {
    if (!this.isConnected()) {
      return null
    }
    let found: LocalTrackPublication = null
    this.room.localParticipant.trackPublications.forEach((publication: LocalTrackPublication) => {
      if (publication.track && publication.track.mediaStreamTrack === track) {
        found = publication
      }
    })
    return found
  }

  private async publishLocalTracks(): Promise<void> {
    if (!this.localStream || !this.isConnected()) {
      return
    }
    const participant = this.room.localParticipant
    const published: Set<string> = new Set<string>()
    participant.trackPublications.forEach((publication: LocalTrackPublication) => {
      if (publication.track) {
        published.add(publication.track.mediaStreamTrack.id)
      }
    })
    const audio: MediaStreamTrack = this.localStream.getAudioTracks()[0]
    if (audio && !published.has(audio.id)) {
      const publication: LocalTrackPublication = await participant.publishTrack(audio, {
        source: lk.Track.Source.Microphone,
      })
      // Muted before joining: tell the others.
      if (!audio.enabled) {
        await publication.mute()
      }
    }
    if (this.cameraTrack && !published.has(this.cameraTrack.id)) {
      MediaQuality.setContentHint(this.cameraTrack, false)
      const options: TrackPublishOptions = { source: lk.Track.Source.Camera }
      const publication: LocalTrackPublication = await participant.publishTrack(
        this.cameraTrack,
        options
      )
      if (!this.cameraTrack.enabled && !this.displayTrack) {
        await publication.mute()
      }
    }
    // A share started before the connection was up.
    await this.publishDisplayTracks()
  }

  /**
   * Publishes the screen share (and a tab's sound) once connected.
   *
   * The screen goes out as simulcast: a sharp full layer plus one at half the
   * size and a quarter of the bitrate (LiveKit's default for screens). With
   * 30 people the SFU then sends the sharp layer to whoever shows the share
   * large and has the bandwidth, and the light one to small tiles and weak
   * connections, instead of freezing them on a stream they cannot receive.
   */
  private publishDisplayTracks(): Promise<void> {
    // One publish at a time: connect and a new share may both ask for it.
    if (!this.displayPublishing) {
      const done = (): void => {
        this.displayPublishing = null
      }
      this.displayPublishing = this.doPublishDisplayTracks().then(done, (reason: any): void => {
        done()
        throw reason
      })
    }
    return this.displayPublishing
  }

  private async doPublishDisplayTracks(): Promise<void> {
    if (!this.isConnected()) {
      return
    }
    const participant = this.room.localParticipant
    const track: MediaStreamTrack = this.displayTrack
    if (track && !this.displayPublication) {
      const publication: LocalTrackPublication = await participant.publishTrack(track, {
        source: lk.Track.Source.ScreenShare,
        simulcast: true,
      })
      if (this.displayTrack !== track) {
        // Sharing stopped while it was being published.
        await participant.unpublishTrack(publication.track)
        return
      }
      this.displayPublication = publication
    }
    const audio: MediaStreamTrack = this.displayAudioTrack
    if (audio && !this.displayAudioPublication) {
      const publication: LocalTrackPublication = await participant.publishTrack(audio, {
        source: lk.Track.Source.ScreenShareAudio,
        // Music and video sound: no silence gaps, no extra redundancy.
        dtx: false,
        red: false,
      })
      if (this.displayAudioTrack !== audio) {
        await participant.unpublishTrack(publication.track)
        return
      }
      this.displayAudioPublication = publication
    }
  }

  private setupRoomEvents(): void {
    const room: Room = this.room
    const RoomEvent = lk.RoomEvent
    ;(room as any).registerByteStreamHandler(SfuCall.FILE_TOPIC, (reader: any, info: { identity: string }) => {
      if (room === this.room) {
        this.onChatFile(reader, info.identity)
      }
    })
    const updateInfo = (participant: Participant): void => {
      if (participant && participant !== room.localParticipant) {
        this.sendParticipantInfo(participant as RemoteParticipant)
      }
    }
    room
      .on(RoomEvent.ParticipantConnected, (participant: RemoteParticipant) => {
        this.registerParticipant(participant)
      })
      .on(RoomEvent.ParticipantNameChanged, (name: string, participant: Participant) => {
        updateInfo(participant)
      })
      .on(RoomEvent.TrackMuted, (publication: TrackPublication, participant: Participant) => {
        updateInfo(participant)
      })
      .on(RoomEvent.TrackUnmuted, (publication: TrackPublication, participant: Participant) => {
        updateInfo(participant)
      })
      .on(RoomEvent.TrackPublished, (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        updateInfo(participant)
      })
      .on(RoomEvent.ParticipantDisconnected, (participant: RemoteParticipant) => {
        this.infos.delete(participant.identity)
        this.sharing.delete(participant.identity)
        if (this.registered.delete(participant.identity)) {
          this.dispatchEvent(CallEvent.REMOTE_HANGUP, participant.identity)
        }
      })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        this.onTrackSubscribed(track, publication, participant)
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        track.detach()
        // LiveKit may have detached it already: find the element by track.
        this.removeScreenAudio(publication.trackSid)
        if (track.kind === lk.Track.Kind.Video) {
          // e.g. screen sharing ended: show the camera again. The
          // publication is still listed at this point, so skip it.
          this.attachVideo(participant, track)
        }
      })
      .on(RoomEvent.TrackUnpublished, (publication: RemoteTrackPublication, participant: RemoteParticipant) => {
        this.removeScreenAudio(publication.trackSid)
        if (publication.kind === lk.Track.Kind.Video) {
          this.attachVideo(participant)
        }
        updateInfo(participant)
      })
      .on(RoomEvent.DataReceived, (payload: Uint8Array, participant?: RemoteParticipant, kind?: any, topic?: string) => {
        this.onDataReceived(payload, topic, participant)
      })
      .on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        const local: string = room.localParticipant.identity
        this.dispatchEvent(
          CallEvent.ACTIVE_SPEAKERS_CHANGED,
          speakers
            .map((speaker: Participant) => speaker.identity)
            .filter((identity: string) => identity !== local)
        )
      })
      .on(RoomEvent.Reconnecting, () => {
        this.dispatchEvent(CallEvent.STATUS_MESSAGE, 'Connection lost, reconnecting...')
      })
      .on(RoomEvent.Reconnected, () => {
        this.dispatchEvent(CallEvent.STATUS_MESSAGE, 'Reconnected.')
      })
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        Log.log('SfuCall: disconnected', reason)
        // Only a call that was up can drop. A failed connect also emits
        // Disconnected, before connect() rejects: join() handles that (retry
        // or error), so it must not end the call here.
        if (!this.isHangingUp && room === this.room && this.isRoomConnected &&
            reason !== lk.DisconnectReason.CLIENT_INITIATED) {
          // LiveKit already retried; the call is over (like a closed collider).
          this.dispatchEvent(CallEvent.WEBSOCKET_CLOSED, reason)
        }
      })
  }

  /** Creates the participant's tile (once). */
  private registerParticipant(participant: RemoteParticipant): void {
    const identity: string = participant.identity
    if (this.registered.has(identity)) {
      return
    }
    this.registered.add(identity)
    const options: RegisterOptions = new RegisterOptions()
    options.clientId = identity
    options.sessionId = identity
    options.uuid = participant.sid
    options.displayName = participant.name || ''
    this.dispatchEvent(CallEvent.REMOTE_CLIENT_REGISTERED, options)
    this.sendParticipantInfo(participant)
  }

  /** Name and muted state for the participant's tile, when they changed. */
  private sendParticipantInfo(participant: RemoteParticipant): void {
    if (!this.registered.has(participant.identity)) {
      return // no tile yet; registerParticipant sends it
    }
    const isOff = (source: Track.Source): boolean => {
      const publication: TrackPublication = participant.getTrackPublication(source)
      return !publication || publication.isMuted
    }
    const info: ParticipantInfo = {
      sessionId: participant.identity,
      displayName: participant.name || '',
      audioMuted: isOff(lk.Track.Source.Microphone),
      videoMuted: isOff(lk.Track.Source.Camera) && isOff(lk.Track.Source.ScreenShare),
    }
    const key: string = JSON.stringify(info)
    if (this.infos.get(participant.identity) === key) {
      return
    }
    this.infos.set(participant.identity, key)
    this.dispatchEvent(CallEvent.REMOTE_PARTICIPANT_INFO, info)
  }

  private onTrackSubscribed(
    track: RemoteTrack,
    publication: RemoteTrackPublication,
    participant: RemoteParticipant
  ): void {
    this.registerParticipant(participant)
    const element: HTMLVideoElement = this.findTileElement(participant.identity)
    if (!element) {
      Log.warn('SfuCall: no tile for', participant.identity)
      return
    }
    this.sendParticipantInfo(participant)
    if (publication.source === lk.Track.Source.ScreenShareAudio) {
      // Its own element: attached to the tile it would replace the microphone.
      this.attachScreenAudio(publication.trackSid, track)
      return
    }
    if (track.kind === lk.Track.Kind.Audio) {
      track.attach(element)
      if (!this.hasVideo(participant)) {
        // Audio only: nothing will become playable as video, show the tile now.
        this.dispatchEvent(CallEvent.REMOTE_SDP_PROTOCOL_RECEIVED, {
          sessionId: participant.identity,
          isRemoteVideoPlaybackAvailable: false,
          isRemoteDisplayMediaAvailable: false,
        })
      }
    } else {
      this.attachVideo(participant)
    }
    if (element.srcObject instanceof MediaStream) {
      this.dispatchEvent(CallEvent.REMOTE_STREAM_ADDED, {
        sessionId: participant.identity,
        stream: element.srcObject,
      })
    }
  }

  /**
   * Shows the participant's screen share, else its camera, in its tile.
   * Attaching through LiveKit lets adaptive stream follow the tile's size and
   * visibility.
   */
  private attachVideo(participant: RemoteParticipant, leaving?: RemoteTrack): void {
    const element: HTMLVideoElement = this.findTileElement(participant.identity)
    if (!element) {
      return
    }
    const pick = (source: Track.Source): RemoteTrack => {
      const track: RemoteTrack = this.subscribedTrack(participant, source)
      return track === leaving ? null : track
    }
    const screen: RemoteTrack = pick(lk.Track.Source.ScreenShare)
    const camera: RemoteTrack = pick(lk.Track.Source.Camera)
    const shown: RemoteTrack = screen || camera
    ;[screen, camera].forEach((track: RemoteTrack) => {
      if (track && track !== shown) {
        track.detach(element)
      }
    })
    if (shown) {
      shown.attach(element)
    }
    const isSharing: boolean = !!screen
    if (isSharing !== this.sharing.has(participant.identity)) {
      if (isSharing) {
        this.sharing.add(participant.identity)
      } else {
        this.sharing.delete(participant.identity)
      }
      this.dispatchEvent(CallEvent.REMOTE_SCREEN_SHARE, {
        sessionId: participant.identity,
        sharing: isSharing,
      })
    }
  }

  /** Marks the hidden elements that play shared tabs' sound. */
  private static readonly SCREEN_AUDIO_ATTRIBUTE: string = 'data-qh-screen-audio'

  private attachScreenAudio(trackSid: string, track: RemoteTrack): void {
    this.removeScreenAudio(trackSid)
    const element: HTMLMediaElement = track.attach()
    element.setAttribute(SfuCall.SCREEN_AUDIO_ATTRIBUTE, '')
    element.style.display = 'none'
    document.body.appendChild(element)
    this.screenAudio.set(trackSid, element)
  }

  private removeScreenAudio(trackSid: string): void {
    const element: HTMLMediaElement = this.screenAudio.get(trackSid)
    if (element) {
      this.screenAudio.delete(trackSid)
      element.srcObject = null
      element.remove()
    }
  }

  private static removeScreenAudioElements(): void {
    document
      .querySelectorAll('[' + SfuCall.SCREEN_AUDIO_ATTRIBUTE + ']')
      .forEach((element: Element) => element.remove())
  }

  private subscribedTrack(participant: Participant, source: Track.Source): RemoteTrack {
    const publication = participant.getTrackPublication(source) as RemoteTrackPublication
    return publication && publication.isSubscribed ? (publication.track as RemoteTrack) : null
  }

  private hasVideo(participant: RemoteParticipant): boolean {
    return (
      !!participant.getTrackPublication(lk.Track.Source.Camera) ||
      !!participant.getTrackPublication(lk.Track.Source.ScreenShare)
    )
  }

  private onDataReceived(payload: Uint8Array, topic?: string, participant?: RemoteParticipant): void {
    if (topic !== SfuCall.CHAT_TOPIC) {
      return
    }
    try {
      const message: any = JSON.parse(this.textDecoder.decode(payload))
      if (message && typeof message.data === 'string') {
        this.dispatchEvent(CallEvent.REMOTE_TEXT_CHAT_MESSAGE, {
          text: message.data,
          from: this.nameOf(participant ? participant.identity : ''),
        })
      }
    } catch (reason) {
      Log.warn('SfuCall: bad data message', reason)
    }
  }

  /** A participant's name as everyone sees it (the tile label). */
  private nameOf(identity: string): string {
    const participant: RemoteParticipant | undefined =
      this.room && identity ? this.room.remoteParticipants.get(identity) : undefined
    const name: string = participant ? DisplayName.clean(participant.name || '') : ''
    return name || DisplayName.fallback(identity)
  }

  /** A chat file coming in: reported when it starts, as it arrives and at the end. */
  private async onChatFile(reader: any, identity: string): Promise<void> {
    const info: any = reader.info || {}
    const file: any = {
      id: String(info.id || Math.random()),
      from: this.nameOf(identity),
      name: String(info.name || 'file'),
      size: Number(info.size) || 0,
      mimeType: String(info.mimeType || ''),
    }
    if (file.size > ChatContent.MAX_FILE_BYTES) {
      Log.warn('SfuCall: chat file too large, ignored', file.size)
      return
    }
    this.dispatchEvent(CallEvent.REMOTE_CHAT_FILE, Object.assign({ progress: 0 }, file))
    let last: number = 0
    reader.onProgress = (progress?: number): void => {
      // A few updates a second at most.
      const now: number = Date.now()
      if (typeof progress === 'number' && now - last > 200) {
        last = now
        this.dispatchEvent(CallEvent.REMOTE_CHAT_FILE, Object.assign({ progress }, file))
      }
    }
    try {
      const chunks: BlobPart[] = await reader.readAll()
      this.dispatchEvent(CallEvent.REMOTE_CHAT_FILE, Object.assign({ blob: new Blob(chunks) }, file))
    } catch (reason) {
      Log.warn('SfuCall: chat file failed', reason)
      this.dispatchEvent(CallEvent.REMOTE_CHAT_FILE, Object.assign({ failed: true }, file))
    }
  }
}
