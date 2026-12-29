import { t } from '../i18n/I18n'
/** What the shortcuts act on; an action left out has no key. */
export interface ShortcutActions {
  toggleMicrophone(): void
  toggleCamera(): void
  isMicrophoneOff(): boolean
  /** Push to talk: the microphone on while Space is held (it was off). */
  holdToTalk(talking: boolean): void
  toggleChat?(): void
  toggleHand?(): void
  openReactions?(): void
  togglePictureInPicture?(): void
  toggleBackgroundBlur?(): void
  /** Esc: closes menus and dialogs; true when something was closed. */
  closeMenus(): boolean
}

/**
 * Keyboard shortcuts of the call. Keys typed into a field (chat, name)
 * never trigger them, and neither do keys with Ctrl, Alt or Cmd.
 *
 * M microphone, V camera, Space (hold) talk while muted, C chat,
 * H raise hand, E reactions, P picture-in-picture, B background blur,
 * ? this list.
 *
 * @export
 * @class CallShortcuts
 */
export class CallShortcuts {
  private actions: ShortcutActions
  private enabled: () => boolean
  private talking: boolean = false
  private help: HTMLElement = null
  private onDown = (event: KeyboardEvent): void => {
    this.onKeyDown(event)
  }
  private onUp = (event: KeyboardEvent): void => {
    if (event.code === 'Space' || event.key === ' ') {
      this.stopTalking()
    }
  }
  // Released outside the page (Alt+Tab while holding Space).
  private onBlur = (): void => {
    this.stopTalking()
  }

  /**
   * @param actions
   * @param enabled false while no call is on screen (keys do nothing)
   */
  constructor(actions: ShortcutActions, enabled: () => boolean) {
    this.actions = actions
    this.enabled = enabled
    document.addEventListener('keydown', this.onDown)
    document.addEventListener('keyup', this.onUp)
    window.addEventListener('blur', this.onBlur)
  }

  /** The keys stop working (the controller is replaced). */
  public destroy(): void {
    document.removeEventListener('keydown', this.onDown)
    document.removeEventListener('keyup', this.onUp)
    window.removeEventListener('blur', this.onBlur)
    if (this.help) {
      this.help.remove()
    }
  }

  /** The list of keys, for the help dialog and tooltips. */
  public list(): string[][] {
    const rows: string[][] = [
      ['M', t('Microphone on / off')],
      ['V', t('Camera on / off')],
      ['Space', t('Hold to talk while muted')],
    ]
    if (this.actions.toggleChat) {
      rows.push(['C', t('Open / close the chat')])
    }
    if (this.actions.toggleHand) {
      rows.push(['H', t('Raise / lower your hand')])
    }
    if (this.actions.openReactions) {
      rows.push(['E', t('Send a reaction')])
    }
    if (this.actions.togglePictureInPicture) {
      rows.push(['P', t('Picture-in-picture')])
    }
    if (this.actions.toggleBackgroundBlur) {
      rows.push(['B', t('Blur your background on / off')])
    }
    rows.push(['?', t('Show these shortcuts')], ['Esc', t('Close menus')])
    return rows
  }

  /** Shows or hides the list of shortcuts. */
  public toggleHelp(): void {
    if (this.help && !this.help.hidden) {
      this.help.hidden = true
      return
    }
    if (!this.help) {
      this.help = document.createElement('div')
      this.help.className = 'call-dialog shortcuts-help'
      document.querySelectorAll('.shortcuts-help').forEach((old: Element) => old.remove())
      this.help.setAttribute('role', 'dialog')
      this.help.setAttribute('aria-label', t('Keyboard shortcuts'))
      const card: HTMLElement = document.createElement('div')
      card.className = 'call-dialog__card'
      const title: HTMLElement = document.createElement('h2')
      title.className = 'call-dialog__title'
      title.textContent = t('Keyboard shortcuts')
      const close: HTMLButtonElement = document.createElement('button')
      close.type = 'button'
      close.className = 'call-dialog__close'
      close.setAttribute('aria-label', t('Close'))
      close.textContent = '\u00d7'
      close.addEventListener('click', (): void => {
        this.help.hidden = true
      })
      const table: HTMLElement = document.createElement('dl')
      table.className = 'shortcuts-help__list'
      this.list().forEach((row: string[]) => {
        const key: HTMLElement = document.createElement('dt')
        const kbd: HTMLElement = document.createElement('kbd')
        kbd.textContent = row[0]
        key.appendChild(kbd)
        const what: HTMLElement = document.createElement('dd')
        what.textContent = row[1]
        table.appendChild(key)
        table.appendChild(what)
      })
      card.appendChild(close)
      card.appendChild(title)
      card.appendChild(table)
      this.help.appendChild(card)
      this.help.addEventListener('click', (event: MouseEvent): void => {
        if (event.target === this.help) {
          this.help.hidden = true
        }
      })
      document.body.appendChild(this.help)
    }
    this.help.hidden = false
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) {
      return
    }
    if (event.key === 'Escape') {
      const closed: boolean = this.actions.closeMenus() || this.closeHelp()
      if (closed) {
        event.preventDefault()
      }
      return
    }
    if (!this.enabled() || CallShortcuts.isTyping(event.target)) {
      return
    }
    const key: string = (event.key || '').toLowerCase()
    if (event.code === 'Space' || key === ' ') {
      // Space presses a focused button: leave that alone.
      if (CallShortcuts.isControl(event.target)) {
        return
      }
      event.preventDefault()
      if (!event.repeat && !this.talking && this.actions.isMicrophoneOff()) {
        this.talking = true
        this.actions.holdToTalk(true)
      }
      return
    }
    if (event.repeat) {
      return
    }
    const run = (action?: () => void): void => {
      if (action) {
        event.preventDefault()
        action.call(this.actions)
      }
    }
    switch (key) {
      case 'm':
        run(this.actions.toggleMicrophone)
        break
      case 'v':
        run(this.actions.toggleCamera)
        break
      case 'c':
        run(this.actions.toggleChat)
        break
      case 'h':
        run(this.actions.toggleHand)
        break
      case 'e':
        run(this.actions.openReactions)
        break
      case 'p':
        run(this.actions.togglePictureInPicture)
        break
      case 'b':
        run(this.actions.toggleBackgroundBlur)
        break
      case '?':
        event.preventDefault()
        this.toggleHelp()
        break
    }
  }

  private stopTalking(): void {
    if (this.talking) {
      this.talking = false
      this.actions.holdToTalk(false)
    }
  }

  private closeHelp(): boolean {
    if (this.help && !this.help.hidden) {
      this.help.hidden = true
      return true
    }
    return false
  }

  /** Keys go into this element (text fields, editable text, lists). */
  private static isTyping(target: EventTarget): boolean {
    const element: HTMLElement = target as HTMLElement
    if (!element || !element.tagName) {
      return false
    }
    const tag: string = element.tagName.toLowerCase()
    return tag === 'input' || tag === 'textarea' || tag === 'select' || element.isContentEditable
  }

  private static isControl(target: EventTarget): boolean {
    const element: HTMLElement = target as HTMLElement
    if (!element || !element.tagName) {
      return false
    }
    const tag: string = element.tagName.toLowerCase()
    const roles: string[] = (element.getAttribute('role') || '').split(' ')
    return tag === 'button' || tag === 'a' || roles.indexOf('button') >= 0
  }
}
