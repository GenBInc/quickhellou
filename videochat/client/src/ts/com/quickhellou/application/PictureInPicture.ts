import { Log } from '../../genb/base/utils/Log'

/**
 * Picture-in-picture: the main video floats over other tabs and apps while
 * the user works elsewhere (Chrome, Edge, Safari; Firefox has its own
 * button on videos instead of this API).
 *
 * It shows the tile that is large (screen share, pinned, speaker) or else the
 * last speaker, and follows the speaker while open. A tile in
 * picture-in-picture keeps its video coming: LiveKit counts it as visible.
 *
 * @export
 * @class PictureInPicture
 */
export class PictureInPicture {
  private pick: () => HTMLVideoElement
  private changed: (active: boolean) => void
  private onEnter = (): void => {
    this.changed(true)
  }
  private onLeave = (): void => {
    // Switching to another tile leaves and enters at once: report the end state.
    window.setTimeout((): void => this.changed(this.isActive()), 0)
  }

  /**
   * @param pick the video to show now, or null when nobody else is in
   * @param changed told when picture-in-picture opens or closes
   */
  constructor(pick: () => HTMLVideoElement, changed: (active: boolean) => void) {
    this.pick = pick
    this.changed = changed
    document.addEventListener('enterpictureinpicture', this.onEnter, true)
    document.addEventListener('leavepictureinpicture', this.onLeave, true)
    this.offerAutomatic()
  }

  /** Closes it and stops listening (the controller is replaced). */
  public destroy(): void {
    this.close()
    document.removeEventListener('enterpictureinpicture', this.onEnter, true)
    document.removeEventListener('leavepictureinpicture', this.onLeave, true)
  }

  public static isSupported(): boolean {
    return (
      !!(document as any).pictureInPictureEnabled &&
      typeof HTMLVideoElement !== 'undefined' &&
      'requestPictureInPicture' in HTMLVideoElement.prototype
    )
  }

  public isActive(): boolean {
    return !!(document as any).pictureInPictureElement
  }

  /**
   * Opens or closes picture-in-picture (from a click or key press).
   *
   * @returns {Promise<boolean>} false when there is no video to show yet
   */
  public async toggle(): Promise<boolean> {
    if (this.isActive()) {
      await (document as any).exitPictureInPicture()
      return true
    }
    return this.open()
  }

  /** Shows the current main video in picture-in-picture, if open. */
  public follow(): void {
    if (!this.isActive()) {
      return
    }
    const video: HTMLVideoElement = this.pick()
    if (video && video !== (document as any).pictureInPictureElement) {
      // Allowed without a click while picture-in-picture is open.
      ;(video as any).requestPictureInPicture().catch((reason: any): void => {
        Log.log('PictureInPicture: could not follow the speaker', reason && reason.message)
      })
    }
  }

  /** Closes picture-in-picture (leaving the call). */
  public close(): void {
    if (this.isActive()) {
      ;(document as any).exitPictureInPicture().catch((): void => undefined)
    }
  }

  private async open(): Promise<boolean> {
    const video: HTMLVideoElement = this.pick()
    if (!video) {
      return false
    }
    await (video as any).requestPictureInPicture()
    return true
  }

  /**
   * Chrome opens picture-in-picture by itself when the user switches to
   * another tab during a call, if the page offers it this way.
   */
  private offerAutomatic(): void {
    const session: any = (navigator as any).mediaSession
    if (!session || !session.setActionHandler) {
      return
    }
    try {
      session.setActionHandler('enterpictureinpicture', (): void => {
        this.open().catch((): void => undefined)
      })
    } catch (e) {
      // not supported by this browser
    }
  }
}
