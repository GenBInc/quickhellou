/**
 * The landing page's headline (scss/pages/_headline.scss): shrinks the lines
 * whose translation is wider than the headline. Everything in it scales with
 * its width, so measuring once is enough.
 */
export class Headline {
  public static async init(): Promise<void> {
    const lines: NodeListOf<HTMLElement> = document.querySelectorAll('.headline__line')
    if (!lines.length) {
      return
    }
    Headline.fit(lines)
    // Again with the real font, which may arrive later.
    if (document.fonts) {
      await document.fonts.ready
      Headline.fit(lines)
    }
  }

  private static fit(lines: NodeListOf<HTMLElement>): void {
    lines.forEach((line: HTMLElement): void => {
      line.style.removeProperty('--fit')
      const range: Range = document.createRange()
      range.selectNodeContents(line)
      const text: number = range.getBoundingClientRect().width
      const room: number = line.getBoundingClientRect().width
      if (room > 0 && text > room) {
        line.style.setProperty('--fit', (room / text).toFixed(4))
      }
    })
  }
}
