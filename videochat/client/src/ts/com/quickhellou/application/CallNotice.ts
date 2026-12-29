/**
 * A short status line over the top of the video ("Your connection is
 * weak", "Microphone on while you hold Space"). One message per key; the
 * newest shown message wins.
 *
 * @export
 * @class CallNotice
 */
export class CallNotice {
  private element: HTMLElement
  private messages: Map<string, string> = new Map<string, string>()
  private order: string[] = []
  private timers: Map<string, number> = new Map<string, number>()

  constructor(container: HTMLElement) {
    container.querySelectorAll('.call-notice').forEach((old: Element) => old.remove())
    this.element = document.createElement('div')
    this.element.className = 'call-notice'
    this.element.setAttribute('role', 'status')
    this.element.hidden = true
    container.appendChild(this.element)
  }

  /**
   * Shows a message until hide(key), or for `ms` milliseconds.
   *
   * @param {string} key
   * @param {string} text
   * @param {number} [ms]
   */
  public show(key: string, text: string, ms?: number): void {
    this.messages.set(key, text)
    this.order = this.order.filter((other: string) => other !== key).concat(key)
    window.clearTimeout(this.timers.get(key))
    this.timers.delete(key)
    if (ms) {
      this.timers.set(key, window.setTimeout((): void => this.hide(key), ms))
    }
    this.render()
  }

  public isShown(key: string): boolean {
    return this.messages.has(key)
  }

  public hide(key: string): void {
    window.clearTimeout(this.timers.get(key))
    this.timers.delete(key)
    this.messages.delete(key)
    this.order = this.order.filter((other: string) => other !== key)
    this.render()
  }

  private render(): void {
    const key: string = this.order[this.order.length - 1]
    this.element.hidden = !key
    this.element.textContent = key ? this.messages.get(key) : ''
  }
}
