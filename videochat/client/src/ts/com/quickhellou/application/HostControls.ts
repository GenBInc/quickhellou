import { t, displayName } from '../i18n/I18n'
/**
 * Host controls of SFU calls (server: videochat/views/host.py).
 *
 * The browser that opens a room first is its host: /join gives it a secret,
 * kept here in localStorage per room and sent back on later joins, so the
 * host stays the host after a rejoin or a reload. The host can lock the room
 * (new people knock and wait to be let in), admit or deny them, and remove
 * someone from the call.
 *
 * KnockScreen is the other side: the "waiting for the host" screen of a
 * person who knocked.
 */

const SECRET_KEY: string = 'qh.host.'
const LOCKED_POLL_MS: number = 3000
// Unlocked, only people the host removed knock: ask less often.
const UNLOCKED_POLL_MS: number = 10000

interface Knock {
  id: string
  name: string
  waiting: number
}

interface HostState {
  locked: boolean
  knocks: Knock[]
  error: string
}

export class HostControls {
  private polling: number = 0
  private stopped: boolean = false
  private locked: boolean = false
  private busy: boolean = false
  private panel: HTMLElement
  /** Knocks the host already answered (the next state may still list them). */
  private answered: Set<string> = new Set<string>()

  /**
   * @param server the video chat origin
   * @param roomId the room
   * @param ui how the host sees the state: the lock in the menu, notices
   */
  constructor(
    private server: string,
    private roomId: string,
    private ui: {
      showLock: (locked: boolean, busy: boolean) => void
      notice: (text: string) => void
    }
  ) {}

  /** The host secret this browser holds for the room ('' if none). */
  public static secret(roomId: string): string {
    try {
      return window.localStorage.getItem(SECRET_KEY + roomId) || ''
    } catch (e) {
      return ''
    }
  }

  public static remember(roomId: string, secret: string): void {
    try {
      window.localStorage.setItem(SECRET_KEY + roomId, secret)
    } catch (e) {
      // private mode: the host stays the host until the tab closes
    }
  }

  public start(): void {
    this.stopped = false
    this.panel = document.createElement('div')
    this.panel.className = 'knock-requests'
    this.panel.setAttribute('aria-live', 'polite')
    this.panel.setAttribute('data-qh-call-extra', '')
    document.body.appendChild(this.panel)
    this.ui.showLock(false, false)
    this.send('state')
  }

  public stop(): void {
    this.stopped = true
    window.clearTimeout(this.polling)
    if (this.panel) {
      this.panel.remove()
      this.panel = null
    }
  }

  public toggleLock(): void {
    if (this.busy) {
      return
    }
    const locking: boolean = !this.locked
    this.busy = true
    this.ui.showLock(this.locked, true)
    this.send(locking ? 'lock' : 'unlock').then((): void => {
      this.ui.notice(locking
        ? t('Room locked: new people knock and you let them in')
        : t('Room unlocked: anyone with the link can join'))
    })
  }

  /** Asks first; the person is disconnected and has to knock to come back. */
  public remove(clientId: string, name: string): void {
    if (!window.confirm(t('Remove {name} from the call? They can come back only if you let them in.', { name }))) {
      return
    }
    this.send('remove', { identity: clientId }).then((state: HostState): void => {
      this.ui.notice(state && !state.error ? t('{name} was removed from the call', { name }) : t('Could not remove {name}', { name }))
    })
  }

  private answer(knock: Knock, admit: boolean): void {
    this.answered.add(knock.id)
    this.send(admit ? 'admit' : 'deny', { knock: knock.id })
    if (admit) {
      this.ui.notice(t('{name} is coming in', { name: displayName(knock.name) }))
    }
  }

  private async send(action: string, data: Record<string, string> = {}): Promise<HostState> {
    window.clearTimeout(this.polling)
    let state: HostState = null
    try {
      const response: Response = await fetch(`${this.server}/host/${encodeURIComponent(this.roomId)}`, {
        method: 'POST',
        headers: {
          'X-QH-Host': HostControls.secret(this.roomId),
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ action, ...data }).toString(),
        credentials: 'same-origin',
      })
      if (response.ok) {
        state = await response.json()
      }
    } catch (e) {
      // a network hiccup: the next poll tries again
    }
    this.busy = false
    if (this.stopped) {
      return state
    }
    if (state) {
      this.locked = !!state.locked
      this.render(state.knocks || [])
    }
    this.ui.showLock(this.locked, false)
    this.polling = window.setTimeout((): void => {
      this.send('state')
    }, this.locked ? LOCKED_POLL_MS : UNLOCKED_POLL_MS)
    return state
  }

  private render(knocks: Knock[]): void {
    if (!this.panel) {
      return
    }
    const waiting: Knock[] = knocks.filter((knock: Knock): boolean => !this.answered.has(knock.id))
    const shown: Set<string> = new Set<string>(waiting.map((knock: Knock): string => knock.id))
    this.panel.querySelectorAll('.knock-request').forEach((card: Element): void => {
      if (!shown.has((card as HTMLElement).dataset.knock)) {
        card.remove()
      }
    })
    waiting.forEach((knock: Knock): void => {
      if (this.panel.querySelector(`[data-knock="${CSS.escape(knock.id)}"]`)) {
        return
      }
      const card: HTMLElement = document.createElement('div')
      card.className = 'knock-request'
      card.dataset.knock = knock.id
      card.setAttribute('role', 'alert')
      const text: HTMLElement = document.createElement('p')
      text.className = 'knock-request__text'
      const who: HTMLElement = document.createElement('b')
      who.textContent = displayName(knock.name) // text only: the name comes from the visitor
      text.append(who, ' ' + t('wants to join'))
      const deny: HTMLButtonElement = this.button(t('Deny'), 'knock-request__button')
      const admit: HTMLButtonElement = this.button(t('Admit'), 'knock-request__button knock-request__button--admit')
      deny.addEventListener('click', (): void => {
        card.remove()
        this.answer(knock, false)
      })
      admit.addEventListener('click', (): void => {
        card.remove()
        this.answer(knock, true)
      })
      card.append(text, deny, admit)
      this.panel.appendChild(card)
    })
  }

  private button(text: string, className: string): HTMLButtonElement {
    const button: HTMLButtonElement = document.createElement('button')
    button.type = 'button'
    button.className = className
    button.textContent = text
    return button
  }
}

/** "Waiting for the host to let you in", for a person who knocked. */
export class KnockScreen {
  private element: HTMLElement

  public show(onCancel: () => void): void {
    this.hide()
    this.element = document.createElement('div')
    this.element.className = 'knock-screen'
    this.element.setAttribute('role', 'status')
    this.element.setAttribute('data-qh-call-extra', '')
    const title: HTMLElement = document.createElement('p')
    title.className = 'knock-screen__title'
    title.textContent = t('Waiting for the host to let you in')
    const text: HTMLElement = document.createElement('p')
    text.className = 'knock-screen__text'
    text.textContent = t('The room is locked. The host sees that you are here.')
    const cancel: HTMLButtonElement = document.createElement('button')
    cancel.type = 'button'
    cancel.className = 'knock-screen__button'
    cancel.textContent = t('Cancel')
    cancel.addEventListener('click', onCancel)
    this.element.append(title, text, cancel)
    document.body.appendChild(this.element)
  }

  /** The host said no (or the knock ran out). */
  public showDenied(text: string): void {
    if (!this.element) {
      return
    }
    this.element.querySelector('.knock-screen__title').textContent = t('You were not let in')
    this.element.querySelector('.knock-screen__text').textContent = text
    const button: HTMLButtonElement = this.element.querySelector('.knock-screen__button')
    button.textContent = t('Close')
    const close: HTMLButtonElement = button.cloneNode(true) as HTMLButtonElement
    close.addEventListener('click', (): void => this.hide())
    button.replaceWith(close)
  }

  public hide(): void {
    if (this.element) {
      this.element.remove()
      this.element = null
    }
  }
}
