import type { TrackProcessor, Track } from 'livekit-client'

type Processors = typeof import('@livekit/track-processors')

let processors: Processors = null
let loading: Promise<Processors> = null
let supported: boolean = null

/**
 * Background blur of the camera (group calls): LiveKit's track processor
 * with MediaPipe's selfie segmentation, run in the browser, so the room
 * behind the user is blurred before the video leaves the device.
 *
 * The processor code is its own bundle, fetched when blur is first turned on;
 * the MediaPipe runtime and model come from this server (static/mediapipe),
 * not from a CDN.
 *
 * @export
 * @class BackgroundBlur
 */
export class BackgroundBlur {
  /** Blur strength, in pixels of the processed picture. */
  public static RADIUS: number = 12
  private static ASSETS: string = '/static/mediapipe'
  private static STORAGE_KEY: string = 'qh.backgroundBlur'

  /**
   * The browser can run it (WebGL2, OffscreenCanvas, VideoFrame). Phones
   * and old browsers without these get no blur button.
   */
  public static isSupported(): boolean {
    if (supported === null) {
      supported = BackgroundBlur.checkSupport()
    }
    return supported
  }

  /** The checks of @livekit/track-processors, without loading it. */
  private static checkSupport(): boolean {
    const w: any = window
    // Frames in and out: track processor / generator (Chrome, Edge), or the
    // canvas fallback (Safari, Firefox).
    const frames: boolean =
      (typeof w.MediaStreamTrackProcessor !== 'undefined' &&
        typeof w.MediaStreamTrackGenerator !== 'undefined') ||
      (typeof w.VideoFrame !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype)
    return (
      frames &&
      typeof OffscreenCanvas !== 'undefined' &&
      typeof w.VideoFrame !== 'undefined' &&
      typeof createImageBitmap !== 'undefined' &&
      BackgroundBlur.hasWebGl2()
    )
  }

  /** Blur was on in the last call (kept in this browser). */
  public static isWanted(): boolean {
    try {
      return window.localStorage.getItem(BackgroundBlur.STORAGE_KEY) === 'on'
    } catch (e) {
      return false
    }
  }

  public static remember(on: boolean): void {
    try {
      if (on) {
        window.localStorage.setItem(BackgroundBlur.STORAGE_KEY, 'on')
      } else {
        window.localStorage.removeItem(BackgroundBlur.STORAGE_KEY)
      }
    } catch (e) {
      // storage blocked: for this call only
    }
  }

  /** A new blur processor for a camera track (loads the code first). */
  public static async createProcessor(onFrame?: () => void): Promise<TrackProcessor<Track.Kind.Video>> {
    const lib: Processors = await BackgroundBlur.load()
    return lib.BackgroundProcessor({
      mode: 'background-blur',
      blurRadius: BackgroundBlur.RADIUS,
      assetPaths: {
        tasksVisionFileSet: `${BackgroundBlur.ASSETS}/wasm`,
        modelAssetPath: `${BackgroundBlur.ASSETS}/selfie_segmenter.tflite`,
      },
      // Called for every blurred frame: SfuCall's watchdog notices a stall.
      onFrameProcessed: onFrame,
    }) as any
  }

  private static load(): Promise<Processors> {
    if (processors) {
      return Promise.resolve(processors)
    }
    if (!loading) {
      loading = new Promise<Processors>((resolve: (lib: Processors) => void, reject: (e: any) => void): void => {
        ;(require as any).ensure(
          [],
          (): void => {
            processors = require('@livekit/track-processors')
            resolve(processors)
          },
          (reason: any): void => {
            loading = null
            reject(reason)
          },
          'background-blur'
        )
      })
    }
    return loading
  }

  private static hasWebGl2(): boolean {
    try {
      return !!document.createElement('canvas').getContext('webgl2')
    } catch (e) {
      return false
    }
  }
}
