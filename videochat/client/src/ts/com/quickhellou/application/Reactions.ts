import { t } from '../i18n/I18n'
/**
 * Reactions (👍, ❤️, ...) floating up over the call, with the sender's name,
 * and short notes such as "Anna raised a hand".
 *
 * Only the emojis listed here are sent and shown: the text comes from other
 * participants, and anything else is dropped.
 *
 * @export
 * @class Reactions
 */
export class Reactions {
  public static EMOJIS: string[] = ['\u{1F44D}', '\u{1F44F}', '\u2764\uFE0F', '\u{1F602}', '\u{1F62E}', '\u{1F389}']
  /** Names read out by screen readers and shown as tooltips. */
  public static labels(): string[] {
    return [t('Thumbs up'), t('Clap'), t('Heart'), t('Laugh'), t('Wow'), t('Celebrate')]
  }
  /** Bubbles on screen at once; older ones go first. */
  private static MAX_SHOWN: number = 12
  private static SHOW_MS: number = 4200

  private lane: HTMLElement

  public static isAllowed(emoji: any): boolean {
    return typeof emoji === 'string' && Reactions.EMOJIS.indexOf(emoji) >= 0
  }

  /**
   * @param {HTMLElement} container the video area; the bubbles rise along its
   *   left side
   */
  constructor(container: HTMLElement) {
    container.querySelectorAll('.reaction-lane').forEach((old: Element) => old.remove())
    this.lane = document.createElement('div')
    this.lane.className = 'reaction-lane'
    this.lane.setAttribute('aria-live', 'polite')
    container.appendChild(this.lane)
  }

  /** A reaction rising up with the name of who sent it ('You' for this user). */
  public show(emoji: string, from: string): void {
    if (!Reactions.isAllowed(emoji)) {
      return
    }
    const bubble: HTMLElement = this.bubble(from)
    const icon: HTMLElement = document.createElement('span')
    icon.className = 'reaction-bubble__emoji'
    icon.textContent = emoji
    bubble.insertBefore(icon, bubble.firstChild)
    // Spread them a little, so a burst does not stack in one column.
    bubble.style.setProperty('--drift', `${Math.round(Math.random() * 40 - 10)}px`)
    bubble.classList.add('reaction-bubble--float')
    this.add(bubble)
  }

  /** A short note in the same place, e.g. "✋ Anna raised a hand". */
  public note(icon: string, text: string): void {
    const bubble: HTMLElement = this.bubble(text)
    const mark: HTMLElement = document.createElement('span')
    mark.className = 'reaction-bubble__emoji'
    mark.textContent = icon
    bubble.insertBefore(mark, bubble.firstChild)
    bubble.classList.add('reaction-bubble--note')
    this.add(bubble)
  }

  private bubble(text: string): HTMLElement {
    const bubble: HTMLElement = document.createElement('div')
    bubble.className = 'reaction-bubble'
    const name: HTMLElement = document.createElement('span')
    name.className = 'reaction-bubble__name'
    // textContent only: names come from other participants.
    name.textContent = text
    bubble.appendChild(name)
    return bubble
  }

  private add(bubble: HTMLElement): void {
    while (this.lane.children.length >= Reactions.MAX_SHOWN) {
      this.lane.removeChild(this.lane.firstChild)
    }
    this.lane.appendChild(bubble)
    window.setTimeout((): void => {
      bubble.remove()
    }, Reactions.SHOW_MS)
  }
}
