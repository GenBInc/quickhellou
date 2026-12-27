/**
 * "What's new" in the landing page's top menu: a native <details> (opens
 * without JS); this closes it on a click outside or on Escape.
 *
 * @export
 * @class WhatsNew
 */
export class WhatsNew {
  private panel: HTMLDetailsElement

  constructor(panel: HTMLDetailsElement) {
    this.panel = panel
    document.addEventListener('click', (event: MouseEvent): void => {
      if (this.panel.open && !this.panel.contains(event.target as Node)) {
        this.panel.open = false
      }
    })
    document.addEventListener('keydown', (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && this.panel.open) {
        this.panel.open = false
        const summary: HTMLElement = this.panel.querySelector('summary')
        if (summary) {
          summary.focus()
        }
      }
    })
  }

  /** Sets it up when the page has the panel. */
  public static init(): WhatsNew {
    const panel: HTMLDetailsElement = document.querySelector('details.whats-new')
    return panel ? new WhatsNew(panel) : null
  }
}
