/**
 * Landing page scroll reveal: blocks fade and rise in once as they come into
 * view, the cards of a row one after another (styles: .js-reveal .reveal in
 * scss/pages/home.scss). Nothing is hidden without JS, without
 * IntersectionObserver, or with reduced motion.
 *
 * init() hides the blocks; start() reveals them, and is called once the page
 * itself is shown: before that, the blocks already on screen would play their
 * animation behind the loader.
 *
 * @export
 * @class ScrollReveal
 */
export class ScrollReveal {
  public static SELECTOR: string = [
    '.features__eyebrow',
    '.features__title',
    '.features__lead',
    '.features__group-label',
    '.feature-card',
    '.features__actions',
    '.open-source-screens',
    '.techstack-image',
    '.github-texts',
  ].join(', ')
  /** Between two cards of a row. */
  public static STAGGER_MS: number = 90
  /** Blocks on screen at landing wait for the headline (_home-intro.scss)... */
  public static LANDING_DELAY_MS: number = 1300
  /** ...and follow one another. */
  public static LANDING_STAGGER_MS: number = 150

  private static items: HTMLElement[] = []

  public static init(): void {
    const reducedMotion: boolean =
      !!window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!('IntersectionObserver' in window) || reducedMotion) {
      return
    }
    const items: HTMLElement[] = Array.prototype.slice.call(
      document.querySelectorAll(ScrollReveal.SELECTOR)
    )
    if (!items.length) {
      return
    }
    document.documentElement.classList.add('js-reveal')
    items.forEach((item: HTMLElement) => {
      item.classList.add('reveal')
      if (item.classList.contains('feature-card')) {
        ScrollReveal.setDelay(item, ScrollReveal.columnOf(item) * ScrollReveal.STAGGER_MS)
      }
    })
    ScrollReveal.items = items
  }

  /** Reveals the blocks in view, then the others as they are scrolled to. */
  public static start(): void {
    if (!ScrollReveal.items.length) {
      return
    }
    let landing: boolean = true
    const observer: IntersectionObserver = new IntersectionObserver(
      (entries: IntersectionObserverEntry[]): void => {
        // The first call reports every block: those in view are the landing ones.
        let landingIndex: number = 0
        entries.forEach((entry: IntersectionObserverEntry) => {
          if (entry.isIntersecting) {
            if (landing) {
              ScrollReveal.setDelay(
                entry.target as HTMLElement,
                ScrollReveal.LANDING_DELAY_MS + landingIndex++ * ScrollReveal.LANDING_STAGGER_MS
              )
            }
            entry.target.classList.add('is-visible')
            observer.unobserve(entry.target)
          }
        })
        landing = false
      },
      { threshold: 0.15, rootMargin: '0px 0px -40px 0px' }
    )
    ScrollReveal.items.forEach((item: HTMLElement) => observer.observe(item))
  }

  private static setDelay(item: HTMLElement, delayMs: number): void {
    item.style.setProperty('--reveal-delay', `${delayMs}ms`)
  }

  /** Column of a card in its grid (0 on one-column phones). */
  private static columnOf(item: HTMLElement): number {
    const grid: HTMLElement = item.parentElement
    const columns: number = getComputedStyle(grid).gridTemplateColumns.split(' ').length || 1
    return Array.prototype.indexOf.call(grid.children, item) % columns
  }
}
