import { HTMLUtils } from '../../genb/base/utils/HTMLUtils'
import { RemoteVideo } from './RemoteVideo'
import { EventDispatcherService } from '../../genb/base/services/EventDispatcherService'
import { BaseUtils } from '../../genb/base/utils/BaseUtils'
import { RemoteVideosEvent } from './model/RemoteVideosEvent'
import { Log } from '../../genb/base/utils/Log'
import { RegisterOptions } from './model/RegisterOptions'
import { LayoutMode, LayoutPlan, VideoGrid } from './VideoGrid'
import { ParticipantInfo } from './model/ParticipantInfo'
import { DisplayName } from './DisplayName'
import { DeviceChoice } from './DeviceChoice'
import { t, displayName } from '../i18n/I18n'

/**
 * Remote videos controller
 *
 * @export
 * @class RemoteVideos
 * @extends {EventDispatcherService}
 */
export class RemoteVideos extends EventDispatcherService {
  /**
   * Gets static instance.
   *
   * @static
   * @returns
   * @memberof RemoteVideos
   */
  public static getInstance() {
    if (!RemoteVideos.instance) {
      RemoteVideos.instance = new RemoteVideos()
    }
    return RemoteVideos.instance
  }

  private static instance: RemoteVideos
  private isFullScreen: boolean = false
  private videos: Map<string, RemoteVideo>
  /** Newest remote stream per session; older streams' retries are dropped. */
  private latestStreams: Map<string, MediaStream> = new Map<string, MediaStream>()
  private static MAX_ADD_STREAM_ATTEMPTS: number = 30
  private static ADD_STREAM_RETRY_MS: number = 2000

  // --- Layout (VideoGrid) ---------------------------------------------------
  /** Tile ids in display order: arrival order, recent speakers moved up. */
  private order: string[] = []
  /** Mode chosen with the layout button. */
  private userMode: LayoutMode = 'grid'
  private page: number = 0
  /** Tile clicked to be shown large. */
  private pinnedId: string = null
  /**
   * Tiles of everyone sharing a screen (SFU calls), oldest first. The newest
   * share is on stage; when it ends, the one before it comes back.
   */
  private screenSharers: string[] = []
  /** Screen share the user switched away from with the layout button. */
  private screenDismissedId: string = null
  /** Current speaker shown large in spotlight mode. */
  private speakerStageId: string = null
  private speaking: string[] = []
  private lastSpoke: Map<string, number> = new Map<string, number>()
  private layoutBar: HTMLElement
  private layoutFrame: number = 0

  // --- Names and muted state (SFU calls) ------------------------------------
  private infos: Map<string, ParticipantInfo> = new Map<string, ParticipantInfo>()
  /** This user's name; the name button is shown while renameHandler is set. */
  private localName: string = ''
  /** "Guest 2": shown on the name button until the user sets a name. */
  private guestName: string = ''
  /** The host removes people: set while this browser is the host. */
  private removeHandler: (clientId: string, name: string) => void = null
  private renameHandler: (name: string) => void = null
  /** When each raised hand went up (SFU calls); first raised, first in line. */
  private hands: Map<string, number> = new Map<string, number>()
  /** Connection quality per tile (SFU calls). */
  private qualities: Map<string, string> = new Map<string, string>()
  /** Called after every layout change (picture-in-picture follows it). */
  private layoutListeners: Array<() => void> = []

  /**
   * Creates an instance of RemoteVideos.
   *
   * @memberof RemoteVideos
   */
  private constructor() {
    super()
    this.videos = new Map()

    document.addEventListener(
      'fullscreenchange',
      (): void => {
        this.onFullScreenChange()
      },
      false
    )
    document.addEventListener(
      'webkitfullscreenchange',
      (): void => {
        this.onFullScreenChange()
      },
      false
    )
    document.addEventListener(
      'mozfullscreenchange',
      (event: MouseEvent): void => {
        this.onFullScreenChange()
      },
      false
    )
    window.addEventListener('resize', (): void => {
      this.scheduleLayout()
    })
  }

  /**
   * Removes a remote video object.
   *
   * @public
   * @param {string} videoId
   * @memberof RemoteVideos
   */
  public remove(videoId: string) {
    this.videos.delete(videoId)
    this.infos.delete(videoId)
    this.order = this.order.filter((id: string) => id !== videoId)
    this.lastSpoke.delete(videoId)
    this.hands.delete(videoId)
    this.qualities.delete(videoId)
    if (this.pinnedId === videoId) {
      this.pinnedId = null
    }
    this.screenSharers = this.screenSharers.filter((id: string) => id !== videoId)
    if (this.speakerStageId === videoId) {
      this.speakerStageId = null
    }
  }

  /**
   * Marks who is speaking now (SFU calls): their tiles are highlighted, the
   * spotlight follows them, and a speaker on another page is brought onto
   * the current one in place of whoever spoke least recently.
   *
   * @param {string[]} ids tile ids of the remote speakers, loudest first
   * @memberof RemoteVideos
   */
  public setActiveSpeakers(ids: string[]): void {
    const now: number = Date.now()
    this.speaking = ids.filter((id: string) => this.videos.has(id))
    this.speaking.forEach((id: string) => this.lastSpoke.set(id, now))
    this.videos.forEach((video: RemoteVideo, id: string) => {
      const wrap: HTMLElement = video.element.parentElement
      if (wrap) {
        wrap.classList.toggle('is-speaking', this.speaking.indexOf(id) >= 0)
      }
    })
    // Keep the speaker on stage until they stop: no flicker between two.
    if (this.speaking.length > 0 && this.speaking.indexOf(this.speakerStageId) < 0) {
      this.speakerStageId = this.speaking[0]
    }
    this.speaking.forEach((id: string) => {
      const plan: LayoutPlan = this.planLayout()
      if (plan.visible.indexOf(id) < 0) {
        this.swapWithLeastRecentSpeaker(id, plan)
      }
    })
    this.updateVideoElementsLayout()
  }

  /**
   * Shows a screen share large while it lasts (SFU calls).
   *
   * @param {string} id tile id of the sharer
   * @param {boolean} sharing
   * @memberof RemoteVideos
   */
  public setScreenSharing(id: string, sharing: boolean): void {
    this.screenSharers = this.screenSharers.filter((other: string) => other !== id)
    if (sharing) {
      this.screenSharers.push(id)
    }
    this.updateVideoElementsLayout()
  }

  /** The share shown on stage: the newest one still running. */
  private get screenSharerId(): string {
    return this.screenSharers.length > 0
      ? this.screenSharers[this.screenSharers.length - 1]
      : null
  }

  /**
   * Shows a participant's name and muted microphone / camera on its tile.
   *
   * @param {ParticipantInfo} info
   * @memberof RemoteVideos
   */
  public setParticipantInfo(info: ParticipantInfo): void {
    this.infos.set(info.sessionId, info)
    this.applyParticipantInfo(info.sessionId)
  }

  /**
   * Shows this user's name in the layout bar, where clicking it changes it.
   *
   * @param {string} name current name ('' for none); null ends the call's
   *   name button
   * @param {function} [onRename] called with the new name the user typed;
   *   kept from an earlier call when left out
   * @memberof RemoteVideos
   */
  /** The label others see while this user has no name ("Guest 2"). */
  public setGuestName(name: string): void {
    this.guestName = name || ''
  }

  public setLocalName(name: string, onRename?: (name: string) => void): void {
    if (name === null) {
      this.localName = ''
      this.renameHandler = null
    } else {
      this.localName = name
      if (onRename) {
        this.renameHandler = onRename
      }
    }
    this.updateVideoElementsLayout()
  }

  /**
   * Shows a raised hand on a tile, numbered in the order hands went up, and
   * the count above the tiles.
   *
   * @param {string} id tile id
   * @param {number} raisedAt when it went up (ms since 1970), 0 when lowered
   * @memberof RemoteVideos
   */
  public setHandRaised(id: string, raisedAt: number): void {
    if (raisedAt > 0) {
      this.hands.set(id, raisedAt)
    } else {
      this.hands.delete(id)
    }
    this.applyHands()
    this.updateVideoElementsLayout()
  }

  /** Remote raised hands in the order they went up: tile ids. */
  public getRaisedHands(): string[] {
    const ids: string[] = []
    this.hands.forEach((at: number, id: string) => {
      if (this.videos.has(id)) {
        ids.push(id)
      }
    })
    return ids.sort((a: string, b: string) => this.hands.get(a) - this.hands.get(b))
  }

  /**
   * Shows the connection quality on a tile as bars.
   *
   * @param {string} id tile id
   * @param {string} quality 'excellent' | 'good' | 'poor' | 'lost' | 'unknown'
   * @memberof RemoteVideos
   */
  public setConnectionQuality(id: string, quality: string): void {
    this.qualities.set(id, quality)
    this.applyQuality(id)
  }

  /**
   * The video to float in picture-in-picture: the large tile (screen share,
   * pinned, speaker view), else the current or last speaker, else the first
   * tile on the page.
   *
   * @returns {HTMLVideoElement} null when nobody else is in the call
   * @memberof RemoteVideos
   */
  public getFeaturedVideo(): HTMLVideoElement {
    if (this.videos.size === 0) {
      return null
    }
    const plan: LayoutPlan = this.planLayout()
    let id: string = plan.stageId && this.videos.has(plan.stageId) ? plan.stageId : null
    if (!id && this.speakerStageId && this.videos.has(this.speakerStageId)) {
      id = this.speakerStageId
    }
    if (!id) {
      let latest: number = 0
      this.lastSpoke.forEach((at: number, other: string) => {
        if (at > latest && this.videos.has(other)) {
          latest = at
          id = other
        }
      })
    }
    if (!id) {
      id = plan.visible.length > 0 ? plan.visible[0] : this.order[0]
    }
    const video: RemoteVideo = this.videos.get(id)
    return video ? video.element : null
  }

  /** Runs `listener` after every layout change. */
  public onLayoutChange(listener: () => void): void {
    this.layoutListeners.push(listener)
  }

  public offLayoutChange(listener: () => void): void {
    this.layoutListeners = this.layoutListeners.filter((other: () => void) => other !== listener)
  }

  /**
   * Shows a tile large, or back in the grid when it already is.
   *
   * @param {string} id
   * @memberof RemoteVideos
   */
  public togglePin(id: string): void {
    this.pinnedId = this.pinnedId === id ? null : id
    this.updateVideoElementsLayout()
  }

  /**
   * Gets remote video.
   *
   * @param {string} videoId
   * @returns {RemoteVideo}
   * @memberof RemoteVideos
   */
  public get(videoId: string): RemoteVideo {
    const video = this.videos.get(videoId)
    return video
  }

  /**
   * Gets all remote videos.
   *
   * @returns {Map<string, RemoteVideo>}
   * @memberof RemoteVideos
   */
  public getAll(): Map<string, RemoteVideo> {
    return this.videos
  }

  /**
   * Checks if there are no remote videos.
   *
   * @returns {boolean}
   * @memberof RemoteVideos
   */
  public isEmpty(): boolean {
    return Array.from(this.videos).length === 0
  }

  /**
   * Checks if a remote client has at least one tile.
   *
   * @param {string} clientId
   * @returns {boolean}
   * @memberof RemoteVideos
   */
  public hasClient(clientId: string): boolean {
    return Array.from(this.videos.values()).some(
      (video: RemoteVideo) => video.clientId === clientId
    )
  }

  /**
   * Counts distinct remote clients that have a tile.
   *
   * @returns {number}
   * @memberof RemoteVideos
   */
  public getClientCount(): number {
    const clientIds: Set<string> = new Set<string>()
    this.videos.forEach((video: RemoteVideo) => clientIds.add(video.clientId))
    return clientIds.size
  }

  /**
   * Gets remote video video element.
   *
   * @param {string} videoId
   * @returns {HTMLVideoElement}
   * @memberof RemoteVideos
   */
  public getElement(videoId: string): HTMLVideoElement {
    const remoteVideo: RemoteVideo = this.videos.get(videoId)
    if (BaseUtils.isObjectDefined(remoteVideo)) {
      return remoteVideo.element
    } else {
      Log.warn('RemoteVideos::getElement No remote video by given video ID.')
    }

    return null
  }

  /**
   * Awaits remote stream arrival.
   *
   * @public
   * @param {string} streamId
   * @memberof RemoteVideos
   */
  public waitForRemoteVideo(streamId: string): void {
    // Wait for the actual video to start arriving before moving to the active
    // call state.

    const remoteVideo: RemoteVideo = this.videos.get(streamId)
    const remoteVideoElement: HTMLVideoElement = remoteVideo.element

    if (remoteVideoElement.readyState >= 2) {
      // i.e. can play
      Log.log(
        'Remote video started; currentTime: ' + remoteVideoElement.currentTime
      )
      this.dispatchEvent(
        RemoteVideosEvent.ADD_STREAM_SUCCESS,
        remoteVideo.element
      )
    } else {
      remoteVideoElement.oncanplay = (): void => {
        this.waitForRemoteVideo(streamId)
      }
    }
  }

  /**
   * Removes remote video "can play" handlers.
   *
   * @memberof RemoteVideos
   */
  public removeCanPlayHandlers() {
    this.videos.forEach((remoteVideo) => {
      remoteVideo.element.oncanplay = undefined
    })
  }

  /**
   * Deactivates all remote video windows.
   *
   * @public
   * @memberof RemoteVideos
   */
  public deactivateAll() {
    this.videos.forEach((remoteVideo) => {
      remoteVideo.element.classList.remove('active')
    })

    this.removeAllRemoteVideo()
  }

  /**
   * Creates remote video window with stream attached.
   *
   * @public
   * @param {MediaStream} stream
   * @memberof RemoteVideos
   */
  public addRemoteVideo(registerOptions: RegisterOptions) {
    Log.log('RemoteVideos::addRemoteVideo', registerOptions.clientId, registerOptions.sessionId)
    // One tile per remote client: a tile left over from an older session of
    // the same client (renegotiation, missed BYE) would show the user twice.
    Array.from(this.videos.entries()).forEach((entry: [string, RemoteVideo]) => {
      const sessionId: string = entry[0]
      const video: RemoteVideo = entry[1]
      if (
        sessionId !== registerOptions.sessionId &&
        video.clientId === registerOptions.clientId
      ) {
        Log.log('RemoteVideos::addRemoteVideo replacing stale tile', sessionId)
        this.removeRemoteVideo(sessionId)
      }
    })
    this.add(registerOptions.clientId, registerOptions.sessionId)
    if (registerOptions.displayName && !this.infos.has(registerOptions.sessionId)) {
      this.setParticipantInfo({
        sessionId: registerOptions.sessionId,
        displayName: registerOptions.displayName,
        audioMuted: false,
        videoMuted: false,
      })
    }

    this.updateVideoElementsLayout()

    this.dispatchEvent(RemoteVideosEvent.REMOTE_VIDEO_ADDED)
  }

  /**
   * Adds stream to existing video element.
   *
   * @public
   * @param {MediaStream} stream
   * @memberof RemoteVideos
   */
  public addStream(
    sessionId: string,
    stream: MediaStream,
    attempt: number = 0
  ): void {
    // Only the newest stream of a session may be attached; retries of an older
    // (e.g. pre-rejoin) stream stop as soon as a newer one arrives.
    if (attempt === 0) {
      if (this.latestStreams.get(sessionId) === stream) {
        return // same stream (audio + video both fire ontrack); already handled
      }
      this.latestStreams.set(sessionId, stream)
    } else if (this.latestStreams.get(sessionId) !== stream) {
      return
    }
    if (attempt > RemoteVideos.MAX_ADD_STREAM_ATTEMPTS || stream.active === false) {
      Log.warn('RemoteVideos::addStream giving up', sessionId)
      return
    }

    const retry = (): void => {
      setTimeout(() => {
        this.addStream(sessionId, stream, attempt + 1)
      }, RemoteVideos.ADD_STREAM_RETRY_MS)
    }

    const remoteVideo: RemoteVideo = this.get(sessionId)
    if (!BaseUtils.isObjectDefined(remoteVideo)) {
      retry()
      return
    }

    const remoteVideoElement: HTMLVideoElement = remoteVideo.element

    if (!BaseUtils.isObjectDefined(remoteVideoElement)) {
      this.dispatchEvent(RemoteVideosEvent.ADD_STREAM_FAILURE)
      return
    }

    // Replace whatever is attached (a dead stream from a previous connection
    // of this session would otherwise block the new one forever).
    if (remoteVideoElement.srcObject !== stream) {
      remoteVideoElement.srcObject = stream
    }
    if (remoteVideoElement.readyState >= 2) {
      this.dispatchEvent(
        RemoteVideosEvent.ADD_STREAM_SUCCESS,
        remoteVideoElement
      )
      return
    }

    retry()
  }

  /**
   * Remove remote video.
   *
   * @param {string} videoId
   * @memberof RemoteVideos
   */
  public removeRemoteVideo(sessionId: string) {
    const remoteVideo: RemoteVideo = this.get(sessionId)
    if (BaseUtils.isObjectDefined(remoteVideo)) {
      remoteVideo.element.srcObject = null
      remoteVideo.element.oncanplay = undefined
      this.remove(sessionId)

      // document.querySelectorAll(this.getRemoteVideoClassName(sessionId)).forEach((e) => e.parentNode.removeChild(e));

      const wrapVideo: HTMLElement = remoteVideo.element.parentElement
      if (BaseUtils.isObjectDefined(wrapVideo)) {
        wrapVideo.remove()
      }
      this.dispatchEvent(RemoteVideosEvent.REMOTE_VIDEO_REMOVED)
    }
    this.updateVideoElementsLayout()
  }

  /**
   * Gets remote video class name.
   *
   * @param {string} sessionId
   * @returns {string}
   * @memberof RemoteVideos
   */
  public getRemoteVideoClassName(sessionId: string): string {
    // Session ids arrive from other peers via the signalling server and end
    // up in HTML and CSS selectors: keep only characters valid in both.
    const safeId: string = String(sessionId).replace(/[^A-Za-z0-9_-]/g, '')
    return `remote-video--${safeId}`
  }

  /**
   * Updates video windows layout.
   *
   * @public
   * @memberof RemoteVideos
   */
  public updateVideoElementsLayout(): void {
    const container: HTMLElement = this.getContainer()
    if (!container) {
      return
    }
    const plan: LayoutPlan = this.planLayout()
    this.page = plan.page

    container.classList.add('js-grid')
    container.classList.toggle('js-mode--spotlight', plan.mode === 'spotlight')
    container.style.gridTemplateColumns = `repeat(${plan.cols}, minmax(0, 1fr))`
    container.style.gridTemplateRows =
      plan.mode === 'spotlight'
        ? 'minmax(0, 4fr) minmax(0, 1fr)'
        : `repeat(${plan.rows}, minmax(0, 1fr))`

    this.videos.forEach((video: RemoteVideo, id: string) => {
      const wrap: HTMLElement = video.element.parentElement
      if (!wrap) {
        return
      }
      const index: number = plan.visible.indexOf(id)
      // display: none, so the SFU stops sending this video
      wrap.classList.toggle('is-offstage', index < 0)
      wrap.classList.toggle('is-stage', id === plan.stageId)
      wrap.classList.toggle('is-pinned', id === this.pinnedId)
      wrap.style.order = String(Math.max(index, 0))
      wrap.style.gridColumn = id === plan.stageId ? '1 / -1' : ''
    })
    this.updateLayoutBar(plan)
    this.layoutListeners.forEach((listener: () => void) => {
      listener()
    })
  }

  /**
   * Adds a remote video object.
   *
   * @param {string} remoteClientId
   * @param {string} sessionId
   * @returns {RemoteVideo}
   * @memberof RemoteVideos
   */
  private add(remoteClientId: string, sessionId: string): RemoteVideo {
    const videoElementClassName = this.getRemoteVideoClassName(sessionId)

    // Selector needs the leading dot (it is a class name). Without it the
    // check never matched and a second registration added a duplicate tile.
    const wrapSelector: string = `.${videoElementClassName}--wrap`
    if (this.videos.has(sessionId) || HTMLUtils.exists(wrapSelector)) {
      this.removeRemoteVideo(sessionId)
      // removeRemoteVideo only removes a tile it knows; drop orphans too.
      document.querySelectorAll(wrapSelector).forEach((e: Element) => e.remove())
    }

    if (!HTMLUtils.exists(wrapSelector)) {
      const videoElementHtml: string = `<div class="remote-video-wrap ${videoElementClassName}--wrap">
        <div class="remote-video-fullscreen ${videoElementClassName}--fullscreen">
        </div><div class="video-loader js-active">
        </div><video class="remote-video ${videoElementClassName}" autoplay playsinline></video>
        <div class="remote-video-avatar" aria-hidden="true"></div>
        <div class="remote-video-label">
          <span class="remote-video-label__hand" title="${t('Hand raised')}"></span>
          <span class="remote-video-label__mic" title="${t('Microphone off')}"></span>
          <span class="remote-video-label__name"></span>
          <span class="remote-video-label__quality" aria-hidden="true"><i></i><i></i><i></i></span>
        </div></div>`
      const videoElementContainerElement = HTMLUtils.get(
        '.videos-wrap'
      ) as HTMLElement

      videoElementContainerElement.insertAdjacentHTML(
        'afterbegin',
        videoElementHtml
      )

      const fullscreenButton: HTMLElement = HTMLUtils.get(
        `.${videoElementClassName}--fullscreen`
      )

      fullscreenButton.addEventListener(
        'click',
        (): void => {
          this.toggleFullScreen(`.${videoElementClassName}--wrap`)
        },
        false
      )
    }

    const videoElement: HTMLVideoElement = HTMLUtils.get(
      `.${videoElementClassName}`
    ) as HTMLVideoElement

    // Sound on the speaker chosen in the settings.
    DeviceChoice.applySpeaker(videoElement)

    const remoteVideo: RemoteVideo = new RemoteVideo(
      remoteClientId,
      videoElement
    )
    this.videos.set(sessionId, remoteVideo)
    this.order = this.order.filter((id: string) => id !== sessionId).concat(sessionId)

    const wrapElement: HTMLElement = videoElement.parentElement
    wrapElement.title = t('Click to show large')
    wrapElement.addEventListener('click', (event: MouseEvent): void => {
      const target: HTMLElement = event.target as HTMLElement
      if (target && target.closest && target.closest('.remote-video-fullscreen, .remote-video-remove')) {
        return
      }
      this.togglePin(sessionId)
    })

    const videoLoader: HTMLElement = HTMLUtils.get(
      `.${videoElementClassName}--wrap .video-loader`
    )

    videoElement.oncanplay = (): void => {
      videoLoader.classList.remove('js-active')
      videoElement.oncanplay = undefined
    }

    // A re-created tile (re-registration of the same session) gets the stream
    // that already arrived for it; ontrack does not fire a second time.
    const knownStream: MediaStream = this.latestStreams.get(sessionId)
    if (BaseUtils.isObjectDefined(knownStream) && knownStream.active !== false) {
      videoElement.srcObject = knownStream
    }

    this.applyParticipantInfo(sessionId)
    this.applyQuality(sessionId)
    this.applyHands()
    this.applyRemoveButton(sessionId)
    Log.info('RemoteVideos::add Remote video added ', sessionId)
    return remoteVideo
  }

  /**
   * The host's "Remove" button on every tile (null: none). The handler gets
   * the participant's client id (its LiveKit identity) and name.
   */
  public setRemoveHandler(handler: (clientId: string, name: string) => void): void {
    this.removeHandler = handler
    this.videos.forEach((_video: RemoteVideo, id: string): void => this.applyRemoveButton(id))
  }

  private applyRemoveButton(id: string): void {
    const video: RemoteVideo = this.videos.get(id)
    const wrap: HTMLElement = video ? video.element.parentElement : null
    if (!wrap) {
      return
    }
    let button: HTMLButtonElement = wrap.querySelector('.remote-video-remove')
    if (!this.removeHandler) {
      if (button) {
        button.remove()
      }
      return
    }
    if (!button) {
      button = document.createElement('button')
      button.type = 'button'
      button.className = 'remote-video-remove'
      button.textContent = t('Remove')
      button.addEventListener('click', (event: MouseEvent): void => {
        event.stopPropagation()
        const info: ParticipantInfo = this.infos.get(id)
        const name: string = displayName((info && DisplayName.clean(info.displayName)) || DisplayName.fallback(id))
        if (this.removeHandler) {
          this.removeHandler(video.clientId, name)
        }
      })
      wrap.appendChild(button)
    }
    button.setAttribute('aria-label', t('Remove {name} from the call', { name: wrap.querySelector('.remote-video-label__name').textContent || t('this person') }))
  }

  /** Name label, muted microphone icon and camera-off avatar of a tile. */
  private applyParticipantInfo(id: string): void {
    const video: RemoteVideo = this.videos.get(id)
    const info: ParticipantInfo = this.infos.get(id)
    const wrap: HTMLElement = video ? video.element.parentElement : null
    if (!wrap || !info) {
      return
    }
    const name: string = displayName(DisplayName.clean(info.displayName) || DisplayName.fallback(id))
    wrap.classList.add('has-info')
    wrap.classList.toggle('is-audio-muted', info.audioMuted)
    wrap.classList.toggle('is-video-muted', info.videoMuted)
    // textContent only: names come from other participants.
    const label: HTMLElement = wrap.querySelector('.remote-video-label__name')
    if (label) {
      label.textContent = name
    }
    const avatar: HTMLElement = wrap.querySelector('.remote-video-avatar')
    if (avatar) {
      avatar.textContent = RemoteVideos.initials(name)
    }
    wrap.title = t('{name}: click to show large', { name })
  }

  /** Hand marks with their place in line (1 = raised first). */
  private applyHands(): void {
    const line: string[] = this.getRaisedHands()
    this.videos.forEach((video: RemoteVideo, id: string) => {
      const wrap: HTMLElement = video.element.parentElement
      if (!wrap) {
        return
      }
      const place: number = line.indexOf(id)
      wrap.classList.toggle('is-hand-raised', place >= 0)
      const mark: HTMLElement = wrap.querySelector('.remote-video-label__hand')
      if (mark) {
        mark.textContent = place >= 0 ? `\u270B${line.length > 1 ? ' ' + (place + 1) : ''}` : ''
        mark.title = place >= 0 ? t('Hand raised ({place} of {total})', { place: place + 1, total: line.length }) : ''
      }
    })
  }

  /** Signal bars of a tile: 3 excellent, 2 good, 1 poor, 0 lost. */
  private applyQuality(id: string): void {
    const video: RemoteVideo = this.videos.get(id)
    const wrap: HTMLElement = video ? video.element.parentElement : null
    const quality: string = this.qualities.get(id)
    if (!wrap) {
      return
    }
    const known: boolean = ['excellent', 'good', 'poor', 'lost'].indexOf(quality) >= 0
    if (known) {
      wrap.setAttribute('data-quality', quality)
    } else {
      wrap.removeAttribute('data-quality')
    }
    const bars: HTMLElement = wrap.querySelector('.remote-video-label__quality')
    if (bars) {
      const words: any = { excellent: t('Excellent'), good: t('Good'), poor: t('Weak'), lost: t('Lost') }
      bars.title = known ? t('Connection: {quality}', { quality: words[quality] }) : ''
    }
  }

  /** Up to two letters for the camera-off placeholder ("Ann Smith" -> "AS"). */
  private static initials(name: string): string {
    const words: string[] = name.split(' ').filter((word: string) => word.length > 0)
    const letters: string[] = words.slice(0, 2).map((word: string) => Array.from(word)[0])
    return letters.join('').toUpperCase()
  }

  /** Layout input from the current state. */
  private planLayout(): LayoutPlan {
    const container: HTMLElement = this.getContainer()
    const width: number = (container && container.clientWidth) || window.innerWidth
    const height: number = (container && container.clientHeight) || window.innerHeight
    let mode: LayoutMode = this.userMode
    let stageId: string = this.speakerStageId
    const sharer: string =
      this.screenSharerId !== this.screenDismissedId ? this.screenSharerId : null
    if (this.pinnedId) {
      mode = 'spotlight'
      stageId = this.pinnedId
    } else if (sharer) {
      mode = 'spotlight'
      stageId = sharer
    }
    const ids: string[] = this.order.filter((id: string) => this.videos.has(id))
    return VideoGrid.plan({ ids, width, height, mode, stageId, page: this.page })
  }

  /** Swaps a speaker that is off the page with a visible, quiet tile. */
  private swapWithLeastRecentSpeaker(id: string, plan: LayoutPlan): void {
    let quietest: string = null
    plan.visible.forEach((visibleId: string) => {
      if (visibleId === plan.stageId || this.speaking.indexOf(visibleId) >= 0) {
        return
      }
      if (
        quietest === null ||
        (this.lastSpoke.get(visibleId) || 0) < (this.lastSpoke.get(quietest) || 0)
      ) {
        quietest = visibleId
      }
    })
    if (quietest === null) {
      return
    }
    const from: number = this.order.indexOf(id)
    const to: number = this.order.indexOf(quietest)
    this.order[from] = quietest
    this.order[to] = id
  }

  private getContainer(): HTMLElement {
    return document.querySelector('.videos-wrap') as HTMLElement
  }

  /** Relayout once per frame at most (window resizing). */
  private scheduleLayout(): void {
    if (this.layoutFrame) {
      return
    }
    this.layoutFrame = window.requestAnimationFrame((): void => {
      this.layoutFrame = 0
      this.updateVideoElementsLayout()
    })
  }

  /** Page buttons and the grid / speaker view switch above the tiles. */
  private updateLayoutBar(plan: LayoutPlan): void {
    const bar: HTMLElement = this.getLayoutBar()
    if (!bar) {
      return
    }
    const count: number = plan.visible.length === 0 ? 0 : this.order.length
    const showPages: boolean = plan.pages > 1
    const showMode: boolean = count >= 3 || plan.mode === 'spotlight'
    const showName: boolean = this.renameHandler !== null
    const raised: string[] = this.getRaisedHands()
    const hands: HTMLElement = bar.querySelector('.video-layout-bar__hands')
    hands.classList.toggle('hidden', raised.length === 0)
    hands.textContent = `\u270B ${raised.length}`
    hands.title = raised
      .map((id: string, index: number) => `${index + 1}. ${this.nameOf(id)}`)
      .join('\n')
    hands.setAttribute('aria-label', raised.length === 1 ? t('{n} raised hand', { n: 1 }) : t('{n} raised hands', { n: raised.length }))
    bar.classList.toggle('hidden', !showPages && !showMode && !showName && raised.length === 0)
    ;['prev', 'page', 'next'].forEach((part: string) => {
      bar.querySelector(`.video-layout-bar__${part}`).classList.toggle('hidden', !showPages)
    })
    bar.querySelector('.video-layout-bar__page').textContent = `${plan.page + 1} / ${plan.pages}`
    const prev = bar.querySelector('.video-layout-bar__prev') as HTMLButtonElement
    const next = bar.querySelector('.video-layout-bar__next') as HTMLButtonElement
    prev.disabled = plan.page === 0
    next.disabled = plan.page >= plan.pages - 1
    const mode: HTMLElement = bar.querySelector('.video-layout-bar__mode')
    mode.classList.toggle('hidden', !showMode)
    mode.textContent = plan.mode === 'spotlight' ? t('Grid view') : t('Speaker view')
    const nameButton: HTMLElement = bar.querySelector('.video-layout-bar__name')
    const nameInput: HTMLInputElement = bar.querySelector('.video-layout-bar__name-input')
    const editing: boolean = !nameInput.classList.contains('hidden')
    nameButton.classList.toggle('hidden', !showName || editing)
    if (!showName) {
      nameInput.classList.add('hidden')
    }
    nameButton.textContent = this.localName
      ? `\u270e ${this.localName}`
      : this.guestName ? `\u270e ${displayName(this.guestName)}` : t('Set your name')
    nameButton.title = this.localName || !this.guestName
      ? t('The name others see on your video')
      : t('Others see you as {name}. Click to set your name.', { name: displayName(this.guestName) })
  }

  /** A tile's name as shown on its label. */
  private nameOf(id: string): string {
    const info: ParticipantInfo = this.infos.get(id)
    return displayName(DisplayName.clean(info ? info.displayName : '') || DisplayName.fallback(id))
  }

  private getLayoutBar(): HTMLElement {
    const container: HTMLElement = this.getContainer()
    if (!container) {
      return null
    }
    if (this.layoutBar && this.layoutBar.parentElement === container) {
      return this.layoutBar
    }
    container.insertAdjacentHTML(
      'beforeend',
      `<div class="video-layout-bar hidden">
        <button type="button" class="video-layout-bar__prev" aria-label="${t('Previous page')}">&lsaquo;</button>
        <span class="video-layout-bar__page"></span>
        <button type="button" class="video-layout-bar__next" aria-label="${t('Next page')}">&rsaquo;</button>
        <button type="button" class="video-layout-bar__mode"></button>
        <span class="video-layout-bar__hands hidden" role="status"></span>
        <button type="button" class="video-layout-bar__name hidden"></button>
        <input type="text" class="video-layout-bar__name-input hidden"
          maxlength="${DisplayName.MAX_LENGTH}" placeholder="${t('Your name')}" aria-label="${t('Your name')}">
      </div>`
    )
    this.layoutBar = container.querySelector('.video-layout-bar') as HTMLElement
    const on = (part: string, handler: () => void): void => {
      this.layoutBar.querySelector(`.video-layout-bar__${part}`).addEventListener(
        'click',
        (event: Event): void => {
          event.stopPropagation()
          handler()
          this.updateVideoElementsLayout()
        }
      )
    }
    on('prev', (): void => {
      this.page -= 1
    })
    on('next', (): void => {
      this.page += 1
    })
    on('mode', (): void => {
      if (this.planLayout().mode === 'spotlight') {
        // back to the grid, also away from a pin or a screen share
        this.userMode = 'grid'
        this.pinnedId = null
        this.screenDismissedId = this.screenSharerId
      } else {
        this.userMode = 'spotlight'
        this.screenDismissedId = null
      }
      this.page = 0
    })
    this.setupNameEditing(this.layoutBar)
    return this.layoutBar
  }

  /** Name button: click to type a new name, Enter or leaving the field saves. */
  private setupNameEditing(bar: HTMLElement): void {
    const button: HTMLElement = bar.querySelector('.video-layout-bar__name')
    const input: HTMLInputElement = bar.querySelector('.video-layout-bar__name-input')
    const finish = (save: boolean): void => {
      if (input.classList.contains('hidden')) {
        return
      }
      input.classList.add('hidden')
      const name: string = DisplayName.clean(input.value)
      if (save && this.renameHandler && name !== this.localName) {
        this.renameHandler(name)
      }
      this.updateVideoElementsLayout()
    }
    button.addEventListener('click', (event: Event): void => {
      event.stopPropagation()
      input.value = this.localName
      input.classList.remove('hidden')
      button.classList.add('hidden')
      input.focus()
      input.select()
    })
    input.addEventListener('click', (event: Event): void => {
      event.stopPropagation()
    })
    input.addEventListener('keydown', (event: KeyboardEvent): void => {
      event.stopPropagation() // no app shortcuts while typing
      if (event.key === 'Enter') {
        finish(true)
      } else if (event.key === 'Escape') {
        finish(false)
      }
    })
    input.addEventListener('blur', (): void => {
      finish(true)
    })
  }

  /**
   * Handles full screen change event.
   *
   * @memberof AppController
   */
  private onFullScreenChange(): void {
    if (this.isFullScreen) {
      const footer: HTMLElement = HTMLUtils.get('.footer')
      const videosWrapList: NodeListOf<HTMLElement> = HTMLUtils.list(
        '.video-columns-wrap, .videos-wrap, .remote-video-wrap'
      )
      footer.classList.remove('hidden')
      videosWrapList.forEach((elem: HTMLElement) => {
        elem.classList.remove('js-fullscreen')
      })
      this.isFullScreen = false
    }
  }

  /**
   * Toggles full screen.
   *
   * @private
   * @memberof RemoteVideos
   */

  private toggleFullScreen(videoElementName: string): void {
    const footer: HTMLElement = HTMLUtils.get('.footer')
    const videosWrapList: NodeListOf<HTMLElement> = HTMLUtils.list(
      '.video-columns-wrap, .videos-wrap, ' + videoElementName
    )
    if (!this.isFullScreen) {
      Log.log('Entering fullscreen.')
      footer.classList.add('hidden')
      videosWrapList.item(0).classList.add('js-fullscreen')
      videosWrapList.item(1).classList.add('js-fullscreen')
      videosWrapList.item(2).classList.add('js-fullscreen')
      this.isFullScreen = true
    } else {
      Log.log('Exiting fullscreen.')
      footer.classList.remove('hidden')
      videosWrapList.forEach((elem: HTMLElement) => {
        elem.classList.remove('js-fullscreen')
      })
      this.isFullScreen = false
    }
  }

  /**
   * Removes all remote videos.
   *
   * @private
   * @memberof RemoteVideos
   */
  public removeAllRemoteVideo(): void {
    // Copy the keys first: removeRemoteVideo deletes from the map.
    Array.from(this.videos.keys()).forEach((sessionId: string) => {
      this.removeRemoteVideo(sessionId)
    })
    // Local hangup: every stream of this call is gone; stop their retries.
    this.latestStreams.clear()
  }
}
