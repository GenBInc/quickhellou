import { BaseUtils } from '../genb/base/utils/BaseUtils'
import { HTMLUtils } from '../genb/base/utils/HTMLUtils'
import { AppControllerEvent } from './AppControllerEvent'
import { CallEvent } from './CallEvent'
import { ParticipantInfo } from './application/model/ParticipantInfo'
import { LoadingParams } from './LoadingParams'
import { Util } from './Util'
import { IconSet } from './IconSet'
import { TextChat } from './application/TextChat'
import { IncomingChatFile } from './application/TextChat'
import { StringUtils } from '../genb/base/utils/StringUtils'
import { EventDispatcherService } from '../genb/base/services/EventDispatcherService'
import { InvitationView } from './InvitationView'
import { RemoteVideos } from './application/RemoteVideos'
import { Room } from './application/model/Room'
import { RemoteVideosEvent } from './application/model/RemoteVideosEvent'
import { MediaCommunication } from './application/controller/MediaCommunication'
import { MediaEvent } from './application/model/MediaEvent'
import { Log } from '../genb/base/utils/Log'
import { RegisterOptions } from './application/model/RegisterOptions'
import { ScreenShareButtonComponent } from './application/controller/ScreenShareButtonComponent'
import { ShareScreenEvent } from './application/model/ShareScreenEvent'
import { VideoTrackEventOptions } from './application/model/VideoTrackEventOptions'
import { RoomSelection } from './RoomSelection'
import { UIConstants } from './UIConstants'
import { FormService } from '../../com/genb/base/services/FormService'
import { ColliderServiceEvent } from './application/model/ColliderServiceEvent'
import { ParticipantNotifier } from './application/ParticipantNotifier'
import { StartedRoom } from './StartedRoom'
import { CallControls } from './application/CallControls'
import { CallNotice } from './application/CallNotice'
import { HostControls, KnockScreen } from './application/HostControls'
import { CallShortcuts } from './application/CallShortcuts'
import { DeviceChoice } from './application/DeviceChoice'
import { DeviceSettings } from './application/DeviceSettings'
import { InviteQr } from './application/InviteQr'
import { PictureInPicture } from './application/PictureInPicture'
import { PreJoin } from './application/PreJoin'
import { Reactions } from './application/Reactions'
import { DisplayName } from './application/DisplayName'
import { BackgroundBlur } from './application/controller/BackgroundBlur'
import { t, displayName } from './i18n/I18n'
import { LanguageSwitcher } from './i18n/LanguageSwitcher'

/**
 * Quick Hellou controller.
 *
 * @export
 * @class AppController
 */
export class AppController extends EventDispatcherService {
  private hangupSvg: HTMLElement
  private icons: HTMLElement
  private localVideo: HTMLVideoElement
  private miniVideo: HTMLVideoElement
  private sharingDiv: HTMLElement
  private videosDiv: HTMLElement
  private roomLinkHref: HTMLLinkElement
  private roomLinkHrefWaiting: HTMLLinkElement
  private rejoinDiv: HTMLElement
  private textChatButton: HTMLElement
  private rejoinButton: HTMLElement
  /** True between a hangup and the next rejoin; prevents a second teardown. */
  private isHungUp: boolean = false
  /** Set once destroy() ran; this controller's leftover DOM handlers become no-ops. */
  private isDestroyed: boolean = false
  private newRoomButton: HTMLElement
  private fullscreenIcon: HTMLElement
  private hellouLogoFooterDiv: HTMLElement
  private overlayDiv: HTMLElement
  private overlayWaitingDiv: HTMLElement
  /** The waiting overlay with the invitation has been shown. */
  private invitationOffered: boolean = false
  private closeOverlayButton: HTMLElement
  private textChat: TextChat
  private deviceSettings: DeviceSettings
  private preJoin: PreJoin
  private callControls: CallControls
  private callNotice: CallNotice
  /** Set while this browser is the room's host and in the call. */
  private hostControls: HostControls = null
  private knockScreen: KnockScreen = new KnockScreen()
  private reactions: Reactions
  private pictureInPicture: PictureInPicture
  private shortcuts: CallShortcuts
  /** Shows "Your connection is weak" when it stays weak for a moment. */
  private weakConnectionTimer: number = 0
  /**
   * What the self view shows for the camera: the blurred copy while
   * background blur is on (SFU calls), else null (the camera itself).
   */
  private selfView: { camera: MediaStreamTrack; shown: MediaStreamTrack } = null
  /** Blurred copies shown so far, to recognise them in the video elements. */
  private blurredCopies: MediaStreamTrack[] = []
  /** Background blur is being turned on or off. */
  private blurBusy: boolean = false
  /** Holding Space turned the microphone on. */
  private talkingWithSpace: boolean = false
  /** Picture-in-picture follows the layout (removed on destroy). */
  private onLayoutChanged = (): void => {
    this.pictureInPicture.follow()
  }

  private loadingParams: LoadingParams

  private mediaCommunication: MediaCommunication
  private remoteVideos: RemoteVideos
  private participantNotifier: ParticipantNotifier = new ParticipantNotifier()
  private shareScreenButton: ScreenShareButtonComponent

  // to revise

  private initType: string
  private videoAppUrl: string
  private roomLink: string
  private localStream: MediaStream

  // helpers

  private hideIconsAfterTimeout: number
  private muteAudioIconSet: IconSet
  private muteVideoIconSet: IconSet
  private fullscreenIconSet: IconSet

  private inlineLoadingParams: object

  /**
   * Creates an instance of AppController.
   *
   * @param roomId the room ID
   * @param initType the init type
   * @param videoAppUrl the video app URL
   *
   * @memberof AppController
   */
  constructor(roomId: string, initType: string, videoAppUrl: string) {
    super()
    this.loadingParams = new LoadingParams(roomId)
    this.initType = initType
    this.videoAppUrl = videoAppUrl
  }

  /**
   * Intializes the controller.
   *
   * @memberof AppController
   */
  public init(): void {
    const formService = new FormService()
    formService
      .post(
        `${this.videoAppUrl}/api/video-settings/${this.loadingParams.roomID}`
      )
      .then((data) => {
        this.loadingParams.load(JSON.parse(data))
        this.onParamsLoaded()
      })
  }

  /**
   * Destroy application transmitter.
   */
  public destroy(): void {
    if (this.isDestroyed) {
      return
    }
    this.isDestroyed = true
    this.participantNotifier.destroy()
    this.destroyCallExtras()
    // Tear the current call down before a new controller is created on the same
    // page: otherwise its camera, signaling socket and peer connections keep
    // running and push streams into the shared RemoteVideos (duplicate users).
    if (!this.isHungUp && BaseUtils.isObjectDefined(this.mediaCommunication)) {
      this.isHungUp = true
      this.mediaCommunication.hangupCall(true)
    }
    if (BaseUtils.isObjectDefined(this.remoteVideos)) {
      this.remoteVideos.removeAllRemoteVideo()
    }
    const done: Promise<any> = BaseUtils.isObjectDefined(this.mediaCommunication)
      ? this.mediaCommunication.whenHungUp()
      : Promise.resolve()
    done.then((): void => {
      this.dispatchEvent(AppControllerEvent.DESTROY)
    })
  }

  public onParamsLoaded(): void {
    this.createCommunication()

    Log.log(
      'Initializing; Room ID ' +
        (BaseUtils.isObjectDefined(this.loadingParams.roomID)
          ? `= ${this.loadingParams.roomID}`
          : 'not defined') +
        '.'
    )

    this.hangupSvg = HTMLUtils.get(UIConstants.hangupSvg)
    this.icons = HTMLUtils.get(UIConstants.icons)
    this.localVideo = HTMLUtils.get(UIConstants.localVideo) as HTMLVideoElement
    this.miniVideo = HTMLUtils.get(UIConstants.miniVideo) as HTMLVideoElement
    this.sharingDiv = HTMLUtils.get(UIConstants.sharingDiv)
    this.initRemoteVideos()
    this.videosDiv = HTMLUtils.get(UIConstants.videosDiv)
    this.roomLinkHref = HTMLUtils.get(
      UIConstants.roomLinkHref
    ) as HTMLLinkElement
    this.roomLinkHrefWaiting = HTMLUtils.get(
      UIConstants.roomLinkHrefWaiting
    ) as HTMLLinkElement
    this.rejoinDiv = HTMLUtils.get(UIConstants.rejoinDiv)
    this.textChatButton = HTMLUtils.get(UIConstants.textChatButton)
    this.rejoinButton = HTMLUtils.get(UIConstants.rejoinButton)
    this.newRoomButton = HTMLUtils.get(UIConstants.newRoomButton)
    this.fullscreenIcon = HTMLUtils.get(UIConstants.fullscreenSvg)
    this.hellouLogoFooterDiv = HTMLUtils.get(UIConstants.hellouLogoFooterDiv)
    this.overlayDiv = HTMLUtils.get(UIConstants.overlayDiv)
    this.overlayWaitingDiv = HTMLUtils.get(UIConstants.overlayWaitingDiv)
    this.closeOverlayButton = HTMLUtils.get(UIConstants.closeOverlayButton)
    this.textChat = new TextChat(
      HTMLUtils.get(UIConstants.textChat.chatWindow),
      this.textChatButton,
      this.videosDiv,
      {
        sendText: (text: string): void => {
          this.mediaCommunication.sendLocalChatMessage(text)
        },
        canSendFiles: (): boolean => this.mediaCommunication.canSendChatFiles(),
        sendFile: (file: File, onProgress: (progress: number) => void): Promise<void> =>
          this.mediaCommunication.sendChatFile(file, onProgress),
      }
    )
    // Files go through the SFU; calls without it carry text only.
    this.textChat.setFilesSupported(!!this.loadingParams.sfu)
    this.setupCallExtras()

    this.newRoomButton.addEventListener(
      'click',
      (): void => {
        this.onNewRoomClick()
      },
      false
    )
    this.rejoinButton.addEventListener(
      'click',
      (): void => {
        this.onRejoinClick()
      },
      false
    )
    this.closeOverlayButton.addEventListener(
      'click',
      (): void => {
        this.onCloseOverlayClick()
      },
      false
    )
    const overlayButtonsList: HTMLElement[] = HTMLUtils.array(
      '.button--send-invitation'
    )

    const sendInvitationCloserButtonList: HTMLElement[] = HTMLUtils.array(
      '.overlay__closer-button'
    )
    sendInvitationCloserButtonList.forEach(
      (sendInvitationCloserButton: HTMLElement) => {
        sendInvitationCloserButton.addEventListener('click', (event): void => {
          this.closeOverlay(
            HTMLUtils.get(`.${sendInvitationCloserButton.dataset.screen}`),
            HTMLUtils.array(
              `.button--overlay[data-screen='${sendInvitationCloserButton.dataset.screen}']`
            )
          )
        })
      }
    )

    overlayButtonsList.forEach((overlayButton: HTMLElement): void => {
      const screen: string = overlayButton.dataset.screen
      const overlaySelector: string = `.${screen}`
      const selectedOverlayButtonsList: HTMLElement[] = HTMLUtils.array(
        `.button--overlay[data-screen='${screen}']`
      )
      overlayButton.onclick = (): void => {
        this.closeAllOverlays()
        const sendInvitationOverlay: HTMLElement =
          HTMLUtils.get(overlaySelector)
        sendInvitationOverlay.classList.remove('hidden')

        const sendInvitationResult: HTMLElement = HTMLUtils.get(
          `.overlay--${screen}__result`
        )
        sendInvitationResult.classList.add('hidden')
        const sendInvitationResultMessage: HTMLElement = HTMLUtils.get(
          `.overlay--${screen}__result-message`
        )
        sendInvitationResultMessage.innerHTML = ''
        const sendInvitationBody: HTMLElement = HTMLUtils.get(
          `.overlay--${screen}__body`
        )
        sendInvitationBody.classList.remove('hidden')
        selectedOverlayButtonsList.forEach(
          (inviteButton: HTMLElement): void => {
            inviteButton.classList.add('js-active')
          }
        )
      }
    })

    const schedulerButton: HTMLElement = HTMLUtils.get(
      '.button--setup-future-talk'
    )
    schedulerButton.addEventListener('click', (event: any) => {
      const setupFutureTalkOverlay: HTMLElement = HTMLUtils.get(
        '.overlay--setup-future-talk'
      )
      if (BaseUtils.isObjectDefined(setupFutureTalkOverlay)) {
        setupFutureTalkOverlay.classList.remove('hidden')
      }
    })

    this.shareScreenButton = new ScreenShareButtonComponent(
      HTMLUtils.get('.button--share-screen')
    )
    if (!Util.isMobile() && !Util.isEdgeHTML()) {
      this.shareScreenButton.init()
      this.shareScreenButton.addEventListener(
        ShareScreenEvent.START_SHARING,
        () => {
          this.mediaCommunication.displayMedia()
        },
        this
      )

      this.shareScreenButton.addEventListener(
        ShareScreenEvent.STOP_SHARING,
        () => {
          this.mediaCommunication.stopSendingDisplayMedia()
        },
        this
      )
    } else {
      this.shareScreenButton.disableSharingState()
    }

    // send invitation view
    // tslint:disable-next-line:no-unused-expression
    new InvitationView(HTMLUtils.get('.send-invitation'))

    this.muteAudioIconSet = new IconSet(UIConstants.muteAudioSvg)
    this.muteVideoIconSet = new IconSet(UIConstants.muteVideoSvg)
    this.fullscreenIconSet = new IconSet(UIConstants.fullscreenSvg)

    this.roomLink = StringUtils.EMPTY
    this.localStream = null

    this.createCall()

    // If the params has a roomID specified, we should connect to that room
    // immediately. If not, show the room selection UI.
    if (this.loadingParams.roomID) {
      this.updateInvitationLinks(this.loadingParams.roomID)

      if (StringUtils.equals(this.loadingParams.additionalParam, 'setup')) {
        this.roomSelectedHander(this.loadingParams.roomID)
      } else {
        // Ask the user to confirm.
        if (!RoomSelection.matchRandomRoomPattern(this.loadingParams.roomID)) {
          // Show the room name only if it does not match the random room pattern.
          const confirmJoinRoomSpanElement: HTMLElement = HTMLUtils.get(
            UIConstants.confirmJoinRoomSpan
          )
          confirmJoinRoomSpanElement.textContent = ` "${this.loadingParams.roomID}"`
        }
        const confirmJoinDiv: HTMLElement = HTMLUtils.get(
          UIConstants.confirmJoinDiv
        )
        this.show(confirmJoinDiv)

        const confirmJoinButtonElement: HTMLElement = HTMLUtils.get(
          UIConstants.confirmJoinButton
        )
        confirmJoinButtonElement.addEventListener('click', (): void => {
          this.confirmJoin(confirmJoinDiv)
        })

        if (this.loadingParams.bypassJoinConfirmation) {
          this.hide(confirmJoinDiv)
          this.setupCall()
        } else if (
          this.initType === 'instant' ||
          StartedRoom.consume(this.loadingParams.roomID)
        ) {
          // Started from the home page in this tab: no "Join" step, and the
          // invitation overlay at once (the link is known; connecting to the
          // call takes a few seconds more).
          this.confirmJoin(confirmJoinDiv)
          this.displaySharingInfo(new Room(this.loadingParams.roomID, ''))
        } else {
          // Join screen: camera preview, name and devices first.
          this.preJoin.start()
        }
      }
    } else {
      Log.warn('Missing RoomID.')
    }

    window.addEventListener('online', (event: Event): void => {
      this.updateOnlineStatus(event)
    })
    window.addEventListener('offline', (event: Event): void => {
      this.updateOnlineStatus(event)
    })

    if (
      StringUtils.isNotEmpty(this.loadingParams.additionalParam) &&
      StringUtils.equals(this.loadingParams.additionalParam, 'invite')
    ) {
      this.openSendInvitationOverlay()
    }

    this.dispatchEvent(AppControllerEvent.INITIALIZED)
  }

  /**
   * Creates media communication instance.
   *
   * @private
   * @memberof AppController
   */
  private createCommunication(): void {
    this.mediaCommunication = new MediaCommunication(this.loadingParams)
  }

  /**
   * Opens "Send Invitation" overlay.
   *
   * @private
   * @memberof AppController
   */
  private openSendInvitationOverlay(): void {
    const overlayButtonsList: HTMLElement[] =
      HTMLUtils.array('.button--overlay')
    overlayButtonsList.forEach((): void => {
      const screen: string = 'send-invitation'
      const overlaySelector: string = `.${screen}`
      const selectedOverlayButtonsList: HTMLElement[] = HTMLUtils.array(
        `.button--overlay[data-screen='${screen}']`
      )
      this.closeAllOverlays()
      const sendInvitationOverlay: HTMLElement = HTMLUtils.get(overlaySelector)
      sendInvitationOverlay.classList.remove('hidden')

      const sendInvitationResult: HTMLElement = HTMLUtils.get(
        `.overlay--${screen}__result`
      )
      sendInvitationResult.classList.add('hidden')
      const sendInvitationResultMessage: HTMLElement = HTMLUtils.get(
        `.overlay--${screen}__result-message`
      )
      sendInvitationResultMessage.innerHTML = ''
      const sendInvitationBody: HTMLElement = HTMLUtils.get(
        `.overlay--${screen}__body`
      )
      sendInvitationBody.classList.remove('hidden')
      selectedOverlayButtonsList.forEach((inviteButton: HTMLElement): void => {
        inviteButton.classList.add('js-active')
      })
    })
  }

  /**
   * Closes all overlays.
   *
   * @private
   * @memberof AppController
   */
  private closeAllOverlays(): void {
    this.closeOverlay(
      HTMLUtils.get(`.send-invitation`),
      HTMLUtils.array(`.button--overlay[data-screen='send-invitation']`)
    )
  }

  /**
   * Closes an overlay.
   *
   * @private
   * @param {HTMLElement} overlay
   * @param {HTMLElement[]} buttons
   * @memberof AppController
   */
  private closeOverlay(overlay: HTMLElement, buttons: HTMLElement[]): void {
    overlay.classList.add('hidden')
    buttons.forEach((inviteButton: HTMLElement): void => {
      inviteButton.classList.remove('js-active')
    })
  }

  /**
   * The device lost (or got back) its network during a call. A short outage
   * often doesn't break the call's connection (LiveKit sends no Reconnecting
   * then), so being back online is confirmed here; while LiveKit is still
   * reconnecting, its own Reconnected says so later.
   */
  private updateOnlineStatus(event: Event): void {
    if (navigator.onLine || this.isHungUp || this.isDestroyed || !this.callNotice) {
      if (this.callNotice) {
        const wasOffline: boolean = this.callNotice.isShown('offline')
        this.callNotice.hide('offline')
        if (wasOffline && navigator.onLine && !this.isHungUp && !this.isDestroyed
            && !this.callNotice.isShown('reconnect')) {
          this.callNotice.show('reconnected', t('Reconnected'), 2500)
        }
      }
      return
    }
    this.callNotice.show('offline', t('You are offline. The call continues when your connection is back.'))
  }

  /** LiveKit lost the connection and reconnects (SFU calls). */
  private onConnectionState(state: string): void {
    if (state === 'reconnecting') {
      this.callNotice.show('reconnect', t('Connection lost. Reconnecting\u2026'))
      return
    }
    this.callNotice.hide('reconnect')
    this.callNotice.hide('offline')
    this.callNotice.show('reconnected', t('Reconnected'), 2500)
  }

  /**
   * Handles room selection.
   *
   * @private
   * @param {string} roomId
   * @memberof AppController
   */
  private roomSelectedHander(roomId: string): void {
    const roomSelectionDiv: HTMLElement = HTMLUtils.get(
      UIConstants.roomSelection.div
    )

    // patch to set room url before local stream initialization
    const roomLink: string = `${this.loadingParams.hostUrl}/r/${roomId}`
    this.mediaCommunication.setRoom(roomId, roomLink)
    this.pushCallNavigation(new Room(roomId, roomLink))

    if (this.localStream) {
      this.attachLocalStream()
    }

    this.hide(roomSelectionDiv)
    this.createCall()
    this.setupCall()

    const schedulerLinkElement: HTMLLinkElement = HTMLUtils.get(
      'footer .button--setup-future-talk'
    ) as HTMLLinkElement
    schedulerLinkElement.href = `/scheduler/${roomId}`
  }

  /**
   * Loads URL parameters into LoadingParams object.
   *
   * @private
   * @memberof AppController
   */
  private loadUrlParams(): void {
    const DEFAULT_VIDEO_CODEC: string = 'VP9'
    const urlParams: any = Util.queryStringToDictionary(window.location.search)
    this.loadingParams.audioSendBitrate = urlParams.asbr
    this.loadingParams.audioSendCodec = urlParams.asc
    this.loadingParams.audioRecvBitrate = urlParams.arbr
    this.loadingParams.audioRecvCodec = urlParams.arc
    this.loadingParams.opusMaxPbr = urlParams.opusmaxpbr
    this.loadingParams.opusFec = urlParams.opusfec
    this.loadingParams.opusDtx = urlParams.opusdtx
    this.loadingParams.opusStereo = urlParams.stereo
    this.loadingParams.videoSendBitrate = urlParams.vsbr
    this.loadingParams.videoSendInitialBitrate = urlParams.vsibr
    this.loadingParams.videoSendCodec = urlParams.vsc
    this.loadingParams.videoRecvBitrate = urlParams.vrbr
    this.loadingParams.videoRecvCodec = urlParams.vrc || DEFAULT_VIDEO_CODEC
    this.loadingParams.videoFec = urlParams.videofec
  }

  /**
   * Creates a call.
   *
   * @private
   * @returns {void}
   * @memberof AppController
   */
  private createCall(): void {
    this.mediaCommunication.addEventListener(
      CallEvent.WEBSOCKET_CLOSED,
      (reason?: any): void => {
        if (reason === 'knock') {
          this.hangup(true) // not let in, or gave up knocking
          return
        }
        this.hangup(false)
        if (reason === CallEvent.REMOVED_BY_HOST) {
          this.participantNotifier.youWereRemoved()
        }
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.KNOCKING,
      (cancel: () => void): void => this.knockScreen.show(cancel),
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.KNOCK_ENDED,
      (state: string): void => {
        if (state === 'denied') {
          this.knockScreen.showDenied(t('The host did not let you in. You can try again later.'))
        } else {
          this.knockScreen.hide()
        }
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.JOINED_ROOM,
      (participantCount: number): void => {
        if (!this.isHungUp) {
          // Switching the language reloads the page: ask first during a call.
          LanguageSwitcher.setGuard((): boolean =>
            window.confirm(t('Changing the language reloads the page, and you leave the call. Continue?'))
          )
          this.startHostControls()
          this.participantNotifier.youJoined(participantCount)
          // Raised hands and reactions go through the SFU.
          this.callControls.setReactionsEnabled(this.mediaCommunication.canReact())
        }
      },
      this
    )

    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_HANGUP,
      (sessionId: string) => {
        this.onRemoteHangup(sessionId)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_SDP_PROTOCOL_RECEIVED,
      (data: any): void => {
        this.onRemoteSdpProtocolReceived(
          data.sessionId,
          data.isRemoteVideoPlaybackAvailable,
          data.isRemoteDisplayMediaAvailable
        )
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_STREAM_ADDED,
      (data: any): void => {
        this.onRemoteStreamAdded(data.sessionId, data.stream)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.LOCAL_STREAM_ADDED,
      (stream: MediaStream): void => {
        this.onLocalStreamAdded(stream)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.SIGNALING_STATE_CHANGE,
      (): void => {
        // no code
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.ICE_CONNECTION_STATE_CHANGE,
      (): void => {
        // no code
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.NEW_ICE_CANDIDATE,
      (data: any): void => {
        // no code
      },
      this
    )
    this.mediaCommunication.addEventListener(
      MediaEvent.DISPLAY_MEDIA_DISPLAYED,
      () => {
        this.shareScreenButton.unlock()
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_TEXT_CHAT_MESSAGE,
      (message: any): void => {
        // Group calls say who wrote it; the collider (mesh) sends the text alone.
        if (typeof message === 'string') {
          this.textChat.receiveText(message, '')
        } else if (message) {
          this.textChat.receiveText(message.text, message.from)
        }
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_REACTION,
      (data: any): void => {
        this.reactions.show(data.emoji, displayName(data.from))
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_HAND,
      (data: any): void => {
        this.remoteVideos.setHandRaised(data.sessionId, data.raisedAt)
        if (data.raisedAt > 0 && !data.initial) {
          this.reactions.note('\u270B', t('{name} raised a hand', { name: displayName(data.from) }))
        }
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.CONNECTION_STATE,
      (state: string): void => this.onConnectionState(state),
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.CONNECTION_QUALITY,
      (data: any): void => {
        if (data.sessionId) {
          this.remoteVideos.setConnectionQuality(data.sessionId, data.quality)
        } else {
          this.onLocalConnectionQuality(data.quality)
        }
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.LOCAL_MEDIA_RESUMED,
      (): void => this.resumePausedVideos(),
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.LOCAL_CAMERA_LOST,
      (): void => {
        // Show it as off (and mute it for the others): the track has ended.
        if (!this.muteVideoIconSet.iconElement.classList.contains('on')) {
          this.toggleVideoMute()
        }
        this.callNotice.show('camera', t('Your camera stopped. Pick a camera in Settings.'), 6000)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.LOCAL_TRACK_REPLACED,
      (data: any): void => {
        this.onLocalTrackReplaced(data.oldTrack, data.newTrack)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.LOCAL_SELF_VIEW,
      (data: { camera: MediaStreamTrack; shown: MediaStreamTrack }): void => {
        this.onLocalSelfView(data.camera, data.shown)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.BACKGROUND_BLUR_FAILED,
      (): void => {
        this.callNotice.show('blur', t('Background blur is not working on this device, so it is off.'), 6000)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_CHAT_FILE,
      (file: IncomingChatFile): void => {
        this.textChat.receiveFile(file)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.STATUS_MESSAGE,
      (message: string): void => {
        Log.log(message)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.ERROR,
      (message: string): void => {
        this.displayError(message)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.CALLER_STARTED,
      this.displaySharingInfo,
      this
    )

    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_CLIENT_REGISTERED,
      (registerOptions: RegisterOptions) => {
        this.onRemoteClientRegistered(registerOptions)
      },
      this
    )

    this.mediaCommunication.addEventListener(
      CallEvent.LOCAL_VIDEO_MEDIA_CHANGE,
      (options: VideoTrackEventOptions) => {
        this.toggleVideoTrack(options)
      },
      this
    )

    // SFU calls: highlight speakers and bring them onto the page; show a
    // screen share large (RemoteVideos / VideoGrid layout).
    this.mediaCommunication.addEventListener(
      CallEvent.ACTIVE_SPEAKERS_CHANGED,
      (identities: string[]) => {
        this.remoteVideos.setActiveSpeakers(identities)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_SCREEN_SHARE,
      (data: any) => {
        this.remoteVideos.setScreenSharing(data.sessionId, data.sharing)
      },
      this
    )
    this.mediaCommunication.addEventListener(
      CallEvent.REMOTE_PARTICIPANT_INFO,
      (info: ParticipantInfo) => {
        this.remoteVideos.setParticipantInfo(info)
      },
      this
    )

    this.mediaCommunication.addEventListener(
      ColliderServiceEvent.DESTROY,
      () => {
        this.destroy()
      },
      this
    )

    this.mediaCommunication.addEventListener(
      ShareScreenEvent.NOT_ALLOWED,
      () => {
        this.shareScreenButton.enableSharingState()
      },
      this
    )

    this.mediaCommunication.createCall()

    this.show(this.hellouLogoFooterDiv)
    this.show(this.videosDiv)
    this.show(this.overlayDiv)
  }

  /**
   * Handles media track toggling.
   *
   * @private
   * @param {VideoTrackEventOptions} options
   * @memberof AppController
   */
  private toggleVideoTrack(options: VideoTrackEventOptions): void {
    const enabledTrack: MediaStreamTrack = options.track
    this.localStream.getTracks().forEach((track: MediaStreamTrack) => {
      track.enabled = track.id === enabledTrack.id
    })
    const isCaptureScreenTrack: boolean = StringUtils.equals(
      options.type,
      VideoTrackEventOptions.SCREEN_CAPTURE
    )
    this.shareScreenButton.toggleScreenSharingWithFlag(isCaptureScreenTrack)
    const tracks: MediaStreamTrack[] = [
      ...this.localStream.getAudioTracks(),
      enabledTrack,
    ]
    const stream: MediaStream = new MediaStream(tracks)
    try {
      this.miniVideo.srcObject = stream
      this.applySelfView()
    } catch (e) {
      Log.warn('Unable to attach stream to video element.')
    }

    this.toggleAudioUnMute()
  }

  /**
   * Initializes call setup.
   *
   * @private
   * @memberof AppController
   */
  private setupCall(): void {
    this.mediaCommunication.connect()

    this.setupUI()

    // Call hangup with async = false. Required to complete multiple
    // clean up steps before page is closed.
    window.onbeforeunload = (): void => {
      this.mediaCommunication.hangupCall(false)
    }

    window.onpopstate = (event: any): void => {
      if (!event.state) {
        Log.log('Reloading main page.')
        location.href = location.origin
      } else {
        // This could be a forward request to open a room again.
        if (event.state.roomLink) {
          location.href = event.state.roomLink
        }
      }
    }
  }

  /**
   * Attaches local stream.
   *
   * @private
   * @memberof AppController
   */
  private attachLocalStream(): void {
    try {
      this.localVideo.srcObject = this.localStream
      this.applySelfView()
      if (!Util.isMobile() && !Util.isEdgeHTML()) {
        this.shareScreenButton.enableSharingState()
      }
    } catch (e) {
      Log.log('Unable to attach stream to video element.')
    }

    this.activate(this.localVideo)
    this.show(this.icons)
    this.show(this.fullscreenIcon)

    if (this.localStream.getVideoTracks().length === 0) {
      const muteVideoSVGElement: HTMLElement = HTMLUtils.get(
        UIConstants.muteVideoSvg
      )
      this.hide(muteVideoSVGElement)
    }
    if (this.localStream.getAudioTracks().length === 0) {
      const muteAudioSVGElement: HTMLElement = HTMLUtils.get(
        UIConstants.muteAudioSvg
      )
      this.hide(muteAudioSVGElement)
    }
  }

  /**
   * Hangs up connection.
   *
   * @private
   * @memberof AppController
   */
  /** The room's host gets the lock in the menu, knocks and "Remove". */
  private startHostControls(): void {
    if (this.hostControls || !this.mediaCommunication.isHost()) {
      return
    }
    this.hostControls = new HostControls(
      this.mediaCommunication.getServer(),
      this.mediaCommunication.getRoomId(),
      {
        showLock: (locked: boolean, busy: boolean): void => this.callControls.showRoomLock({ locked, busy }),
        notice: (text: string): void => this.callNotice.show('host', text, 4000),
      }
    )
    this.hostControls.start()
    this.remoteVideos.setRemoveHandler((clientId: string, name: string): void => {
      if (this.hostControls) {
        this.hostControls.remove(clientId, name)
      }
    })
  }

  private stopHostControls(): void {
    LanguageSwitcher.setGuard(null)
    if (this.hostControls) {
      this.hostControls.stop()
      this.hostControls = null
    }
    this.remoteVideos.setRemoveHandler(null)
    if (this.callControls) {
      this.callControls.showRoomLock(null)
    }
  }

  private hangup(byUser: boolean = true): void {
    if (this.isDestroyed || this.isHungUp) {
      Log.log('AppController::hangup already hung up')
      return
    }
    this.isHungUp = true
    this.mediaCommunication.stopKnocking()
    this.stopHostControls()
    this.endCallExtras()
    if (byUser) {
      this.participantNotifier.youLeft()
    } else {
      this.participantNotifier.youWereDisconnected()
    }
    Log.log('AppController::hangup (true, from WS)')
    this.hide(this.icons)
    this.transitionToDone()

    // Call hangup with async = true.
    this.mediaCommunication.hangupCall(true)
    // Reset key and mouse event handlers.
    document.onkeypress = null
    window.onmousemove = null
  }


  /**
   * Handles new room request event.
   *
   * @private
   * @memberof AppController
   */
  private onNewRoomClick(): void {
    location.href = location.origin
  }

  /**
   * Handles rejoin event.
   *
   * @private
   * @memberof AppController
   */
  private onRejoinClick(): void {
    if (this.isDestroyed) {
      return // handler of a replaced controller
    }
    this.deactivate(this.rejoinDiv)
    this.hide(this.rejoinDiv)
    this.isHungUp = false
    this.mediaCommunication.restartCall()
  }

  /**
   * Setups UI.
   *
   * @memberof AppController
   */
  private setupUI(): void {
    this.iconEventSetup()
    window.addEventListener('mousemove', (): void => {
      this.showIcons()
    })
    this.overlayDiv.addEventListener('mousemove', (): void => {
      this.showIcons()
    })
    this.overlayDiv.addEventListener('click', (): void => {
      this.showIcons()
    })

    document.addEventListener('touchstart', (): void => {
      this.showIcons()
    })

    document.addEventListener('click', (): void => {
      this.showIcons()
    })

    const muteAudioSVGElement: HTMLElement = HTMLUtils.get(
      UIConstants.muteAudioSvg
    )
    muteAudioSVGElement.addEventListener('click', (): void => {
      this.toggleAudioMute()
    })

    const muteVideoSVGElement: HTMLElement = HTMLUtils.get(
      UIConstants.muteVideoSvg
    )
    muteVideoSVGElement.addEventListener('click', (): void => {
      this.toggleVideoMute()
    })

    /*
    const fullscreenSVGElement: HTMLElement = HTMLUtils.get(
      UIConstants.fullscreenSvg
    );
    fullscreenSVGElement.addEventListener("click", (): void => {
      this.toggleFullScreen();
    });
*/

    const hangupSVGElement: HTMLElement = HTMLUtils.get(UIConstants.hangupSvg)
    hangupSVGElement.addEventListener('click', (): void => {
      Log.log('hangup click')
      this.hangup()
      this.shareScreenButton.disableSharingState()
      this.closeFullScreen()
    })
    /*
    document.addEventListener(
      "fullscreenchange",
      (): void => {
        this.onFullScreenChange();
      },
      false
    );
    document.addEventListener(
      "webkitfullscreenchange",
      (): void => {
        this.onFullScreenChange();
      },
      false
    );
    document.addEventListener(
      "mozfullscreenchange",
      (event: MouseEvent): void => {
        this.onFullScreenChange();
      },
      false
    );
*/
    Util.setUpFullScreen()
  }

  /**
   * Joins the video call.
   *
   * @param confirmJoinDiv
   */
  private confirmJoin(confirmJoinDiv: HTMLElement): void {
    Log.log('confirmJoin')
    this.preJoin.finish()
    this.hide(confirmJoinDiv)
    this.setupCall()
  }

  /**
   * Toggles audio unmuting.
   *
   * @private
   * @memberof AppController
   */
  private toggleAudioUnMute(): void {
    this.mediaCommunication.toggleAudioUnMute()
    this.muteAudioIconSet.enable()
    this.preJoin.update()
  }

  /**
   * Toggles audio muting.
   *
   * @private
   * @memberof AppController
   */
  private toggleAudioMute(): void {
    if (!this.hasLocalTrack('audio')) {
      return // nothing to mute yet: the icon must not say otherwise
    }
    this.mediaCommunication.toggleAudioMute()
    this.muteAudioIconSet.toggle()
    this.preJoin.update()
  }

  /**
   * Toggles video muting.
   *
   * @private
   * @memberof AppController
   */
  private toggleVideoMute(): void {
    if (!this.hasLocalTrack('video')) {
      return
    }
    this.mediaCommunication.toggleVideoMute()
    this.muteVideoIconSet.toggle()
    this.preJoin.update()
  }

  /**
   * Handles full screen change event.
   *
   * @memberof AppController
   */
  private closeFullScreen(): void {
    const footer: HTMLElement = HTMLUtils.get('.footer')
    const videosWrapList: NodeListOf<HTMLElement> = HTMLUtils.list(
      '.video-columns-wrap, .videos-wrap, .remote-video-wrap'
    )
    footer.classList.remove('hidden')
    videosWrapList.forEach((elem: HTMLElement) => {
      elem.classList.remove('js-fullscreen')
    })
  }

  /**
   * Toggles full screen.
   *
   * @private
   * @memberof AppController
   */
  /*
  private toggleFullScreen(): void {
    const footer: HTMLElement = HTMLUtils.get(".footer");
    const videosWrapList: NodeListOf<HTMLElement> = HTMLUtils.list(
      ".video-columns-wrap, .videos-wrap"
    );
    if (Util.isFullScreen()) {
      Log.log("Exiting fullscreen.");
      footer.classList.remove("hidden");
      videosWrapList.item(0).classList.remove("js-fullscreen");
      videosWrapList.item(1).classList.remove("js-fullscreen");
      Util.cancelFullScreen();
    } else {
      Log.log("Entering fullscreen.");
      footer.classList.add("hidden");
      videosWrapList.item(0).classList.add("js-fullscreen");
      videosWrapList.item(1).classList.add("js-fullscreen");
      Util.requestFullscreen();
    }
    if (this.fullscreenIconSet) {
      this.fullscreenIconSet.toggle();
    }
  }
*/
  private iconEventSetup(): void {
    this.icons.addEventListener('onmouseenter', (): void => {
      window.clearTimeout(this.hideIconsAfterTimeout)
    })
    this.icons.addEventListener('mouseleave', (): void => {
      this.setIconTimeout()
    })
  }

  private setIconTimeout(): void {
    if (this.hideIconsAfterTimeout) {
      window.clearTimeout(this.hideIconsAfterTimeout)
    }
    this.hideIconsAfterTimeout = window.setTimeout((): void => {
      if (this.callControls.isMenuOpen()) {
        this.setIconTimeout() // keep the buttons while a menu is open
        return
      }
      this.hideIcons()
    }, 5000)
  }

  /**
   * Hides waiting overlay.
   *
   * @private
   * @memberof AppController
   */
  private onCloseOverlayClick(): void {
    this.hide(this.overlayWaitingDiv)
  }





  /**
   * Adds a remote video element.
   *
   * @private
   * @param {RegisterOptions} registerOptions
   * @memberof AppController
   */
  private onRemoteClientRegistered(registerOptions: RegisterOptions): void {
    const clientId: string = registerOptions.clientId
    // A client that already has a tile is only renegotiating; one that was in
    // the room before us did not "join" from our point of view.
    const isNewArrival: boolean =
      !this.remoteVideos.hasClient(clientId) &&
      !this.mediaCommunication.wasPresentAtJoin(clientId)
    this.remoteVideos.addRemoteVideo(registerOptions)
    if (isNewArrival && !this.isHungUp) {
      this.participantNotifier.participantJoined(this.getParticipantCount())
    }
  }

  /**
   * Counts everyone in the call, including this user.
   *
   * @private
   * @returns {number}
   * @memberof AppController
   */
  private getParticipantCount(): number {
    return this.remoteVideos.getClientCount() + 1
  }




  /**
   * Stops waiting for remote video.
   *
   * @private
   * @memberof AppController
   */
  private transitionToDone(): void {
    this.remoteVideos.removeCanPlayHandlers()
    this.deactivate(this.localVideo)
    this.remoteVideos.deactivateAll()
    // Remove the tiles of this call; a rejoin creates new ones. Leaving them
    // would show each remote user twice after rejoining.
    this.remoteVideos.removeAllRemoteVideo()
    this.deactivate(this.miniVideo)
    // Reset the "connected" layout so a rejoin starts like a first join.
    try {
      this.miniVideo.srcObject = null
    } catch (e) {
      Log.warn('Unable to detach mini video.', e)
    }
    this.deactivate(this.videosDiv)
    if (HTMLUtils.exists('.videos-wrap')) {
      HTMLUtils.get('.videos-wrap').classList.remove('active')
    }
    this.hide(this.hangupSvg)
    this.hide(this.textChatButton)
    this.textChat.close()
    this.activate(this.rejoinDiv)
    this.show(this.rejoinDiv)
  }

  private displayError(error: string): void {
    Log.warn(error)
  }

  /**
   * Enables sharing info overlay (the "Invite someone to join you!" one).
   *
   * @private
   * @param {*} data
   * @memberof AppController
   */
  private displaySharingInfo(room: Room): void {
    const roomId: string = room.id
    let roomLink: string = room.link

    this.roomLink =
      roomLink = `${window.location.protocol}//${window.location.host}/r/${roomId}`

    this.pushCallNavigation(new Room(roomId, roomLink))

    const isRoomAThirdPartyAccesedRoom = /[a-zA-Z0-9]+\-\d+/g.test(roomId)
    this.activate(this.sharingDiv)

    // Once per page: shown at the start, or when the call is up and nobody
    // else is in. Closed, it stays closed (the bar keeps "Send invitation").
    if (!isRoomAThirdPartyAccesedRoom && !this.invitationOffered) {
      this.invitationOffered = true
      this.activate(this.overlayWaitingDiv)
    }
  }

  /**
   * Pushes call view to navigation history.
   *
   * @protected
   * @param {string} roomID
   * @param {string} roomLink
   * @memberof AppController
   */
  private pushCallNavigation(room: Room): void {
    this.updateInvitationLinks(room.id)
    /*window.history.pushState(
      { roomId: room.id, roomLink: room.link },
      room.id,
      room.link
    )*/
  }

  private updateInvitationLinks(roomID: string): void {
    // This server's own address, so self-hosted installs share their own links.
    const tmpRoomLink: string = `${window.location.origin}/r/${roomID}`

    const invitationLink: HTMLLinkElement = HTMLUtils.get(
      `.overlay--send-invitation__message-editable a`
    ) as HTMLLinkElement

    this.roomLinkHref.href = invitationLink.href = tmpRoomLink
    this.roomLinkHref.textContent = invitationLink.innerHTML = tmpRoomLink
    this.roomLinkHrefWaiting.textContent = tmpRoomLink
    this.roomLinkHrefWaiting.href = tmpRoomLink
    // Scan to join from a phone.
    InviteQr.render(HTMLUtils.get('.invite-qr'), tmpRoomLink)

    const inviteBySMSButtonElement: HTMLElement = HTMLUtils.get(
      '.invite-waiting-button--sms'
    )
    if (Util.isMobile()) {
      inviteBySMSButtonElement.addEventListener('click', (): void => {
        window.open(
          'sms://?body=' + encodeURIComponent(t('Please join talk with me:')) + tmpRoomLink,
          '_self'
        )
      })
    } else {
      inviteBySMSButtonElement.style.display = 'none'
    }
  }

  /**
   * Hadles remote stream addition.
   *
   * @param {MediaStream} stream
   * @memberof AppController
   */
  private onRemoteStreamAdded(sessionId: string, stream: MediaStream): void {
    this.deactivate(this.sharingDiv)
    this.deactivate(this.overlayWaitingDiv)
    if (!Util.isMobile() && !Util.isEdgeHTML()) {
      // if(!this.shareScreenButton.getIsEnabled) this.shareScreenButton.enableSharingState();
    }
    this.remoteVideos.addStream(sessionId, stream)
  }

  /**
   * Handles local stream addition complete.
   *
   * @private
   * @param {MediaStream} stream
   * @memberof AppController
   */
  private onLocalStreamAdded(stream: MediaStream): void {
    Log.log('User has granted access to local media.')
    this.localStream = stream
    this.attachLocalStream()
    this.preJoin.showStream()
  }

  /**
   * Handles remote SDP protocol arrival.
   *
   * @private
   * @param {string} remoteStreamId
   * @param {boolean} isRemoteVideoPlaybackAvailable
   * @memberof AppController
   */
  private onRemoteSdpProtocolReceived(
    remoteStreamId: string,
    isRemoteVideoPlaybackAvailable: boolean,
    isRemoteDisplayMediaAvailable: boolean
  ): void {
    if (!isRemoteVideoPlaybackAvailable) {
      this.transitionToActive(remoteStreamId)
    }
    if (isRemoteDisplayMediaAvailable) {
      Log.log('run display media')
    }
  }

  /**
   * Handles transition to active state action.
   *
   * @private
   * @param {HTMLVideoElement} remoteVideoElement
   * @returns {void}
   * @memberof AppController
   */
  private onTransitionToActive(remoteVideoElement: HTMLVideoElement): void {
    remoteVideoElement.oncanplay = undefined
    const connectTime = window.performance.now()

    this.activate(remoteVideoElement)
    this.remoteVideos.updateVideoElementsLayout()

    // Prepare the remote video and PIP elements.
    if (!BaseUtils.isObjectDefined(this.localVideo.srcObject)) {
      Log.log(
        'AppController::onTransitionToActive: No local video source. Not swapping.'
      )
      return
    }
    try {
      this.miniVideo.srcObject = this.localVideo.srcObject
    } catch (e) {
      Log.warn('Unable to attach stream to video element.', e)
    }
    // Transition opacity from 0 to 1 for the remote and mini videos.
    this.activate(this.miniVideo)
    // Transition opacity from 1 to 0 for the local video.
    this.deactivate(this.localVideo)
    try {
      this.localVideo.srcObject = null
    } catch (e) {
      Log.warn('Unable to attach stream to video element.', e)
    }
    // Rotate the div containing the videos 180 deg with a CSS transform.
    this.activate(this.videosDiv)

    const videosWrapElement: HTMLElement = HTMLUtils.get('.videos-wrap')
    videosWrapElement.classList.add('active')

    this.showActiveConnectionControls()
    Log.success('Connection established.')
  }

  /**
   * Shows controls associated with active connection.
   *
   * @private
   * @memberof AppController
   */
  private showActiveConnectionControls() {
    this.show(this.hangupSvg)
    this.show(this.textChatButton)
  }

  /**
   * Enable active connection state.
   *
   * @private
   * @param {string} videoId
   * @memberof AppController
   */
  private transitionToActive(videoId: string): void {
    const remoteVideoElement: HTMLVideoElement =
      this.remoteVideos.getElement(videoId)

    // Stop waiting for remote video.
    remoteVideoElement.oncanplay = undefined
    const connectTime = window.performance.now()

    // Prepare the remote video and PIP elements. Only once: for the next
    // participants the camera is already in the mini video, and copying the
    // (now empty) big one over it blanked the self view.
    if (BaseUtils.isObjectDefined(this.localVideo.srcObject)) {
      try {
        this.miniVideo.srcObject = this.localVideo.srcObject
      } catch (e) {
        Log.warn('Unable to attach stream to video element.', e)
      }
    }

    // Transition opacity from 0 to 1 for the remote and mini videos.
    this.activate(remoteVideoElement)
    this.activate(this.miniVideo)
    // Transition opacity from 1 to 0 for the local video.
    this.deactivate(this.localVideo)

    try {
      this.localVideo.srcObject = null
    } catch (e) {
      Log.warn('Unable to attach stream to video element.', e)
    }
    // Rotate the div containing the videos 180 deg with a CSS transform.
    this.activate(this.videosDiv)

    const videosWrapElement: HTMLElement = HTMLUtils.get('.videos-wrap')
    videosWrapElement.classList.add('active')

    this.showActiveConnectionControls()
  }

  /**
   * Switches to waiting for connection state.
   * Called after all remote connections hang up.
   *
   * @private
   * @memberof AppController
   */
  private transitionToWaiting(): void {
    this.hide(this.hangupSvg)
    this.hide(this.textChatButton)
    this.textChat.close()

    this.deactivate(this.videosDiv)

    // Set localVideo.srcObject now so that the local stream won't be lost if the
    // call is restarted before the timeout.
    try {
      this.localVideo.srcObject = this.miniVideo.srcObject
    } catch (e) {
      Log.log('Unable to attach stream to video element.', e)
    }
    // Transition opacity from 0 to 1 for the local video.
    this.activate(this.localVideo)
    this.remoteVideos.deactivateAll()
    this.deactivate(this.miniVideo)
  }

  /**
   * Handles remote hangup event.
   *
   * @private
   * @param {string} sessionId
   * @memberof AppController
   */
  private onRemoteHangup(sessionId: string): void {
    Log.log('The remote side hung up. ', sessionId)
    const remoteVideo = this.remoteVideos.get(sessionId)
    const clientId: string = remoteVideo ? remoteVideo.clientId : null
    this.remoteVideos.removeRemoteVideo(sessionId)
    // BYE and unreachable_client can both arrive for the same user; only the
    // removal of their last tile counts as leaving.
    if (
      clientId &&
      !this.isHungUp &&
      !this.remoteVideos.hasClient(clientId)
    ) {
      this.participantNotifier.participantLeft(this.getParticipantCount())
    }
    if (this.remoteVideos.isEmpty()) {
      this.mediaCommunication.stopSendingDisplayMedia()
      // this.shareScreenButton.disableSharingState();
      this.transitionToWaiting()
      this.closeFullScreen()
    }
  }

  /**
   * Shows icons.
   *
   * @private
   * @memberof AppController
   */
  private showIcons(): void {
    if (!this.icons.classList.contains('active')) {
      this.activate(this.fullscreenIcon)
      this.activate(this.icons)
      this.setIconTimeout()
    }
  }

  /**
   * Hides icons.
   *
   * @private
   * @memberof AppController
   */
  private hideIcons(): void {
    if (this.icons.classList.contains('active')) {
      this.deactivate(this.icons)
      this.deactivate(this.fullscreenIcon)
      this.callControls.closePopups()
    }
  }

  private hide = (element: HTMLElement): void => {
    element.classList.add('hidden')
  }

  private show = (element: HTMLElement): void => {
    element.classList.remove('hidden')
  }

  /**
   * Activates HTML element by adding "active" class.
   *
   * @private
   * @param {HTMLElement} element
   * @memberof AppController
   */
  private activate(element: HTMLElement): void {
    element.classList.add('active')
  }

  private deactivate = (element: HTMLElement): void => {
    element.classList.remove('active')
  }

  /**
   * Join screen, extra call buttons (hand, reactions, more), settings,
   * picture-in-picture and keyboard shortcuts.
   *
   * @private
   * @memberof AppController
   */
  private setupCallExtras(): void {
    const videoColumn: HTMLElement = HTMLUtils.get('.column--video')
    this.callNotice = new CallNotice(videoColumn)
    this.reactions = new Reactions(videoColumn)
    this.deviceSettings = new DeviceSettings({
      getStream: (): MediaStream => this.mediaCommunication.getLocalStream(),
      getCameraTrack: (): MediaStreamTrack => this.mediaCommunication.getCameraTrack(),
      switchDevice: (kind: MediaDeviceKind, choice: { deviceId: string }): Promise<void> =>
        this.mediaCommunication.switchDevice(kind, choice),
    })
    this.preJoin = new PreJoin(
      HTMLUtils.get(UIConstants.confirmJoinDiv),
      this.deviceSettings,
      {
        getStream: (): MediaStream => this.mediaCommunication.getLocalStream(),
        toggleMicrophone: (): void => this.toggleAudioMute(),
        getPreviewStream: (): MediaStream => {
          const stream: MediaStream = this.mediaCommunication.getLocalStream()
          return stream ? this.selfViewStream(stream) : null
        },
        toggleCamera: (): void => this.toggleVideoMute(),
        isMicrophoneOff: (): boolean => this.isMicrophoneOff(),
        isCameraOff: (): boolean => this.muteVideoIconSet.iconElement.classList.contains('on'),
        canBlurBackground: (): boolean => this.canBlurBackground(),
        getBackgroundBlur: (): { on: boolean; busy: boolean } => ({
          on: this.mediaCommunication.isBackgroundBlurred(),
          busy: this.blurBusy,
        }),
        toggleBackgroundBlur: (): void => this.toggleBackgroundBlur(),
      },
      !!this.loadingParams.sfu && !DisplayName.hasUrlName()
    )

    const pipSupported: boolean = PictureInPicture.isSupported()
    this.pictureInPicture = new PictureInPicture(
      (): HTMLVideoElement => this.remoteVideos.getFeaturedVideo(),
      (active: boolean): void => this.callControls.showPictureInPicture(active)
    )
    this.remoteVideos.onLayoutChange(this.onLayoutChanged)
    const finePointer: boolean =
      !!window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches

    this.callControls = new CallControls(
      this.icons,
      this.deviceSettings,
      {
        sendReaction: (emoji: string): void => {
          if (this.mediaCommunication.sendReaction(emoji)) {
            this.reactions.show(emoji, t('You'))
          }
        },
        setHandRaised: (raised: boolean): void => {
          this.mediaCommunication.setHandRaised(raised).catch((reason: any): void => {
            Log.warn('Raising the hand failed', reason)
            this.callControls.showHandRaised(!raised)
            this.callNotice.show('hand', t('Your hand could not be raised. Try again.'), 4000)
          })
        },
        togglePictureInPicture: (): void => this.togglePictureInPicture(),
        canSwitchCamera: async (): Promise<boolean> => {
          if (!Util.isMobile() || !this.mediaCommunication.getCameraTrack()) {
            return false
          }
          return (await DeviceChoice.list('videoinput')).length >= 2
        },
        switchCamera: (): void => this.switchCamera(),
        canBlurBackground: (): boolean => this.canBlurBackground(),
        toggleBackgroundBlur: (): void => this.toggleBackgroundBlur(),
        showShortcuts: (): void => this.shortcuts.toggleHelp(),
        toggleRoomLock: (): void => {
          if (this.hostControls) {
            this.hostControls.toggleLock()
          }
        },
      },
      { pictureInPicture: pipSupported, shortcuts: finePointer }
    )
    if (!finePointer) {
      // Touch screens: no keyboard, so no "(M)" key hints in the labels.
      HTMLUtils.array('.icons [aria-label]').forEach((button: HTMLElement) => {
        button.setAttribute('aria-label', button.getAttribute('aria-label').replace(/ \([A-Z]\)$/, ''))
      })
      this.callControls.hideKeyHints()
    }

    this.shortcuts = new CallShortcuts(
      {
        toggleMicrophone: (): void => this.toggleAudioMute(),
        toggleCamera: (): void => this.toggleVideoMute(),
        isMicrophoneOff: (): boolean => this.isMicrophoneOff(),
        holdToTalk: (talking: boolean): void => {
          if (talking) {
            if (this.isMicrophoneOff()) {
              this.toggleAudioMute()
              this.talkingWithSpace = true
              this.callNotice.show('talk', t('Microphone on while you hold Space'))
            }
            return
          }
          this.callNotice.hide('talk')
          // Off again only if Space turned it on and it is still on: muted
          // meanwhile (M, the button) stays muted, and an ended call is left alone.
          if (this.talkingWithSpace && !this.isMicrophoneOff() && !this.isHungUp && !this.isDestroyed) {
            this.toggleAudioMute()
          }
          this.talkingWithSpace = false
        },
        toggleChat: (): void => {
          if (!this.textChatButton.classList.contains('hidden')) {
            this.textChatButton.click()
          }
        },
        toggleHand: (): void => this.callControls.toggleHand(),
        openReactions: (): void => {
          this.showIcons()
          this.callControls.openReactions()
        },
        togglePictureInPicture: pipSupported
          ? (): void => this.togglePictureInPicture()
          : undefined,
        toggleBackgroundBlur: this.blurOffered()
          ? (): void => this.toggleBackgroundBlur()
          : undefined,
        closeMenus: (): boolean => this.callControls.closeMenus(),
      },
      // Keys act once there is a camera / microphone and until hanging up.
      (): boolean => !this.isHungUp && !this.isDestroyed && !!this.localStream
    )
  }

  /** A new controller takes over the page: stop meters, keys and listeners. */
  private destroyCallExtras(): void {
    if (!this.callControls) {
      return // destroyed before the settings arrived
    }
    window.clearTimeout(this.weakConnectionTimer)
    this.preJoin.finish()
    this.deviceSettings.stop()
    this.remoteVideos.offLayoutChange(this.onLayoutChanged)
    this.pictureInPicture.destroy()
    this.shortcuts.destroy()
    this.stopHostControls()
    this.knockScreen.hide()
    this.callControls.destroy()
  }

  /** Leaving the call: hand down, menus and picture-in-picture closed. */
  private endCallExtras(): void {
    this.callControls.showHandRaised(false)
    this.callControls.setReactionsEnabled(false)
    this.callControls.closeMenus()
    this.pictureInPicture.close()
    this.onLocalConnectionQuality('unknown')
    this.callNotice.hide('talk')
    ;['reconnect', 'reconnected', 'offline', 'connection'].forEach((key: string): void => this.callNotice.hide(key))
  }

  /** Background blur is offered at all: group calls in browsers that can run it. */
  private blurOffered(): boolean {
    return !!this.loadingParams.sfu && BackgroundBlur.isSupported()
  }

  /** ... and there is a camera to blur. */
  private canBlurBackground(): boolean {
    return this.blurOffered() && this.hasLocalTrack('video')
  }

  /** Turns background blur on or off (button, menu, B key). */
  private toggleBackgroundBlur(): void {
    if (this.blurBusy || !this.canBlurBackground()) {
      return
    }
    const on: boolean = !this.mediaCommunication.isBackgroundBlurred()
    this.blurBusy = true
    if (on) {
      // The first time it downloads the blur engine (about 10 MB, then cached).
      this.callNotice.show('blur', t('Blurring your background\u2026'))
    }
    const change: Promise<void> = this.mediaCommunication.setBackgroundBlur(on)
    this.showBackgroundBlur()
    const done = (): void => {
      this.blurBusy = false
      if (this.mediaCommunication.isBackgroundBlurred() === on) {
        this.callNotice.hide('blur') // else the failure notice stays
      }
      this.showBackgroundBlur()
    }
    change.then(done, done)
  }

  /** Shows background blur's state on the join screen and in the menu. */
  private showBackgroundBlur(): void {
    this.callControls.showBackgroundBlur(this.mediaCommunication.isBackgroundBlurred(), this.blurBusy)
    this.preJoin.update()
  }

  /** SFU calls: the self view shows the camera blurred (shown) or not. */
  private onLocalSelfView(camera: MediaStreamTrack, shown: MediaStreamTrack): void {
    if (shown && shown !== camera) {
      this.selfView = { camera, shown }
      if (this.blurredCopies.indexOf(shown) < 0) {
        this.blurredCopies.push(shown)
        this.blurredCopies = this.blurredCopies.slice(-4)
      }
    } else {
      this.selfView = null
    }
    this.applySelfView()
    this.preJoin.showStream()
    this.showBackgroundBlur()
  }

  /**
   * Phones pause videos while the page is in the background (or the camera
   * is interrupted) and do not always start them again: the picture stays
   * frozen. Plays the autoplay ones that hold a stream (self views, join
   * preview, tiles) again.
   */
  private resumePausedVideos(): void {
    document.querySelectorAll('video[autoplay]').forEach((element: Element): void => {
      const video: HTMLVideoElement = element as HTMLVideoElement
      if (video.paused && video.srcObject) {
        video.play().catch((): void => undefined)
      }
    })
  }

  /** Puts the blurred camera, or the camera again, into the self views. */
  private applySelfView(): void {
    ;[this.localVideo, this.miniVideo].forEach((element: HTMLVideoElement) => {
      const stream: any = element && element.srcObject
      if (!(stream instanceof MediaStream)) {
        return
      }
      const next: MediaStream = this.selfViewStream(stream)
      if (next !== stream) {
        element.srcObject = next
      }
    })
  }

  /**
   * The stream with its camera (or an earlier blurred copy) replaced by what
   * the self view should show; the same stream when nothing changes (e.g.
   * the screen while sharing).
   */
  private selfViewStream(stream: MediaStream): MediaStream {
    const camera: MediaStreamTrack = this.mediaCommunication.getCameraTrack()
    const view = this.selfView
    const want: MediaStreamTrack = view && view.camera === camera ? view.shown : camera
    const videos: MediaStreamTrack[] = stream.getVideoTracks()
    let found: boolean = false
    let changed: boolean = false
    const next: MediaStreamTrack[] = videos.map((track: MediaStreamTrack) => {
      const isCamera: boolean = track === camera || this.blurredCopies.indexOf(track) >= 0
      if (!isCamera || !want) {
        return track
      }
      found = true
      changed = changed || track !== want
      return want
    })
    if (!found || !changed) {
      return stream
    }
    return new MediaStream(stream.getAudioTracks().concat(next))
  }

  /** The camera / microphone stream has a track of this kind. */
  private hasLocalTrack(kind: string): boolean {
    const stream: MediaStream = this.mediaCommunication.getLocalStream()
    if (!stream) {
      return false
    }
    return kind === 'video'
      ? !!this.mediaCommunication.getCameraTrack()
      : stream.getAudioTracks().length > 0
  }

  private isMicrophoneOff(): boolean {
    return this.muteAudioIconSet.iconElement.classList.contains('on')
  }

  private togglePictureInPicture(): void {
    this.pictureInPicture
      .toggle()
      .then((shown: boolean): void => {
        if (!shown) {
          this.callNotice.show('pip', t('Picture-in-picture starts once someone else is in the call.'), 4000)
        }
      })
      .catch((reason: any): void => {
        Log.warn('Picture-in-picture failed', reason)
        this.callNotice.show('pip', t('Picture-in-picture is not available right now.'), 4000)
      })
  }

  /** Phones: front camera to back camera and back. */
  private switchCamera(): void {
    const camera: MediaStreamTrack = this.mediaCommunication.getCameraTrack()
    const facing: string = camera ? camera.getSettings().facingMode : ''
    const next: string = facing === 'environment' ? 'user' : 'environment'
    this.mediaCommunication.switchDevice('videoinput', { facingMode: next }).catch((reason: any): void => {
      Log.warn('Switching the camera failed', reason)
      this.callNotice.show('camera', t('The other camera could not be started.'), 4000)
    })
  }

  /** "Your connection is weak" when it stays poor for a few seconds. */
  private onLocalConnectionQuality(quality: string): void {
    const weak: boolean = quality === 'poor' || quality === 'lost'
    window.clearTimeout(this.weakConnectionTimer)
    this.weakConnectionTimer = 0
    if (!weak) {
      this.callNotice.hide('connection')
      return
    }
    this.weakConnectionTimer = window.setTimeout((): void => {
      this.callNotice.show(
        'connection',
        quality === 'lost'
          ? t('Your connection was lost. Reconnecting\u2026')
          : t('Your connection is weak: others may see and hear you with delays. Turning your camera off helps.')
      )
    }, 3000)
  }

  /**
   * Shows the new camera or microphone in the previews (the stream they
   * play changed under them).
   */
  private onLocalTrackReplaced(oldTrack: MediaStreamTrack, newTrack: MediaStreamTrack): void {
    ;[this.localVideo, this.miniVideo].forEach((element: HTMLVideoElement) => {
      const stream: any = element.srcObject
      if (!(stream instanceof MediaStream)) {
        return
      }
      if (stream !== this.localStream) {
        // e.g. the screen and the microphone while sharing
        if (!oldTrack || !stream.getTrackById(oldTrack.id)) {
          return
        }
        stream.removeTrack(oldTrack)
        stream.addTrack(newTrack)
      }
      element.srcObject = null
      element.srcObject = stream
    })
    this.applySelfView()
    this.preJoin.showStream()
    this.deviceSettings.refresh()
  }

  /**
   * Initialize remote videos.
   *
   * @private
   * @memberof AppController
   */
  private initRemoteVideos(): void {
    this.remoteVideos = RemoteVideos.getInstance()

    this.remoteVideos.addEventListener(
      RemoteVideosEvent.ADD_STREAM_SUCCESS,
      this.onTransitionToActive,
      this
    )
  }
}
