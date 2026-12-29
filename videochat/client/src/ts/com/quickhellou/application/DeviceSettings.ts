import { DeviceChoice } from './DeviceChoice'
import { Log } from '../../genb/base/utils/Log'
import { t } from '../i18n/I18n'

/** What the settings need from the call. */
export interface DeviceSettingsHost {
  /** Camera and microphone stream, null before access was given. */
  getStream(): MediaStream
  /** The camera in use (also while the screen is shared). */
  getCameraTrack(): MediaStreamTrack
  switchDevice(kind: MediaDeviceKind, choice: { deviceId: string }): Promise<void>
}

/**
 * Camera, microphone and speaker choice with a microphone level meter and a
 * speaker test sound. Used on the join screen and in the call's settings.
 *
 * @export
 * @class DeviceSettings
 */
export class DeviceSettings {
  public element: HTMLElement
  private host: DeviceSettingsHost
  private selects: Map<string, HTMLSelectElement> = new Map<string, HTMLSelectElement>()
  private meterBar: HTMLElement
  private hint: HTMLElement
  private error: HTMLElement
  private testButton: HTMLButtonElement
  private audioContext: AudioContext = null
  private meterSource: MediaStreamAudioSourceNode = null
  private meterTrack: MediaStreamTrack = null
  private meterFrame: number = 0
  private running: boolean = false
  private testAudio: HTMLAudioElement = null
  private onDeviceChange = (): void => {
    this.refresh()
  }
  private resumeAudio = (): void => {
    if (this.audioContext && this.audioContext.state === 'suspended') {
      this.audioContext.resume().catch((): void => undefined)
    }
  }

  constructor(host: DeviceSettingsHost) {
    this.host = host
    this.element = document.createElement('div')
    this.element.className = 'device-settings'
    this.element.innerHTML = `
      <label class="device-settings__row" data-row="videoinput">
        <span class="device-settings__label">${t('Camera')}</span>
        <select class="device-settings__select" data-kind="videoinput"></select>
      </label>
      <label class="device-settings__row" data-row="audioinput">
        <span class="device-settings__label">${t('Microphone')}</span>
        <select class="device-settings__select" data-kind="audioinput"></select>
      </label>
      <div class="device-settings__meter" data-row="audioinput">
        <div class="mic-meter" aria-hidden="true"><span class="mic-meter__bar"></span></div>
        <span class="device-settings__hint">${t('Say something: the bar should move.')}</span>
      </div>
      <div class="device-settings__row" data-row="audiooutput">
        <label class="device-settings__label" for="qh-speaker-select">${t('Speaker')}</label>
        <div class="device-settings__speaker">
          <select class="device-settings__select" id="qh-speaker-select" data-kind="audiooutput"></select>
          <button type="button" class="device-settings__test">${t('Test')}</button>
        </div>
      </div>
      <p class="device-settings__error" role="alert" hidden></p>`
    ;['videoinput', 'audioinput', 'audiooutput'].forEach((kind: string) => {
      const select: HTMLSelectElement = this.element.querySelector(`select[data-kind="${kind}"]`)
      this.selects.set(kind, select)
      select.addEventListener('change', (): void => {
        this.choose(kind as MediaDeviceKind, select.value)
      })
    })
    this.meterBar = this.element.querySelector('.mic-meter__bar')
    this.hint = this.element.querySelector('.device-settings__hint')
    this.error = this.element.querySelector('.device-settings__error')
    this.testButton = this.element.querySelector('.device-settings__test')
    this.testButton.addEventListener('click', (): void => {
      this.playTestSound()
    })
  }

  /** Fills the lists and starts the meter (when shown). */
  public start(): void {
    if (this.running) {
      this.refresh()
      return
    }
    this.running = true
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', this.onDeviceChange)
    }
    // An audio context waits for a click or key before it runs.
    document.addEventListener('pointerdown', this.resumeAudio, true)
    document.addEventListener('keydown', this.resumeAudio, true)
    this.refresh()
  }

  /** Stops the meter and the test sound (when hidden). */
  public stop(): void {
    this.running = false
    if (navigator.mediaDevices && navigator.mediaDevices.removeEventListener) {
      navigator.mediaDevices.removeEventListener('devicechange', this.onDeviceChange)
    }
    document.removeEventListener('pointerdown', this.resumeAudio, true)
    document.removeEventListener('keydown', this.resumeAudio, true)
    this.stopMeter()
    if (this.audioContext) {
      this.audioContext.close().catch((): void => undefined)
      this.audioContext = null
    }
    if (this.testAudio) {
      this.testAudio.pause()
    }
  }

  /** The camera or microphone changed (here or elsewhere): show it. */
  public refresh(): void {
    if (!this.running) {
      return
    }
    this.fill().catch((reason: any): void => {
      Log.warn('DeviceSettings: listing devices failed', reason)
    })
    this.startMeter()
  }

  private async fill(): Promise<void> {
    const stream: MediaStream = this.host.getStream()
    const camera: MediaStreamTrack = this.host.getCameraTrack()
    const microphone: MediaStreamTrack = stream ? stream.getAudioTracks()[0] : null
    const current: any = {
      videoinput: camera ? camera.getSettings().deviceId || '' : '',
      audioinput: microphone ? microphone.getSettings().deviceId || '' : '',
      audiooutput: DeviceChoice.get('audiooutput'),
    }
    const kinds: MediaDeviceKind[] = ['videoinput', 'audioinput', 'audiooutput']
    for (let k: number = 0; k < kinds.length; k++) {
      const kind: MediaDeviceKind = kinds[k]
      const devices: MediaDeviceInfo[] = await DeviceChoice.list(kind)
      const select: HTMLSelectElement = this.selects.get(kind)
      const usable: boolean =
        kind === 'audiooutput'
          ? DeviceChoice.canChooseSpeaker() && devices.length > 0
          : devices.length > 0 && (kind === 'videoinput' ? !!camera : !!microphone)
      this.element.querySelectorAll(`[data-row="${kind}"]`).forEach((row: Element) => {
        ;(row as HTMLElement).hidden = !usable
      })
      if (!usable) {
        continue
      }
      select.textContent = ''
      devices.forEach((device: MediaDeviceInfo, index: number) => {
        const option: HTMLOptionElement = document.createElement('option')
        option.value = device.deviceId
        option.textContent = DeviceSettings.label(device, index)
        select.appendChild(option)
      })
      const wanted: string = current[kind]
      const match: boolean = devices.some((device: MediaDeviceInfo) => device.deviceId === wanted)
      select.value = match ? wanted : devices[0].deviceId
    }
  }

  private static label(device: MediaDeviceInfo, index: number): string {
    if (device.label) {
      return device.label
    }
    const names: any = { videoinput: t('Camera'), audioinput: t('Microphone'), audiooutput: t('Speaker') }
    return `${names[device.kind]} ${index + 1}`
  }

  private choose(kind: MediaDeviceKind, deviceId: string): void {
    this.error.hidden = true
    if (kind === 'audiooutput') {
      DeviceChoice.setSpeaker(deviceId)
      if (this.testAudio) {
        DeviceChoice.applySpeaker(this.testAudio)
      }
      return
    }
    const select: HTMLSelectElement = this.selects.get(kind)
    select.disabled = true
    this.host
      .switchDevice(kind, { deviceId })
      .catch((reason: any): void => {
        Log.warn('DeviceSettings: switching failed', reason)
        this.error.textContent =
          kind === 'videoinput'
            ? t('That camera could not be started. Another app may be using it.')
            : t('That microphone could not be started. Another app may be using it.')
        this.error.hidden = false
      })
      .then((): void => {
        select.disabled = false
        this.refresh()
      })
  }

  // --- Microphone level ------------------------------------------------------

  private startMeter(): void {
    const stream: MediaStream = this.host.getStream()
    const track: MediaStreamTrack = stream ? stream.getAudioTracks()[0] : null
    if (!track) {
      this.stopMeter()
      return
    }
    if (track === this.meterTrack && this.meterFrame) {
      return
    }
    this.stopMeter()
    const Context: any = (window as any).AudioContext || (window as any).webkitAudioContext
    if (!Context) {
      return
    }
    try {
      if (!this.audioContext) {
        this.audioContext = new Context()
      }
      this.resumeAudio()
      const context: AudioContext = this.audioContext
      // Its own stream: the call's stream changes when devices switch.
      this.meterSource = context.createMediaStreamSource(new MediaStream([track]))
      const analyser: AnalyserNode = context.createAnalyser()
      analyser.fftSize = 512
      this.meterSource.connect(analyser)
      this.meterTrack = track
      const samples: Uint8Array<ArrayBuffer> = new Uint8Array(new ArrayBuffer(analyser.fftSize))
      let shown: number = 0
      const draw = (): void => {
        if (!this.running) {
          return
        }
        analyser.getByteTimeDomainData(samples)
        let sum: number = 0
        for (let i: number = 0; i < samples.length; i++) {
          const value: number = (samples[i] - 128) / 128
          sum += value * value
        }
        const level: number = Math.min(1, Math.sqrt(sum / samples.length) * 4)
        // Rise at once, fall slowly: easier to read.
        shown = level > shown ? level : shown * 0.9 + level * 0.1
        const on: boolean = track.enabled && track.readyState === 'live'
        const transform: string = `scaleX(${on ? shown.toFixed(2) : 0})`
        // Only real changes: every write repaints the join screen.
        if (this.meterBar.style.transform !== transform) {
          this.meterBar.style.transform = transform
        }
        const hint: string = on ? t('Say something: the bar should move.') : t('Your microphone is off.')
        if (this.hint.textContent !== hint) {
          this.hint.textContent = hint
        }
        this.meterFrame = window.requestAnimationFrame(draw)
      }
      this.meterFrame = window.requestAnimationFrame(draw)
    } catch (reason) {
      Log.warn('DeviceSettings: microphone meter failed', reason)
    }
  }

  private stopMeter(): void {
    if (this.meterFrame) {
      window.cancelAnimationFrame(this.meterFrame)
      this.meterFrame = 0
    }
    if (this.meterSource) {
      this.meterSource.disconnect()
      this.meterSource = null
    }
    this.meterTrack = null
    if (this.meterBar) {
      this.meterBar.style.transform = 'scaleX(0)'
    }
  }

  // --- Speaker test -------------------------------------------------------------

  private playTestSound(): void {
    if (!this.testAudio) {
      this.testAudio = new Audio(DeviceSettings.chimeUrl())
      this.testAudio.addEventListener('ended', (): void => {
        this.testButton.textContent = t('Test')
      })
    }
    DeviceChoice.applySpeaker(this.testAudio)
    this.testAudio.currentTime = 0
    this.testButton.textContent = t('Playing\u2026')
    this.testAudio.play().catch((reason: any): void => {
      Log.warn('DeviceSettings: test sound failed', reason)
      this.testButton.textContent = t('Test')
    })
  }

  private static chime: string = null

  /** A short two-note chime as a WAV file (no sound file to download). */
  private static chimeUrl(): string {
    if (DeviceSettings.chime) {
      return DeviceSettings.chime
    }
    const rate: number = 22050
    const notes: number[][] = [[660, 0, 0.35], [880, 0.28, 0.6]]
    const length: number = Math.floor(rate * 0.95)
    const pcm: Int16Array = new Int16Array(length)
    for (let i: number = 0; i < length; i++) {
      const t: number = i / rate
      let value: number = 0
      notes.forEach((note: number[]) => {
        const age: number = t - note[1]
        if (age >= 0) {
          value += Math.sin(2 * Math.PI * note[0] * age) * Math.exp(-age / note[2] * 4) * 0.35
        }
      })
      pcm[i] = Math.max(-1, Math.min(1, value)) * 32767
    }
    const header: DataView = new DataView(new ArrayBuffer(44))
    const text = (offset: number, value: string): void => {
      for (let i: number = 0; i < value.length; i++) {
        header.setUint8(offset + i, value.charCodeAt(i))
      }
    }
    text(0, 'RIFF')
    header.setUint32(4, 36 + pcm.byteLength, true)
    text(8, 'WAVE')
    text(12, 'fmt ')
    header.setUint32(16, 16, true)
    header.setUint16(20, 1, true) // PCM
    header.setUint16(22, 1, true) // mono
    header.setUint32(24, rate, true)
    header.setUint32(28, rate * 2, true)
    header.setUint16(32, 2, true)
    header.setUint16(34, 16, true)
    text(36, 'data')
    header.setUint32(40, pcm.byteLength, true)
    DeviceSettings.chime = URL.createObjectURL(new Blob([header.buffer as ArrayBuffer, pcm.buffer as ArrayBuffer], { type: 'audio/wav' }))
    return DeviceSettings.chime
  }
}
