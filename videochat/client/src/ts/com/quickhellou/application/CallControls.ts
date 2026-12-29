import { Reactions } from './Reactions'
import { DeviceSettings } from './DeviceSettings'
import { t, currentLanguageName } from '../i18n/I18n'
import { LanguageSwitcher } from '../i18n/LanguageSwitcher'

/** What the extra call buttons do. */
export interface CallControlsHost {
  sendReaction(emoji: string): void
  setHandRaised(raised: boolean): void
  togglePictureInPicture(): void
  /** A phone with a front and a back camera. */
  canSwitchCamera(): Promise<boolean>
  switchCamera(): void
  /** Group calls with a camera, in browsers that can run it. */
  canBlurBackground(): boolean
  toggleBackgroundBlur(): void
  showShortcuts(): void
  /** The room's host locks or unlocks the room. */
  toggleRoomLock(): void
}

/**
 * The call's extra buttons next to microphone, camera and chat: raise hand,
 * reactions, and "More" (settings, background blur, picture-in-picture,
 * switch camera, keyboard shortcuts), with their menus and the settings
 * dialog.
 *
 * @export
 * @class CallControls
 */
export class CallControls {
  private host: CallControlsHost
  private handButton: HTMLElement
  private reactButton: HTMLElement
  private moreButton: HTMLElement
  private reactionMenu: HTMLElement
  private moreMenu: HTMLElement
  private pipItem: HTMLButtonElement
  private switchItem: HTMLButtonElement
  private blurItem: HTMLButtonElement
  private lockItem: HTMLButtonElement
  private settingsDialog: HTMLElement = null
  private deviceSettings: DeviceSettings
  private handRaised: boolean = false
  private onPointerDown = (event: PointerEvent): void => {
    const target: Node = event.target as Node
    ;[[this.reactionMenu, this.reactButton], [this.moreMenu, this.moreButton]].forEach(
      (pair: HTMLElement[]) => {
        if (!pair[0].hidden && !pair[0].contains(target) && !pair[1].contains(target)) {
          this.hideMenu(pair[0], pair[1])
        }
      }
    )
  }
  /** Labels name their key ("Raise hand (H)"); not on touch screens. */
  private keyHints: boolean = true

  /**
   * @param {HTMLElement} icons the button bar (.icons)
   * @param {DeviceSettings} deviceSettings shown in the settings dialog
   * @param {CallControlsHost} host
   * @param {{ pictureInPicture: boolean; shortcuts: boolean }} offer which
   *   items this browser gets
   */
  constructor(
    icons: HTMLElement,
    deviceSettings: DeviceSettings,
    host: CallControlsHost,
    offer: { pictureInPicture: boolean; shortcuts: boolean }
  ) {
    this.host = host
    this.deviceSettings = deviceSettings
    // A controller created again on the same page replaces the earlier ones.
    document
      .querySelectorAll('[data-qh-call-extra]')
      .forEach((element: Element) => element.remove())
    const hangup: Element = icons.querySelector('.button--hangup')
    const add = (className: string, label: string): HTMLElement => {
      const button: HTMLElement = document.createElement('div')
      button.className = className
      button.setAttribute('data-qh-call-extra', '')
      // role "tooltip" shows the label on hover (microtip.css), like the others.
      button.setAttribute('role', 'button tooltip')
      button.setAttribute('tabindex', '0')
      button.setAttribute('aria-label', label)
      button.setAttribute('data-microtip-position', 'bottom')
      button.addEventListener('keydown', (event: KeyboardEvent): void => {
        if ((event.key === 'Enter' || event.key === ' ') && !event.repeat) {
          event.preventDefault()
          button.click()
        } else if (event.key === ' ') {
          event.preventDefault()
        }
      })
      // A mouse click does not focus it: Space stays push-to-talk afterwards.
      button.addEventListener('mousedown', (event: MouseEvent): void => {
        event.preventDefault()
      })
      icons.insertBefore(button, hangup)
      return button
    }
    this.handButton = add('button--hand hidden', t('Raise hand') + ' (H)')
    this.handButton.setAttribute('aria-pressed', 'false')
    this.reactButton = add('button--react hidden', t('Reactions') + ' (E)')
    this.reactButton.setAttribute('aria-haspopup', 'true')
    this.moreButton = add('button--more', t('More'))
    this.moreButton.setAttribute('aria-haspopup', 'true')

    const parent: HTMLElement = icons.parentElement
    this.reactionMenu = this.menu(parent, 'call-menu call-menu--reactions', t('Reactions'))
    Reactions.EMOJIS.forEach((emoji: string, index: number) => {
      const item: HTMLButtonElement = document.createElement('button')
      item.type = 'button'
      item.className = 'call-menu__emoji'
      item.textContent = emoji
      item.title = Reactions.labels()[index]
      item.setAttribute('aria-label', Reactions.labels()[index])
      item.addEventListener('click', (): void => {
        this.host.sendReaction(emoji)
      })
      this.reactionMenu.appendChild(item)
    })

    this.moreMenu = this.menu(parent, 'call-menu call-menu--more', t('More options'))
    this.item(t('Settings'), 'settings', (): void => this.openSettings())
    this.blurItem = this.item(t('Blur background'), 'blur', (): void => this.host.toggleBackgroundBlur())
    this.blurItem.setAttribute('role', 'menuitemcheckbox')
    this.blurItem.setAttribute('aria-checked', 'false')
    this.blurItem.hidden = true
    this.switchItem = this.item(t('Switch camera'), 'switch-camera', (): void => this.host.switchCamera())
    this.switchItem.hidden = true
    this.pipItem = this.item(t('Picture-in-picture'), 'pip', (): void => this.host.togglePictureInPicture())
    this.pipItem.hidden = !offer.pictureInPicture
    // Opens Settings, where the language is chosen (the page reloads in it).
    this.item(`${t('Language')}: ${currentLanguageName()}`, 'language', (): void => {
      this.openSettings()
      const select: HTMLSelectElement = this.settingsDialog.querySelector('select.language-switcher')
      if (select) {
        select.focus()
      }
    })
    if (offer.shortcuts) {
      this.item(t('Keyboard shortcuts'), 'keyboard', (): void => this.host.showShortcuts())
    }
    // Only the room's host sees it (showRoomLock).
    this.lockItem = this.item(t('Lock room'), 'lock', (): void => this.host.toggleRoomLock())
    this.lockItem.setAttribute('role', 'menuitemcheckbox')
    this.lockItem.setAttribute('aria-checked', 'false')
    this.lockItem.hidden = true

    this.handButton.addEventListener('click', (): void => this.toggleHand())
    this.reactButton.addEventListener('click', (): void => this.toggleMenu(this.reactionMenu, this.reactButton))
    this.moreButton.addEventListener('click', (): void => {
      if (this.moreMenu.hidden) {
        this.blurItem.hidden = !this.host.canBlurBackground()
        this.host.canSwitchCamera().then((can: boolean): void => {
          this.switchItem.hidden = !can
        })
      }
      this.toggleMenu(this.moreMenu, this.moreButton)
    })
    // A click anywhere else closes the menus.
    document.addEventListener('pointerdown', this.onPointerDown, true)
  }

  /** Removes the buttons, menus and dialog (the controller is replaced). */
  public destroy(): void {
    document.removeEventListener('pointerdown', this.onPointerDown, true)
    this.closeMenus()
    document
      .querySelectorAll('[data-qh-call-extra]')
      .forEach((element: Element) => element.remove())
  }

  /** Hand and reactions work in group calls (through the SFU) only. */
  public setReactionsEnabled(enabled: boolean): void {
    this.handButton.classList.toggle('hidden', !enabled)
    this.reactButton.classList.toggle('hidden', !enabled)
    if (!enabled) {
      this.hideMenu(this.reactionMenu, this.reactButton)
    }
  }

  public isHandRaised(): boolean {
    return this.handRaised
  }

  /** Shows the hand as raised or not (e.g. lowered when the call ends). */
  public showHandRaised(raised: boolean): void {
    this.handRaised = raised
    this.handButton.classList.toggle('is-raised', raised)
    this.handButton.setAttribute('aria-pressed', String(raised))
    const label: string = raised ? t('Lower hand') : t('Raise hand')
    this.handButton.setAttribute('aria-label', this.keyHints ? `${label} (H)` : label)
  }

  /** Touch screens: labels without the "(H)" key hints. */
  public hideKeyHints(): void {
    this.keyHints = false
    this.showHandRaised(this.handRaised)
    this.reactButton.setAttribute('aria-label', t('Reactions'))
  }

  public toggleHand(): void {
    if (this.handButton.classList.contains('hidden')) {
      return
    }
    this.showHandRaised(!this.handRaised)
    this.host.setHandRaised(this.handRaised)
  }

  public openReactions(): void {
    if (this.reactButton.classList.contains('hidden')) {
      return
    }
    this.showMenu(this.reactionMenu, this.reactButton)
    const first: HTMLElement = this.reactionMenu.querySelector('button')
    if (first) {
      first.focus()
    }
  }

  /** Shows background blur as on or off; busy while it starts or stops. */
  public showBackgroundBlur(on: boolean, busy: boolean): void {
    this.blurItem.setAttribute('aria-checked', String(on))
    this.blurItem.classList.toggle('is-on', on)
    this.blurItem.disabled = busy
    this.blurItem.textContent = busy ? t('Blurring background\u2026') : t('Blur background')
    if (busy && !on) {
      this.blurItem.textContent = t('Turning blur off\u2026')
    }
  }

  /** The host's "Lock room" item: hidden (null), or its state. */
  public showRoomLock(state: { locked: boolean; busy: boolean }): void {
    this.lockItem.hidden = !state
    if (!state) {
      return
    }
    this.lockItem.setAttribute('aria-checked', String(state.locked))
    this.lockItem.classList.toggle('is-on', state.locked)
    this.lockItem.disabled = state.busy
    this.lockItem.title = state.locked
      ? t('New people knock and you let them in')
      : t('Anyone with the link can join')
  }

  public showPictureInPicture(active: boolean): void {
    this.pipItem.textContent = active ? t('Close picture-in-picture') : t('Picture-in-picture')
  }

  /** A menu or the settings dialog is open (keep the buttons on screen). */
  public isMenuOpen(): boolean {
    return (
      !this.reactionMenu.hidden ||
      !this.moreMenu.hidden ||
      (!!this.settingsDialog && !this.settingsDialog.hidden)
    )
  }

  /** Closes menus and the settings dialog; true when one was open. */
  public closeMenus(): boolean {
    const open: boolean = this.isMenuOpen()
    this.hideMenu(this.reactionMenu, this.reactButton)
    this.hideMenu(this.moreMenu, this.moreButton)
    this.closeSettings()
    return open
  }

  /** Closes the reaction and More menus only (buttons sliding away). */
  public closePopups(): void {
    this.hideMenu(this.reactionMenu, this.reactButton)
    this.hideMenu(this.moreMenu, this.moreButton)
  }

  public openSettings(): void {
    this.closePopups()
    if (!this.settingsDialog) {
      this.settingsDialog = document.createElement('div')
      this.settingsDialog.className = 'call-dialog call-settings'
      this.settingsDialog.setAttribute('data-qh-call-extra', '')
      this.settingsDialog.setAttribute('role', 'dialog')
      this.settingsDialog.setAttribute('aria-label', t('Settings'))
      const card: HTMLElement = document.createElement('div')
      card.className = 'call-dialog__card'
      const close: HTMLButtonElement = document.createElement('button')
      close.type = 'button'
      close.className = 'call-dialog__close'
      close.setAttribute('aria-label', t('Close'))
      close.textContent = '\u00d7'
      close.addEventListener('click', (): void => this.closeSettings())
      const title: HTMLElement = document.createElement('h2')
      title.className = 'call-dialog__title'
      title.textContent = t('Settings')
      card.appendChild(close)
      card.appendChild(title)
      card.appendChild(this.deviceSettings.element)
      card.appendChild(this.languageRow())
      this.settingsDialog.appendChild(card)
      this.settingsDialog.addEventListener('click', (event: MouseEvent): void => {
        if (event.target === this.settingsDialog) {
          this.closeSettings()
        }
      })
      document.body.appendChild(this.settingsDialog)
    } else {
      // The join screen may have shown the same settings: take them back.
      const card: Element = this.settingsDialog.querySelector('.call-dialog__card')
      card.insertBefore(this.deviceSettings.element, card.querySelector('.call-settings__language'))
    }
    this.settingsDialog.hidden = false
    this.deviceSettings.start()
  }

  /** "Language" with the page's language switcher, under the devices. */
  private languageRow(): HTMLElement {
    const row: HTMLElement = document.createElement('label')
    row.className = 'device-settings__row call-settings__language'
    const caption: HTMLElement = document.createElement('span')
    caption.className = 'device-settings__label'
    caption.textContent = t('Language')
    const select: HTMLSelectElement = document.createElement('select')
    select.className = 'device-settings__select language-switcher'
    row.appendChild(caption)
    row.appendChild(select)
    LanguageSwitcher.bind(select)
    return row
  }

  private closeSettings(): void {
    if (this.settingsDialog && !this.settingsDialog.hidden) {
      this.settingsDialog.hidden = true
      this.deviceSettings.stop()
    }
  }

  private menu(parent: HTMLElement, className: string, label: string): HTMLElement {
    const menu: HTMLElement = document.createElement('div')
    menu.className = className
    menu.setAttribute('data-qh-call-extra', '')
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', label)
    menu.hidden = true
    parent.appendChild(menu)
    return menu
  }

  private item(text: string, icon: string, action: () => void): HTMLButtonElement {
    const item: HTMLButtonElement = document.createElement('button')
    item.type = 'button'
    item.className = `call-menu__item call-menu__item--${icon}`
    item.setAttribute('role', 'menuitem')
    item.textContent = text
    item.addEventListener('click', (): void => {
      this.hideMenu(this.moreMenu, this.moreButton)
      action()
    })
    this.moreMenu.appendChild(item)
    return item
  }

  private toggleMenu(menu: HTMLElement, button: HTMLElement): void {
    if (menu.hidden) {
      this.showMenu(menu, button)
    } else {
      this.hideMenu(menu, button)
    }
  }

  private showMenu(menu: HTMLElement, button: HTMLElement): void {
    this.closePopups()
    menu.hidden = false
    button.classList.add('is-open')
    button.setAttribute('aria-expanded', 'true')
  }

  private hideMenu(menu: HTMLElement, button: HTMLElement): void {
    menu.hidden = true
    button.classList.remove('is-open')
    button.setAttribute('aria-expanded', 'false')
  }
}
