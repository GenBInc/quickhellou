/**
 * Camera, microphone and speaker chosen by the user, kept in this browser
 * (localStorage) for the next calls, and the speaker applied to every
 * element that plays other people's sound.
 *
 * @export
 * @class DeviceChoice
 */
export class DeviceChoice {
  private static STORAGE_KEY: string = 'qh.devices'
  /** Elements that play remote sound: tiles and shared tabs' sound. */
  private static PLAYERS: string = 'video.remote-video, [data-qh-screen-audio]'

  /** Saved device id of a kind ('' for the browser's default). */
  public static get(kind: MediaDeviceKind): string {
    const saved: any = DeviceChoice.load()
    return typeof saved[kind] === 'string' ? saved[kind] : ''
  }

  public static save(kind: MediaDeviceKind, deviceId: string): void {
    const saved: any = DeviceChoice.load()
    saved[kind] = deviceId || ''
    try {
      window.localStorage.setItem(DeviceChoice.STORAGE_KEY, JSON.stringify(saved))
    } catch (e) {
      // storage blocked: the choice holds for this call only
    }
  }

  /**
   * Track constraints for getUserMedia: the page's own ones (size, frame
   * rate, echo cancellation) with a device or camera direction added.
   *
   * @param base the page's constraints for this kind (true, an object, or
   *   undefined)
   * @param choice exact device, preferred device, or facing mode
   */
  public static constraints(
    base: any,
    choice: { deviceId?: string; preferredId?: string; facingMode?: string }
  ): MediaTrackConstraints {
    const result: any = base && typeof base === 'object' ? Object.assign({}, base) : {}
    delete result.deviceId
    delete result.facingMode
    if (choice.deviceId) {
      result.deviceId = { exact: choice.deviceId }
    } else if (choice.facingMode) {
      result.facingMode = { exact: choice.facingMode }
    } else if (choice.preferredId) {
      // ideal: falls back to another device when this one is gone
      result.deviceId = { ideal: choice.preferredId }
    }
    return result
  }

  /**
   * The page's getUserMedia constraints with the saved camera and
   * microphone preferred.
   */
  public static withSavedDevices(constraints: any): MediaStreamConstraints {
    const parsed: any = DeviceChoice.parse(constraints)
    const result: any = Object.assign({}, parsed)
    const camera: string = DeviceChoice.get('videoinput')
    const microphone: string = DeviceChoice.get('audioinput')
    if (camera && parsed.video !== false && parsed.video !== undefined) {
      result.video = DeviceChoice.constraints(parsed.video, { preferredId: camera })
    }
    if (microphone && parsed.audio !== false && parsed.audio !== undefined) {
      result.audio = DeviceChoice.constraints(parsed.audio, { preferredId: microphone })
    }
    return result
  }

  /** The page's constraints as an object (they may arrive as JSON text). */
  public static parse(constraints: any): any {
    if (typeof constraints === 'string') {
      try {
        return JSON.parse(constraints) || {}
      } catch (e) {
        return { audio: true, video: true }
      }
    }
    return constraints || { audio: true, video: true }
  }

  /** The browser can choose where sound plays (not Safari, older Firefox). */
  public static canChooseSpeaker(): boolean {
    return typeof HTMLMediaElement !== 'undefined' &&
      'setSinkId' in HTMLMediaElement.prototype
  }

  /** Plays remote sound on this speaker from now on ('' for the default). */
  public static setSpeaker(deviceId: string): void {
    DeviceChoice.save('audiooutput', deviceId)
    document.querySelectorAll(DeviceChoice.PLAYERS).forEach((element: Element) => {
      DeviceChoice.applySpeaker(element as HTMLMediaElement)
    })
  }

  /** Sends an element's sound to the chosen speaker. */
  public static applySpeaker(element: HTMLMediaElement): void {
    if (!DeviceChoice.canChooseSpeaker() || !element) {
      return
    }
    const deviceId: string = DeviceChoice.get('audiooutput')
    if ((element as any).sinkId === deviceId) {
      return
    }
    ;(element as any).setSinkId(deviceId).catch((): void => {
      // device gone: the element keeps playing on the default one
    })
  }

  /** Devices of one kind; labels are known once camera or mic access is given. */
  public static async list(kind: MediaDeviceKind): Promise<MediaDeviceInfo[]> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) {
      return []
    }
    const devices: MediaDeviceInfo[] = await navigator.mediaDevices.enumerateDevices()
    return devices.filter((device: MediaDeviceInfo) => device.kind === kind && device.deviceId)
  }

  private static load(): any {
    try {
      const saved: any = JSON.parse(window.localStorage.getItem(DeviceChoice.STORAGE_KEY) || '{}')
      return saved && typeof saved === 'object' ? saved : {}
    } catch (e) {
      return {}
    }
  }
}
