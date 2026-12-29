import { DeviceSettings } from './DeviceSettings'
import { DisplayName } from './DisplayName'
import { t } from '../i18n/I18n'

/** What the join screen needs from the call. */
export interface PreJoinHost {
  getStream(): MediaStream
  /** What the preview shows: the stream, its camera blurred while blur is on. */
  getPreviewStream(): MediaStream
  toggleMicrophone(): void
  toggleCamera(): void
  isMicrophoneOff(): boolean
  isCameraOff(): boolean
  /** Background blur is offered (group calls, browsers that can run it). */
  canBlurBackground(): boolean
  /** On, and whether it is still starting or stopping. */
  getBackgroundBlur(): { on: boolean; busy: boolean }
  toggleBackgroundBlur(): void
}

/**
 * The join screen ("Ready to join?"): a preview of the camera, microphone
 * and camera on / off, background blur (group calls), the name others
 * will see (group calls), and the
 * camera, microphone and speaker to use, with a level meter, before joining.
 *
 * @export
 * @class PreJoin
 */
export class PreJoin {
  private root: HTMLElement
  private host: PreJoinHost
  private settings: DeviceSettings
  private preview: HTMLVideoElement
  private micToggle: HTMLButtonElement
  private camToggle: HTMLButtonElement
  private blurToggle: HTMLButtonElement
  private nameInput: HTMLInputElement = null
  private setup: HTMLElement

  /**
   * @param {HTMLElement} root .confirm-join-div of main.html
   * @param {DeviceSettings} settings
   * @param {PreJoinHost} host
   * @param {boolean} askName offer to set the name (group calls; not when
   *   the link already gives one)
   */
  constructor(root: HTMLElement, settings: DeviceSettings, host: PreJoinHost, askName: boolean) {
    this.root = root
    this.host = host
    this.settings = settings
    this.preview = root.querySelector('.prejoin__preview')
    this.setup = root.querySelector('.prejoin__setup')
    const toggles: HTMLElement = root.querySelector('.prejoin__toggles')
    // Filled again by a controller created anew on the same page.
    toggles.textContent = ''
    this.setup.textContent = ''
    this.micToggle = this.toggle(toggles, 'prejoin__toggle--mic', (): void => {
      this.host.toggleMicrophone()
      this.update()
    })
    this.camToggle = this.toggle(toggles, 'prejoin__toggle--cam', (): void => {
      this.host.toggleCamera()
      this.update()
    })
    this.blurToggle = this.toggle(toggles, 'prejoin__toggle--blur', (): void => {
      this.host.toggleBackgroundBlur()
      this.update()
    })
    if (askName) {
      const label: HTMLElement = document.createElement('label')
      label.className = 'device-settings__row prejoin__name'
      const caption: HTMLElement = document.createElement('span')
      caption.className = 'device-settings__label'
      caption.textContent = t('Your name')
      this.nameInput = document.createElement('input')
      this.nameInput.type = 'text'
      this.nameInput.className = 'prejoin__name-input'
      this.nameInput.maxLength = DisplayName.MAX_LENGTH
      this.nameInput.placeholder = t('How others see you')
      this.nameInput.autocomplete = 'name'
      this.nameInput.value = DisplayName.get()
      this.nameInput.addEventListener('keydown', (event: KeyboardEvent): void => {
        if (event.key === 'Enter') {
          event.preventDefault()
          const join: HTMLElement = this.root.querySelector('.confirm-join-button')
          if (join) {
            join.click()
          }
        }
      })
      label.appendChild(caption)
      label.appendChild(this.nameInput)
      this.setup.appendChild(label)
    }
  }

  /** The join screen is shown: preview and settings run. */
  public start(): void {
    this.setup.appendChild(this.settings.element)
    this.settings.start()
    this.showStream()
    this.update()
  }

  /** The camera or microphone changed, or access was given: show it. */
  public showStream(): void {
    const stream: MediaStream = this.host.getPreviewStream()
    if (!this.preview || !stream) {
      return
    }
    // Reassigned: a swapped track does not always show in a playing element.
    this.preview.srcObject = null
    this.preview.srcObject = stream
    this.settings.refresh()
    this.update()
  }

  /** Shows the microphone and camera as on or off. */
  public update(): void {
    // Usable once there is such a track (not while the browser still asks).
    const stream: MediaStream = this.host.getStream()
    this.micToggle.disabled = !stream || stream.getAudioTracks().length === 0
    this.camToggle.disabled = !stream || stream.getVideoTracks().length === 0
    const micOff: boolean = this.host.isMicrophoneOff()
    const camOff: boolean = this.host.isCameraOff()
    this.micToggle.classList.toggle('is-off', micOff)
    this.micToggle.setAttribute('aria-pressed', String(micOff))
    this.micToggle.setAttribute('aria-label', micOff ? t('Turn microphone on') : t('Turn microphone off'))
    this.micToggle.title = this.micToggle.getAttribute('aria-label')
    this.camToggle.classList.toggle('is-off', camOff)
    this.camToggle.setAttribute('aria-pressed', String(camOff))
    this.camToggle.setAttribute('aria-label', camOff ? t('Turn camera on') : t('Turn camera off'))
    this.camToggle.title = this.camToggle.getAttribute('aria-label')
    this.root.classList.toggle('is-camera-off', camOff)
    const blur: { on: boolean; busy: boolean } = this.host.getBackgroundBlur()
    this.blurToggle.hidden = !this.host.canBlurBackground()
    this.blurToggle.disabled = this.camToggle.disabled || blur.busy
    this.blurToggle.classList.toggle('is-on', blur.on)
    this.blurToggle.classList.toggle('is-busy', blur.busy)
    this.blurToggle.setAttribute('aria-pressed', String(blur.on))
    this.blurToggle.setAttribute(
      'aria-label',
      blur.busy ? t('Blurring your background\u2026') : blur.on ? t('Stop blurring your background') : t('Blur your background')
    )
    this.blurToggle.title = this.blurToggle.getAttribute('aria-label')
  }

  /** Join was clicked: keep the name, stop the preview. */
  public finish(): void {
    if (this.nameInput) {
      DisplayName.save(this.nameInput.value)
    }
    this.settings.stop()
    if (this.preview) {
      this.preview.srcObject = null
    }
  }

  private toggle(parent: HTMLElement, className: string, action: () => void): HTMLButtonElement {
    const button: HTMLButtonElement = document.createElement('button')
    button.type = 'button'
    button.className = `prejoin__toggle ${className}`
    button.addEventListener('click', action)
    parent.appendChild(button)
    return button
  }
}
