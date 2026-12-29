import { EventDispatcherService } from '../../../genb/base/services/EventDispatcherService'
import { Call } from '../../Call'
import { LoadingParams } from '../../LoadingParams'
import { ColliderService } from '../service/ColliderService'
import { CallEvent } from '../../CallEvent'
import { Room } from '../model/Room'
import { Util } from '../../Util'
import { ColliderServiceEvent } from '../model/ColliderServiceEvent'
import { BaseUtils } from '../../../genb/base/utils/BaseUtils'
import { StringUtils } from '../../../genb/base/utils/StringUtils'
import { Log } from '../../../genb/base/utils/Log'
import { PeerConnectionResponseType } from '../model/PeerConnectionResponseType'
import { RegisterOptions } from '../model/RegisterOptions'
import { SessionInit } from '../model/SessionInit'
import { RtcSession } from '../model/RtcSession'
import { SessionOptions } from '../model/SessionOptions'
import { MediaConstraints } from '../model/MediaConstraints'
import { MediaEvent } from '../model/MediaEvent'
import { VideoTrackEventOptions } from '../model/VideoTrackEventOptions'
import { ShareScreenEvent } from '../model/ShareScreenEvent'
import { SfuCall, loadLiveKit } from './SfuCall'
import { DisplayName } from '../DisplayName'
import { RemoteVideos } from '../RemoteVideos'
import { RemoteVideo } from '../RemoteVideo'
import { DeviceChoice } from '../DeviceChoice'
import { HostControls } from '../HostControls'
import { t } from '../../i18n/I18n'

/** What the facade needs from a call, mesh (Call) or SFU (SfuCall). */
interface MediaCall {
  setLocalStream(stream: MediaStream): void
  toggleAudioUnMute(): void
  toggleAudioMute(): void
  toggleVideoMute(): void
  getStartTime(): number
  /** @param audio a shared tab's sound, or null */
  addDisplayMediaTracks(track: MediaStreamTrack, audio?: MediaStreamTrack): void
  stopDisplayMedia(): void
  /** Swaps the camera or microphone (oldTrack may be null: none yet). */
  replaceLocalTrack(oldTrack: MediaStreamTrack, newTrack: MediaStreamTrack): Promise<void>
  broadcast(type: string, message: any): void
  hangup(async: boolean): any
}

/**
 * MediaCommunication and media facade.
 *
 * @export
 * @class MediaCommunication
 * @extends {EventDispatcherService}
 */
export class MediaCommunication extends EventDispatcherService {
  public call: Call
  /** Set instead of call when loadingParams.sfu is on. */
  private sfuCall: SfuCall
  private loadingParams: LoadingParams
  private colliderService: ColliderService
  private room: Room
  private getMediaPromise: Promise<any>
  private getIceServersPromise: Promise<any>
  /** Resolves when the last hangup (leave, bye, channel close) has finished. */
  private hangupPromise: Promise<any> = Promise.resolve()
  private isRestarting: boolean = false
  /** Delays before each attempt to reopen a dropped signaling channel. */
  private static RECONNECT_DELAYS_MS: number[] = [500, 1000, 2000, 4000]
  private isReconnecting: boolean = false
  /** Remote clients that were already in the room when this client joined. */
  private clientIdsPresentAtJoin: Set<string> = new Set<string>()
  /** This browser is the room's host (HostControls). */
  private host: boolean = false
  /** Gives up the knock this browser waits on (null: not knocking). */
  private cancelKnock: () => void = null
  /** Camera and microphone stream of this call (also before joining). */
  private localStream: MediaStream = null
  /** The camera, also while a mesh call sends the screen in its place. */
  private cameraTrack: MediaStreamTrack = null
  /** One device switch at a time. */
  private switching: Promise<void> = Promise.resolve()
  /** Camera and microphone tracks with 'ended' / 'unmute' listeners. */
  private watchedTracks: WeakSet<MediaStreamTrack> = new WeakSet()
  private wasOnWhenEnded: WeakMap<MediaStreamTrack, boolean> = new WeakMap()
  /** Tracks that ended while the page was hidden: reopened when it shows. */
  private endedWhileHidden: Set<MediaStreamTrack> = new Set()
  private visibilityWatched: boolean = false

  /**
   * Creates an instance of MediaCommunication.
   *
   * @param {LoadingParams} loadingParams
   * @memberof MediaCommunication
   */
  constructor(loadingParams: LoadingParams) {
    super()
    this.loadingParams = loadingParams
    this.colliderService = ColliderService.setupInstance(
      this.loadingParams.wssUrl,
      this.loadingParams.wssPostUrl,
      true
    )

    this.setRoom(this.loadingParams.roomID, this.loadingParams.roomLink)

    this.colliderService = ColliderService.getInstance()
    
    this.colliderService.addEventListener(
      ColliderServiceEvent.MESSAGE,
      this.onReceiveColliderChannelMessage,
      this
    )

    this.colliderService.addEventListener(
      ColliderServiceEvent.CLOSE,
      this.onColliderChannelClose,
      this
    )

    this.colliderService.addEventListener(
      ColliderServiceEvent.DESTROY,
      this.onColliderChannelDestroy,
      this
    )

    this.requestMediaAndIceServers()
  }

  /**
   * Sets room.
   *
   * @param {string} roomId
   * @param {string} roomLink
   * @memberof MediaCommunication
   */
  public setRoom(roomId: string, roomLink: string): void {
    this.room = new Room(roomId, roomLink)
    this.loadingParams.roomID = roomId
    this.loadingParams.roomLink = roomLink
    this.room.server = this.room.server = this.loadingParams.hostUrl || ''
  }

  /**
   * Creates call instance.
   *
   * @returns {Call}
   * @memberof MediaCommunication
   */
  public createCall(): Call {
    if (this.loadingParams.sfu) {
      if (!BaseUtils.isObjectDefined(this.sfuCall)) {
        this.sfuCall = new SfuCall((identity: string): HTMLVideoElement => {
          const tile: RemoteVideo = RemoteVideos.getInstance().get(identity)
          return tile ? tile.element : null
        })
        this.setupSfuCallEvents()
        // Fetch the SDK while the camera starts; connectSfu() waits for it.
        loadLiveKit().catch((reason: any): void => {
          Log.warn('LiveKit SDK preload failed', reason)
        })
      }
      return this.call
    }
    if (!BaseUtils.isObjectDefined(this.call)) {
      this.call = new Call(this.loadingParams)
      this.setupCallEvents()
    }
    return this.call
  }

  /**
   * The current call: SFU or mesh.
   *
   * @readonly
   * @private
   * @type {MediaCall}
   * @memberof MediaCommunication
   */
  private get media(): MediaCall {
    return this.sfuCall || this.call
  }

  /**
   * Connects to remote services.
   *
   * @memberof MediaCommunication
   */
  public connect(): void {
    if (this.loadingParams.sfu) {
      this.connectSfu()
      return
    }
    this.clientIdsPresentAtJoin.clear()
    // Asynchronously open a WebSocket connection to the Collider service.
    const connectColliderPromise: Promise<any> = this.colliderService
      .open()
      .catch((reason: any): Promise<any> => {
        this.onError(`WebSocket open error: ${reason.message}`)
        return Promise.reject(reason)
      })

    // Asynchronously join the room.
    const joinSignalingServerPromise: Promise<any> = this.joinRoom().catch(
      (reason: any): Promise<any> => {
        this.onError(`Room server join error: ${reason.message}`)
        return Promise.reject(reason)
      }
    )

    // We only register with WSS if the web socket connection is open and if we're
    // already registered with PyApp.
    Promise.all([connectColliderPromise, joinSignalingServerPromise])
      .then((results: any): void => {
        const roomPyParams: any = results[1]
        this.loadingParams.clientID = roomPyParams.client_id
        Util.clientToken = roomPyParams.client_token || ''
        const sessions: any[] = roomPyParams.sessions
        const sessionInit: SessionInit = new SessionInit()
        sessions.forEach((sessionObj: any) => {
          const sessionJson: any = JSON.parse(sessionObj)
          if (!StringUtils.isEmpty(sessionJson.other_client_id)) {
            this.clientIdsPresentAtJoin.add(sessionJson.other_client_id)
          }
          sessionInit.addSession(
            new RtcSession(
              sessionJson.id,
              sessionJson.messages,
              sessionJson.other_client_id,
              StringUtils.equals(sessionJson.is_initiator, 'True'),
              StringUtils.equals(sessionJson.is_forward, 'True')
            )
          )
        })

        this.colliderService
          .register(this.room.id, roomPyParams.client_id)
          .then((): void => {
            this.dispatchEvent(
              CallEvent.JOINED_ROOM,
              this.clientIdsPresentAtJoin.size + 1
            )
          })
          .catch((): void => undefined)

        // We only start signaling after we have registered the signaling channel
        // and have media and TURN. Since we send candidates as soon as the peer
        // connection generates them we need to wait for the signaling channel to be
        // ready.
        Promise.all([this.getIceServersPromise, this.getMediaPromise])
          .then((): void => {
            this.startRtcSignaling(sessionInit)
          })
          .catch((reason: any): void => {
            this.onError(`Failed to start signaling: ${reason.message}`)
          })
      })
      .catch((reason: any): void => {
        this.onError(`WebSocket register error: ${reason.message}`)
      })
  }

  /**
   * Joins through /join (client id, LiveKit token), then the LiveKit room.
   * No collider: LiveKit does the signalling, presence and the room limit.
   *
   * @private
   * @memberof MediaCommunication
   */
  private connectSfu(): void {
    this.clientIdsPresentAtJoin.clear()
    const sfuCall: SfuCall = this.sfuCall
    let url: string = ''
    let token: string = ''
    const name: string = DisplayName.get()
    // No name: the number the server gave this tab before ("Guest 2").
    const guest: string = name ? '' : DisplayName.guestName(this.room.id)
    this.joinRoom(DisplayName.joinQuery(window.location.search, name || guest))
      .then(async (params: any): Promise<void> => {
        if (params.host_secret) {
          HostControls.remember(this.room.id, params.host_secret)
        }
        this.host = !!params.is_host
        const guestName: string = params.guest_name || guest
        if (params.guest_name) {
          DisplayName.rememberGuestName(this.room.id, params.guest_name)
        }
        this.loadingParams.clientID = params.client_id
        Util.clientToken = params.client_token || ''
        url = params.livekit_url
        token = params.livekit_token
        if (!url || !token) {
          throw new Error('The join response has no SFU credentials.')
        }
        // Publish the camera right away instead of renegotiating later.
        await this.getMediaPromise.catch((): void => undefined)
        const count: number = await sfuCall.join(url, token, (identity: string): void => {
          this.clientIdsPresentAtJoin.add(identity)
        })
        RemoteVideos.getInstance().setGuestName(name ? '' : guestName)
        RemoteVideos.getInstance().setLocalName(name, (newName: string): void => {
          const cleaned: string = DisplayName.save(newName)
          sfuCall.setDisplayName(cleaned || guestName).catch((reason: any): void => {
            this.onError(`Changing the name failed: ${reason && reason.message ? reason.message : reason}`)
          })
          RemoteVideos.getInstance().setGuestName(cleaned ? '' : guestName)
          RemoteVideos.getInstance().setLocalName(cleaned)
        })
        this.dispatchEvent(CallEvent.JOINED_ROOM, count)
      })
      .catch(async (reason: any): Promise<void> => {
        if (sfuCall.isHungUp()) {
          return // left while joining
        }
        if (reason && reason.knock) {
          // Not let in, or gave up waiting: the call ends without an error.
          this.dispatchEvent(CallEvent.WEBSOCKET_CLOSED, 'knock')
          return
        }
        if (token && (await SfuCall.isRoomFull(url, token, reason))) {
          window.location.assign(`${this.room.server}/full`)
          return
        }
        this.onError(`SFU join error: ${reason && reason.message ? reason.message : reason}`)
        // Ends the call in the UI and offers to rejoin.
        this.dispatchEvent(CallEvent.WEBSOCKET_CLOSED)
      })
  }

  /** This browser is the room's host (it may lock the room, remove people). */
  public isHost(): boolean {
    return this.host && !!this.sfuCall
  }

  public getRoomId(): string {
    return this.room ? this.room.id : ''
  }

  public getServer(): string {
    return this.room ? this.room.server : ''
  }

  /**
   * Checks if a remote client was already in the room when this client
   * joined (as opposed to having joined later).
   *
   * @param {string} clientId
   * @returns {boolean}
   * @memberof MediaCommunication
   */
  public wasPresentAtJoin(clientId: string): boolean {
    return this.clientIdsPresentAtJoin.has(clientId)
  }

  /**
   * Sets display media as default video track.
   *
   * @memberof MediaCommunication
   */
  public async displayMedia() {
    ;(navigator.mediaDevices as any)
      .getDisplayMedia(MediaCommunication.DISPLAY_MEDIA_OPTIONS)
      .then((stream: MediaStream) => {
        this.onUserDisplayMediaSuccess(stream)
      })
      .catch((reason: any) => {
        Log.warn(reason)
        this.dispatchEvent(ShareScreenEvent.NOT_ALLOWED)
      })
  }

  /**
   * Stops sending the screen capture tracks
   * and reattaches camera tracks.
   *
   * @public
   * @memberof MediaCommunication
   */
  public async stopSendingDisplayMedia() {
    this.media.stopDisplayMedia()
  }

  /**
   * Restarts call.
   *
   * @memberof MediaCommunication
   */
  public restartCall() {
    if (this.isRestarting) {
      Log.log('Rejoin already in progress.')
      return
    }
    this.isRestarting = true
    // Join again only after the previous call is fully torn down; otherwise the
    // server and Collider may still see the old client while the new one joins.
    this.hangupPromise
      .catch((): void => undefined)
      .then((): void => {
        this.requestMediaAndIceServers()
        this.connect()
      })
      .then(
        (): void => {
          this.isRestarting = false
        },
        (reason: any): void => {
          this.isRestarting = false
          this.onError(`Rejoin failed: ${reason}`)
        }
      )
  }

  /**
   * Resolves when the last hangup has finished its cleanup.
   *
   * @returns {Promise<any>}
   * @memberof MediaCommunication
   */
  public whenHungUp(): Promise<any> {
    return this.hangupPromise
  }

  /**
   * Hangups call.
   *
   * @param {boolean} async
   * @memberof MediaCommunication
   */
  public hangupCall(async: boolean) {
    if (!BaseUtils.isObjectDefined(this.media)) {
      return
    }
    if (this.sfuCall) {
      RemoteVideos.getInstance().setLocalName(null)
    }
    this.hangupPromise = Promise.resolve(this.media.hangup(async)).catch(
      (reason: any): void => {
        Log.warn('Hangup cleanup failed', reason)
      }
    )
  }

  /**
   * Toggles audio unmuting.
   *
   * @memberof MediaCommunication
   */
  public toggleAudioUnMute() {
    this.media.toggleAudioUnMute()
  }

  /**
   * Toggles audio muting.
   *
   * @memberof MediaCommunication
   */
  public toggleAudioMute() {
    this.media.toggleAudioMute()
  }

  /**
   * Toggles video muting.
   *
   * @memberof MediaCommunication
   */
  public toggleVideoMute() {
    this.media.toggleVideoMute()
  }

  /**
   * Gets call start time.
   *
   * @returns
   * @memberof MediaCommunication
   */
  public getCallStartTime() {
    return this.media.getStartTime()
  }

  /**
   * Sends local chat message.
   *
   * @public
   * @param {string} message
   * @memberof MediaCommunication
   */
  public sendLocalChatMessage(message: string): void {
    this.media.broadcast(PeerConnectionResponseType.TEXT_CHAT_MESSAGE, message)
  }

  /** Whether chat files can be sent now (group calls through the SFU). */
  public canSendChatFiles(): boolean {
    return !!this.sfuCall && this.sfuCall.canSendChatFiles()
  }

  /** Sends a chat file to everyone (group calls through the SFU). */
  public sendChatFile(file: File, onProgress: (progress: number) => void): Promise<void> {
    if (!this.sfuCall) {
      return Promise.reject(new Error('Files need a group call.'))
    }
    return this.sfuCall.sendChatFile(file, onProgress)
  }

  /** Reactions and raised hands go through the SFU (group calls). */
  public canReact(): boolean {
    return !!this.sfuCall
  }

  /** Sends a reaction (one of Reactions.EMOJIS) to everyone; false if not sent. */
  public sendReaction(emoji: string): boolean {
    return !!this.sfuCall && this.sfuCall.sendReaction(emoji)
  }

  /** Raises or lowers this user's hand; late joiners see it too. */
  public setHandRaised(raised: boolean): Promise<void> {
    return this.sfuCall ? this.sfuCall.setHandRaised(raised) : Promise.resolve()
  }

  /** Background blur is offered: group (SFU) calls in browsers that can run it. */
  public canBlurBackground(): boolean {
    return !!this.sfuCall && this.sfuCall.canBlurBackground()
  }

  public isBackgroundBlurred(): boolean {
    return !!this.sfuCall && this.sfuCall.isBackgroundBlurred()
  }

  public setBackgroundBlur(on: boolean): Promise<void> {
    return this.sfuCall ? this.sfuCall.setBackgroundBlur(on) : Promise.resolve()
  }

  /** The camera and microphone stream, null before access was given. */
  public getLocalStream(): MediaStream {
    return this.localStream
  }

  /** The camera track in use (also while sharing the screen). */
  public getCameraTrack(): MediaStreamTrack {
    return this.cameraTrack
  }

  /**
   * Switches to another camera or microphone, before or during the call.
   * The new track keeps the old one's on / off state, and the choice is kept
   * for the next calls.
   *
   * @param kind 'videoinput' or 'audioinput'
   * @param choice a device id, or a camera direction ('user' / 'environment'
   *   on phones)
   * @returns {Promise<void>} rejects when the device cannot be opened (the
   *   previous one stays in use)
   */
  public switchDevice(
    kind: MediaDeviceKind,
    choice: { deviceId?: string; preferredId?: string; facingMode?: string },
    on?: boolean
  ): Promise<void> {
    const run = (): Promise<void> => this.doSwitchDevice(kind, choice, on)
    const next: Promise<void> = this.switching.then(run, run)
    this.switching = next.catch((): void => undefined)
    return next
  }

  private async doSwitchDevice(
    kind: MediaDeviceKind,
    choice: { deviceId?: string; preferredId?: string; facingMode?: string },
    on?: boolean
  ): Promise<void> {
    const stream: MediaStream = this.localStream
    if (!stream || !BaseUtils.isObjectDefined(this.media)) {
      throw new Error('No camera or microphone access yet.')
    }
    const isVideo: boolean = kind === 'videoinput'
    const oldTrack: MediaStreamTrack = isVideo
      ? this.cameraTrack
      : stream.getAudioTracks()[0] || null
    const base: any = DeviceChoice.parse(this.loadingParams.mediaConstraints)[isVideo ? 'video' : 'audio']
    const open = async (wanted: { deviceId?: string; preferredId?: string; facingMode?: string }): Promise<MediaStreamTrack> => {
      const constraints: MediaTrackConstraints = DeviceChoice.constraints(base, wanted)
      const fresh: MediaStream = await navigator.mediaDevices.getUserMedia(
        isVideo ? { video: constraints } : { audio: constraints }
      )
      return isVideo ? fresh.getVideoTracks()[0] : fresh.getAudioTracks()[0]
    }
    // An ended track is already switched off (LiveKit mutes it): the caller
    // says whether it was on.
    const wasOn: boolean = on !== undefined ? on : oldTrack ? oldTrack.enabled : true
    const oldDeviceId: string = oldTrack ? oldTrack.getSettings().deviceId || '' : ''
    // Phones open one camera at a time: free the current one first. A
    // computer keeps it running until the new one works.
    const freeFirst: boolean = isVideo && !!oldTrack && Util.isMobile()
    if (freeFirst) {
      oldTrack.stop()
    }
    let newTrack: MediaStreamTrack
    try {
      newTrack = await open(choice)
    } catch (reason) {
      if (freeFirst) {
        // Back to the camera that worked; failing that, the camera is off.
        try {
          newTrack = await open({ deviceId: oldDeviceId })
          newTrack.enabled = wasOn
          await this.media.replaceLocalTrack(oldTrack, newTrack)
          this.cameraTrack = newTrack
          this.dispatchEvent(CallEvent.LOCAL_TRACK_REPLACED, { oldTrack, newTrack })
        } catch (e) {
          Log.warn('The previous camera could not be reopened.', e)
          this.dispatchEvent(CallEvent.LOCAL_CAMERA_LOST)
        }
      }
      throw reason
    }
    newTrack.enabled = wasOn
    // Before LiveKit adds its own 'ended' listener (see watchLocalTrack).
    this.watchLocalTrack(newTrack)
    await this.media.replaceLocalTrack(oldTrack, newTrack)
    if (oldTrack) {
      oldTrack.stop()
    }
    if (isVideo) {
      this.cameraTrack = newTrack
    }
    const deviceId: string = newTrack.getSettings().deviceId || choice.deviceId || ''
    if (!choice.facingMode) {
      DeviceChoice.save(kind, deviceId)
    }
    this.dispatchEvent(CallEvent.LOCAL_TRACK_REPLACED, { oldTrack, newTrack })
  }

  /**
   * Phones end the camera or microphone when another app takes it or the
   * page sleeps in the background; the browser does not reopen it, and the
   * self view (and what the others see) stays frozen. Listens for that, and
   * for the end of an interruption ('unmute').
   */
  private watchLocalTrack(track: MediaStreamTrack): void {
    if (!track || this.watchedTracks.has(track)) {
      return
    }
    this.watchedTracks.add(track)
    // 'ended' fires only when the device stops by itself, never for stop().
    // Runs before LiveKit's listener, which mutes (disables) the track: note
    // whether it was on.
    track.addEventListener('ended', (): void => {
      this.wasOnWhenEnded.set(track, track.enabled)
      this.onLocalTrackEnded(track)
    })
    track.addEventListener('unmute', (): void => {
      this.dispatchEvent(CallEvent.LOCAL_MEDIA_RESUMED)
    })
  }

  private watchVisibility(): void {
    if (this.visibilityWatched) {
      return
    }
    this.visibilityWatched = true
    document.addEventListener('visibilitychange', (): void => {
      if (document.visibilityState !== 'visible') {
        return
      }
      this.dispatchEvent(CallEvent.LOCAL_MEDIA_RESUMED)
      // Ended in the background (the event may also have been missed).
      const stream: MediaStream = this.localStream
      if (stream) {
        stream.getTracks()
          .filter((track: MediaStreamTrack): boolean => track.readyState === 'ended')
          .forEach((track: MediaStreamTrack): void => { this.endedWhileHidden.add(track) })
      }
      const pending: MediaStreamTrack[] = Array.from(this.endedWhileHidden)
      this.endedWhileHidden.clear()
      pending.forEach((track: MediaStreamTrack): void => this.reopenLocalTrack(track))
    })
  }

  private onLocalTrackEnded(track: MediaStreamTrack): void {
    if (!this.isCurrentLocalTrack(track)) {
      return // replaced meanwhile
    }
    if (document.visibilityState === 'hidden') {
      // Phones open no camera for a page in the background.
      this.endedWhileHidden.add(track)
      return
    }
    this.reopenLocalTrack(track)
  }

  private isCurrentLocalTrack(track: MediaStreamTrack): boolean {
    return !!this.localStream && (track === this.cameraTrack || !!this.localStream.getTrackById(track.id))
  }

  /** Opens the same camera or microphone again (any one if it is gone). */
  private reopenLocalTrack(track: MediaStreamTrack): void {
    if (!this.isCurrentLocalTrack(track) || track.readyState !== 'ended') {
      return
    }
    const kind: MediaDeviceKind = track.kind === 'video' ? 'videoinput' : 'audioinput'
    const deviceId: string = track.getSettings().deviceId || ''
    Log.warn(`MediaCommunication: the ${track.kind === 'video' ? 'camera' : 'microphone'} stopped; opening it again`)
    // preferred, not exact: another device when this one is gone
    const on: boolean = this.wasOnWhenEnded.has(track) ? this.wasOnWhenEnded.get(track) : undefined
    this.switchDevice(kind, { preferredId: deviceId }, on).catch((reason: any): void => {
      this.onError(`Reopening the ${track.kind === 'video' ? 'camera' : 'microphone'} failed: ${reason && reason.message ? reason.message : reason}`)
      // On phones doSwitchDevice already fell back (and reported a loss).
      const cameraLive: boolean = !!this.cameraTrack && this.cameraTrack.readyState === 'live'
      if (track.kind === 'video' && !Util.isMobile() && !cameraLive) {
        this.dispatchEvent(CallEvent.LOCAL_CAMERA_LOST)
      }
    })
  }

  /**
   * Gets call instance.
   *
   * @returns {Call}
   * @memberof MediaCommunication
   */
  public getCall(): Call {
    return this.call
  }

  /**
   * Adds display media to stream.
   *
   * @private
   * @param {MediaStream} stream
   * @memberof MediaCommunication
   */
  private async onUserDisplayMediaSuccess(displayStream: MediaStream) {
    if (!BaseUtils.isObjectDefined(this.media)) {
      Log.error('Call instance is not defined.')
      return
    }
    const { video, audio } = MediaCommunication.displayTracks(displayStream)
    if (!video) {
      Log.error('Display screen has no video track.')
      displayStream.getTracks().forEach((track: MediaStreamTrack) => track.stop())
      this.dispatchEvent(ShareScreenEvent.NOT_ALLOWED)
      return
    }
    this.dispatchEvent(MediaEvent.DISPLAY_MEDIA_DISPLAYED)

    this.media.addDisplayMediaTracks(video, audio)
  }

  /**
   * What the browser offers to share. The call's own tab is left out (it
   * would show itself over and over), and so is the whole system's sound,
   * which would play the call back to everyone; a tab's sound is fine.
   */
  public static readonly DISPLAY_MEDIA_OPTIONS: any = {
    video: { frameRate: { ideal: 15, max: 30 } },
    audio: true,
    selfBrowserSurface: 'exclude',
    systemAudio: 'exclude',
    surfaceSwitching: 'include',
  }

  /**
   * The screen and, when the user shared a tab's sound, its audio. The order
   * of getTracks() is not the video first: Chrome lists audio tracks first,
   * so taking the first track shared the sound instead of the screen.
   *
   * @param {MediaStream} stream from getDisplayMedia
   * @returns {{video: MediaStreamTrack, audio: MediaStreamTrack}} either may be null
   * @memberof MediaCommunication
   */
  public static displayTracks(
    stream: MediaStream
  ): { video: MediaStreamTrack; audio: MediaStreamTrack } {
    return {
      video: stream.getVideoTracks()[0] || null,
      audio: stream.getAudioTracks()[0] || null,
    }
  }

  /**
   * Requests local media and ICE servers.
   *
   * @private
   * @memberof MediaCommunication
   */
  private requestMediaAndIceServers(): void {
    this.getMediaPromise = this.maybeGetMedia()
    this.getIceServersPromise = this.maybeGetIceServers()
  }

  /**
   * Joins room in signaling service.
   *
   * @private
   * @returns {Promise<any>}
   * @memberof MediaCommunication
   */
  private async joinRoom(query: string = window.location.search): Promise<any> {
    // A locked room answers KNOCK: wait until the host lets this person in,
    // then join again with the admitted knock.
    let admit: string = ''
    for (;;) {
      const reply: any = await this.postJoin(query, admit)
      if (!StringUtils.equals(reply.result, 'KNOCK')) {
        return reply.params
      }
      admit = await this.waitForHost(reply.params.knock_id)
    }
  }

  /**
   * Knocks until the host answers: the knock id once admitted, '' when the
   * knock ran out (knock again). Rejects with {knock: true} when denied or
   * given up.
   */
  private waitForHost(knockId: string): Promise<string> {
    const url: string = `${this.room.server}/knock/${this.room.id}/${encodeURIComponent(knockId)}`
    return new Promise((resolve: (id: string) => void, reject: (reason: any) => void): void => {
      let timer: number = 0
      let done: boolean = false
      const finish = (state: string, result?: string): void => {
        if (done) {
          return
        }
        done = true
        window.clearTimeout(timer)
        this.cancelKnock = null
        if (state !== 'expired') {
          this.dispatchEvent(CallEvent.KNOCK_ENDED, state)
        }
        if (state === 'admitted' || state === 'expired') {
          resolve(result || '')
        } else {
          const error: any = new Error(`Knock ${state}`)
          error.knock = true
          reject(error)
        }
      }
      this.cancelKnock = (): void => {
        Util.sendAsyncUrlRequest('POST', url, new URLSearchParams({ cancel: '1' }).toString(),
          { 'Content-Type': 'application/x-www-form-urlencoded' }).catch((): void => undefined)
        finish('cancelled')
      }
      const poll = (): void => {
        Util.sendAsyncUrlRequest('POST', url)
          .then((response: any): void => {
            const reply: any = Util.parseJSON(response) || {}
            if (reply.state === 'admitted') {
              finish('admitted', knockId)
            } else if (reply.state === 'denied') {
              finish('denied')
            } else if (reply.state === 'gone') {
              finish('expired')
            } else if (!done) {
              timer = window.setTimeout(poll, (reply.poll_seconds || 3) * 1000)
            }
          })
          .catch((): void => {
            if (!done) {
              timer = window.setTimeout(poll, 3000)
            }
          })
      }
      this.dispatchEvent(CallEvent.KNOCKING, (): void => {
        if (this.cancelKnock) {
          this.cancelKnock()
        }
      })
      poll()
    })
  }

  /** Stops waiting for the host (the call is being left). */
  public stopKnocking(): void {
    if (this.cancelKnock) {
      this.cancelKnock()
    }
  }

  /** POST /join: the reply ({result, params}) when it is SUCCESS or KNOCK. */
  private postJoin(query: string, admit: string): Promise<any> {
    return new Promise((resolve: any, reject: any): any => {
      if (!BaseUtils.isObjectDefined(this.room.id)) {
        reject(Error('Missing room ID.'))
      }

      const path: string = `${this.room.server}/join/${this.room.id}${query}`
      const headers: Record<string, string> = {}
      const secret: string = HostControls.secret(this.room.id)
      if (secret) {
        headers['X-QH-Host'] = secret
      }
      if (admit) {
        headers['X-QH-Admit'] = admit
      }
      Util.sendAsyncUrlRequest('POST', path, undefined, headers)
        .then((response: any): void => {
          const responseObj: any = Util.parseJSON(response)
          if (!responseObj) {
            reject(Error('Error parsing response JSON.'))
            return
          }
          if (StringUtils.equals(responseObj.result, 'KNOCK')) {
            resolve(responseObj)
            return
          }
          if (!StringUtils.equals(responseObj.result, 'SUCCESS')) {
            reject(Error(`Registration error: ${responseObj.result}`))
            if (StringUtils.equals(responseObj.result, 'FULL')) {
              const getPath: string = `${this.room.server}/r/${this.room.id}${window.location.search}`
              window.location.assign(getPath)
            }
            return
          }
          Log.log('Joined the room.')
          resolve(responseObj)
        })
        .catch((reason: any): void => {
          reject(Error(`Failed to join the room: ${reason.message}`))
          return
        })
    })
  }

  /**
   * Asynchronously request local video and audio if needed.
   *
   * @private
   * @returns {Promise<any>}
   * @memberof MediaCommunication
   */
  private maybeGetMedia(): Promise<any> {
    const needStream: boolean =
      this.loadingParams.mediaConstraints.audio !== false ||
      this.loadingParams.mediaConstraints.video !== false
    let mediaPromise: Promise<any> = null
    const kept: MediaStream = needStream ? this.reusableLocalStream() : null
    if (kept) {
      // Rejoin: the camera and microphone kept running since the hangup
      // (SfuCall.hangup). Opening them a second time left one of the two
      // captures frozen on phones (the self view stopped moving).
      mediaPromise = Promise.resolve().then((): void => this.onUserMediaSuccess(kept))
    } else if (needStream) {
      // Whatever is left of an earlier stream (e.g. its camera ended): free
      // it first, phones open one camera at a time.
      this.stopLocalStream()
      const mediaConstraints: MediaConstraints =
        this.loadingParams.mediaConstraints
      mediaPromise = navigator.mediaDevices
        // The camera and microphone chosen in an earlier call, if still there.
        .getUserMedia(DeviceChoice.withSavedDevices(mediaConstraints))
        .catch((reason: any): any => {
          if (reason.name !== 'NotFoundError') {
            throw reason
          }
          return navigator.mediaDevices
            .enumerateDevices()
            .then((devices: MediaDeviceInfo[]): any => {
              const cam: MediaDeviceInfo = devices.find(
                (device: MediaDeviceInfo): boolean => {
                  return device.kind === 'videoinput'
                }
              )
              const mic: MediaDeviceInfo = devices.find(
                (device: MediaDeviceInfo): boolean => {
                  return device.kind === 'audioinput'
                }
              )
              const audioConstraint: MediaTrackConstraints = {
                echoCancellation: true,
              }
              const constraints: MediaStreamConstraints = {
                audio: audioConstraint,
                video: cam && mediaConstraints.video,
              }
              if (!!navigator.mediaDevices.getUserMedia) {
                return navigator.mediaDevices.getUserMedia(constraints)
              } else {
                Log.warn(
                  'Feature not supported. Please update your browser to the newest release.'
                )
              }
            })
        })
        .then((stream: MediaStream): any => {
          this.onUserMediaSuccess(stream)
        })
        .catch((reason: any): void => {
          this.onError(`Error getting local media: ${reason.message}`)
          this.onUserMediaError(reason)
        })
    } else {
      mediaPromise = Promise.resolve()
    }

    return mediaPromise
  }

  /**
   * The local stream of the previous call, when all its tracks still run;
   * null when there is none or its camera or microphone has ended.
   */
  private reusableLocalStream(): MediaStream {
    const stream: MediaStream = this.localStream
    if (!stream) {
      return null
    }
    const tracks: MediaStreamTrack[] = stream.getTracks()
    if (tracks.length === 0 || tracks.some((track: MediaStreamTrack): boolean => track.readyState !== 'live')) {
      return null
    }
    // A camera lost during the call (no video track left): open it again.
    const constraints: MediaConstraints = this.loadingParams.mediaConstraints
    if ((constraints.video !== false && stream.getVideoTracks().length === 0) ||
        (constraints.audio !== false && stream.getAudioTracks().length === 0)) {
      return null
    }
    return stream
  }

  /** Stops the camera and microphone of the current local stream. */
  private stopLocalStream(): void {
    if (!this.localStream) {
      return
    }
    this.localStream.getTracks().forEach((track: MediaStreamTrack): void => track.stop())
    this.localStream = null
    this.cameraTrack = null
  }

  /**
   * Handles local media initialize success.
   *
   * @private
   * @param {MediaStream} stream
   * @memberof MediaCommunication
   */
  private onUserMediaSuccess(stream: MediaStream): void {
    if (!BaseUtils.isObjectDefined(this.media)) {
      Log.warn('Call instance is not defined.')
      return
    }
    this.localStream = stream
    this.cameraTrack = stream.getVideoTracks()[0] || null
    stream.getTracks().forEach((track: MediaStreamTrack): void => this.watchLocalTrack(track))
    this.watchVisibility()
    this.media.setLocalStream(stream)
    this.dispatchEvent(CallEvent.LOCAL_STREAM_ADDED, stream)
  }

  /**
   * Handles local media initialize error.
   *
   * @private
   * @param {any} error
   * @memberof MediaCommunication
   */
  private onUserMediaError(reason: any): void {
    const errorMessage: string =
      `Failed to get access to local media. Error name was ${reason.name}.` +
      'Continuing without sending a stream.'
    this.onError(`getUserMedia error: ${errorMessage}`)
    alert(t('Your camera and microphone could not be opened ({error}). The call continues without them.', { error: reason.name }))
  }

  /**
   * Asynchronously request an ICE server if needed.
   *
   * @private
   * @returns {Promise<any>}
   * @memberof MediaCommunication
   */
  private maybeGetIceServers(): Promise<any> {
    const shouldRequestIceServers =
      // LiveKit hands out its own TURN servers and credentials.
      !this.loadingParams.sfu &&
      this.loadingParams.iceServerRequestUrl &&
      this.loadingParams.iceServerRequestUrl.length > 0 &&
      this.loadingParams.peerConnectionConfig.iceServers &&
      this.loadingParams.peerConnectionConfig.iceServers.length === 0

    let iceServerPromise: Promise<any> = null
    if (shouldRequestIceServers) {
      const requestURL: string = this.loadingParams.iceServerRequestUrl
      iceServerPromise = Util.requestIceServers(
        requestURL,
        this.loadingParams.iceServerTransports
      )
        .then((iceServers: any): void => {
          const servers = this.loadingParams.peerConnectionConfig.iceServers
          this.loadingParams.peerConnectionConfig.iceServers =
            servers.concat(iceServers)
        })
        .catch((reason: any): void => {
          // Error retrieving ICE servers.
          const message: string =
            'No TURN server; unlikely that media will traverse networks.'
          this.dispatchEvent(CallEvent.STATUS_MESSAGE, message)
          Log.warn(reason.message)
        })
    } else {
      iceServerPromise = Promise.resolve()
    }
    return iceServerPromise
  }

  /**
   * Sends request to create PeerConnection client and start RTC signaling.
   *
   * @private
   * @param {SessionInit} sessionInit
   * @memberof MediaCommunication
   */
  private startRtcSignaling(sessionInit: SessionInit): void {
    this.call.setRoom(this.room)
    this.call.startRtcSignaling(sessionInit)
  }

  /**
   * Resolves response signaling message.
   *
   * @private
   * @param {string} message the message
   * 
   * @memberof MediaCommunication
   */
  private onReceiveColliderChannelMessage(message: string): void {
    let messageJson: any = Util.parseJSON(message)
    if (typeof messageJson === 'string') {
      messageJson = Util.parseJSON(messageJson)
    }
    if (!BaseUtils.isObjectDefined(messageJson)) {
      Log.warn(
        'MediaCommunication::onReceiveColliderChannelMessage No message defined.'
      )
      return
    }

    const type: string = messageJson.type
    if (PeerConnectionResponseType.isBye(type)) {
      this.onRemoteHangup(messageJson.sessionId)
      return
    }

    if (PeerConnectionResponseType.isPing(type)) {
      this.onPingRequest()
      return
    }

    if (PeerConnectionResponseType.isRemoteIceComplete(type)) {
      this.onRemoteIceComplete(messageJson)
      return
    }

    if (PeerConnectionResponseType.isUnreachableClient(type)) {
      this.onUnreachableClient(messageJson.body)
      return
    }

    if (PeerConnectionResponseType.isTextChatMessage(messageJson)) {
      this.onRemoteTextChatMessage(Util.parseJSON(messageJson.body))
      return
    }

    if (PeerConnectionResponseType.isResponse(type)) {
      let body: any = messageJson.body
      if (typeof messageJson.body === 'string') {
        body = Util.parseJSON(messageJson.body)
      }
      if (BaseUtils.isObjectDefined(body)) {
        const name: string = body.name
        this.resolveResponseSignalingMessage(name, body)
        return
      }
    }

    // forward the message to the call instance
    // to use it in RTC connection
    this.call.receiveColliderChannelMessage(message)
  }

  /**
   * Handles unexpected Collider channel close.
   *
   * @private
   * @memberof MediaCommunication
   */
  private onColliderChannelClose(): void {
    if (this.isReconnecting) {
      return // a reconnect attempt's socket closed; the loop goes on
    }
    const roomId: string = this.room ? this.room.id : null
    const clientId: string = this.loadingParams.clientID
    if (!roomId || !clientId) {
      this.dispatchEvent(CallEvent.WEBSOCKET_CLOSED)
      return
    }
    // The peer connections don't need the channel while media flows: reopen
    // it with the same client id instead of ending the call. The collider
    // keeps the client for a few seconds after a disconnect.
    this.reconnectColliderChannel(roomId, clientId)
  }

  /**
   * Reopens the signaling channel and registers again; hangs up if that fails.
   *
   * @private
   * @param {string} roomId
   * @param {string} clientId
   * @memberof MediaCommunication
   */
  private async reconnectColliderChannel(roomId: string, clientId: string) {
    this.isReconnecting = true
    try {
      for (const delay of MediaCommunication.RECONNECT_DELAYS_MS) {
        await new Promise((resolve: any): void => {
          window.setTimeout(resolve, delay)
        })
        if (this.loadingParams.clientID !== clientId) {
          return // hung up or rejoined meanwhile
        }
        try {
          await this.colliderService.open()
          await this.colliderService.register(roomId, clientId)
          Log.log('Signaling channel reconnected.')
          return
        } catch (reason) {
          Log.warn('Signaling channel reconnect failed', reason)
        }
      }
      this.dispatchEvent(CallEvent.WEBSOCKET_CLOSED)
    } finally {
      this.isReconnecting = false
    }
  }

  /**
   * Destroy application transmitter.
   */
  onColliderChannelDestroy(): void {
    this.dispatchEvent(ColliderServiceEvent.DESTROY)
  }

  /**
   * Responds on ping request.
   *
   * @private
   * @memberof MediaCommunication
   */
  private onPingRequest(): void {
    this.colliderService.respondOnPingRequest()
  }

  private onRemoteIceComplete(data: any) {
    this.call.onRemoteIceComplete(data)
  }

  /**
   *
   *
   * @private
   * @param {string} clientId
   * @memberof MediaCommunication
   */
  private onUnreachableClient(clientId: string): void {
    // A client can share several sessions with us; remove every tile.
    const sessionIds: string[] = this.call.onRemoteHangupByClientId(clientId)
    sessionIds.forEach((sessionId: string) => {
      this.dispatchEvent(CallEvent.REMOTE_HANGUP, sessionId)
    })
  }

  /**
   * Setups call events.
   *
   * @private
   * @memberof MediaCommunication
   */
  private setupCallEvents() {
    this.call.addEventListener(
      CallEvent.REMOTE_SDP_PROTOCOL_RECEIVED,
      (data: any): void => {
        this.onRemoteSdpProtocolReceived(data)
      },
      this
    )
    this.call.addEventListener(
      CallEvent.REMOTE_STREAM_ADDED,
      (data: any): void => {
        this.onRemoteStreamAdded(data)
      },
      this
    )
    this.call.addEventListener(
      CallEvent.LOCAL_STREAM_ADDED,
      (data: any): void => {
        this.onLocalStreamAdded(data.stream)
      },
      this
    )

    this.call.addEventListener(
      CallEvent.SIGNALING_STATE_CHANGE,
      (): void => {
        this.dispatchEvent(CallEvent.SIGNALING_STATE_CHANGE)
      },
      this
    )

    this.call.addEventListener(
      CallEvent.ICE_CONNECTION_STATE_CHANGE,
      (): void => {
        this.dispatchEvent(CallEvent.ICE_CONNECTION_STATE_CHANGE)
      },
      this
    )
    this.call.addEventListener(
      CallEvent.NEW_ICE_CANDIDATE,
      (data: any): void => {
        this.dispatchEvent(CallEvent.NEW_ICE_CANDIDATE, data)
      },
      this
    )

    this.call.addEventListener(
      CallEvent.REMOTE_TEXT_CHAT_MESSAGE,
      (data: any): void => {
        this.onRemoteTextChatMessage(data.message)
      },
      this
    )

    this.call.addEventListener(
      CallEvent.STATUS_MESSAGE,
      (message: string): void => {
        this.dispatchEvent(CallEvent.STATUS_MESSAGE, message)
      },
      this
    )
    this.call.addEventListener(
      CallEvent.ERROR,
      (message: string): void => {
        this.dispatchEvent(CallEvent.ERROR, message)
      },
      this
    )

    this.call.addEventListener(
      CallEvent.CALLER_STARTED,
      (room: Room) => {
        this.dispatchEvent(CallEvent.CALLER_STARTED, room)
      },
      this
    )

    this.call.addEventListener(
      CallEvent.LOCAL_VIDEO_MEDIA_CHANGE,
      (options: VideoTrackEventOptions) => {
        this.dispatchEvent(CallEvent.LOCAL_VIDEO_MEDIA_CHANGE, options)
      },
      this
    )
  }

  /**
   * Forwards the SFU call's events; they carry the same data as Call's.
   *
   * @private
   * @memberof MediaCommunication
   */
  private setupSfuCallEvents(): void {
    const forwarded: string[] = [
      CallEvent.REMOTE_CLIENT_REGISTERED,
      CallEvent.REMOTE_STREAM_ADDED,
      CallEvent.REMOTE_SDP_PROTOCOL_RECEIVED,
      CallEvent.REMOTE_HANGUP,
      CallEvent.REMOTE_TEXT_CHAT_MESSAGE,
      CallEvent.REMOTE_CHAT_FILE,
      CallEvent.LOCAL_VIDEO_MEDIA_CHANGE,
      CallEvent.STATUS_MESSAGE,
      CallEvent.ERROR,
      CallEvent.WEBSOCKET_CLOSED,
      CallEvent.ACTIVE_SPEAKERS_CHANGED,
      CallEvent.REMOTE_SCREEN_SHARE,
      CallEvent.REMOTE_PARTICIPANT_INFO,
      CallEvent.REMOTE_REACTION,
      CallEvent.REMOTE_HAND,
      CallEvent.CONNECTION_QUALITY,
      CallEvent.CONNECTION_STATE,
      CallEvent.LOCAL_SELF_VIEW,
      CallEvent.BACKGROUND_BLUR_FAILED,
    ]
    forwarded.forEach((type: string) => {
      this.sfuCall.addEventListener(
        type,
        (data: any): void => {
          this.dispatchEvent(type, data)
        },
        this
      )
    })
    this.sfuCall.addEventListener(
      CallEvent.CALLER_STARTED,
      (): void => {
        this.dispatchEvent(CallEvent.CALLER_STARTED, this.room)
      },
      this
    )
  }

  /**
   * Handles remote hangup signal.
   *
   * @private
   * @param {string} sessionId
   * @memberof MediaCommunication
   */
  private onRemoteHangup(sessionId: string) {
    this.dispatchEvent(CallEvent.REMOTE_HANGUP, sessionId)
    this.call.onRemoteHangup(sessionId)
  }

  /**
   * Handles remote SPD protocol received.
   *
   * @private
   * @param {*} data
   * @memberof MediaCommunication
   */
  private onRemoteSdpProtocolReceived(data: any) {
    this.dispatchEvent(CallEvent.REMOTE_SDP_PROTOCOL_RECEIVED, data)
  }

  /**
   * Handles remote stream added.
   *
   * @private
   * @param {*} data
   * @memberof MediaCommunication
   */
  private onRemoteStreamAdded(data: any) {
    this.dispatchEvent(CallEvent.REMOTE_STREAM_ADDED, data)
  }

  /**
   * Handles local stream added.
   *
   * @private
   * @param {MediaStream} stream
   * @memberof MediaCommunication
   */
  private onLocalStreamAdded(stream: MediaStream) {
    this.dispatchEvent(CallEvent.LOCAL_STREAM_ADDED, stream)
  }

  /**
   * Handles remote text chat message received.
   *
   * @private
   * @param {string} message
   * @memberof MediaCommunication
   */
  private onRemoteTextChatMessage(message: any) {
    this.dispatchEvent(CallEvent.REMOTE_TEXT_CHAT_MESSAGE, message.data)
  }

  /**
   * Handles session initialization from a remtoe peer.
   *
   * @private
   * @param {SessionOptions} sessionOptions
   * @memberof MediaCommunication
   */
  private onRemoteSession(sessionOptions: SessionOptions): void {
    const sessionInit: SessionInit = new SessionInit()
    sessionInit.addSession(sessionOptions.session)
    this.startRtcSignaling(sessionInit)
  }

  /**
   * Handles remote peer registered.
   *
   * @private
   * @param {RegisterOptions} registerOptions
   * @memberof MediaCommunication
   */
  private onRemoteClientRegistered(registerOptions: RegisterOptions) {
    this.call
      .setSessionOtherClientId(registerOptions)
      .then(() => {
        this.dispatchEvent(CallEvent.REMOTE_CLIENT_REGISTERED, registerOptions)
      })
      .catch(() => {
        Log.warn('Remote client cannot be registered.')
      })
  }

  /**
   * Handles error message.
   *
   * @private
   * @param {any} message
   * @memberof MediaCommunication
   */
  private onError(message: any): void {
    this.dispatchEvent(CallEvent.ERROR, message)
  }

  /**
   * Resolves response signaling message.
   *
   * @private
   * @param {string} name
   * @param {string} status
   * @memberof MediaCommunication
   */
  private resolveResponseSignalingMessage(name: string, body: any) {
    switch (name) {
      case 'register':
        this.onRegister(body)
        break
      case 'remoteSession':
        this.onRemoteSession(body)
        break
      case 'remoteClientRegistered':
        this.onRemoteClientRegistered(body)
        break
    }
  }

  /**
   * Handles goapp register response.
   *
   * @private
   * @param {*} body
   * @memberof MediaCommunication
   */
  private onRegister(body: any) {
    if (StringUtils.equals(body.status, 'ok')) {
      Log.log('Client has successfully registered in the Collider service.')
    }
    // this.call.consumeRemoteMessages();
  }
}
