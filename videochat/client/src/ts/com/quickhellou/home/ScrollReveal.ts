/**
 * Landing page scroll reveal: blocks fade and rise in once as they come into
 * view, the cards of a row one after another (styles: .js-reveal .reveal in
 * scss/pages/home.scss). Nothing is hidden without JS, without
 * IntersectionObserver, or with reduced motion.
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
    const observer: IntersectionObserver = new IntersectionObserver(
      (entries: IntersectionObserverEntry[]): void => {
        entries.forEach((entry: IntersectionObserverEntry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible')
            observer.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.15, rootMargin: '0px 0px -40px 0px' }
    )
    items.forEach((item: HTMLElement) => {
      item.classList.add('reveal')
      if (item.classList.contains('feature-card')) {
        item.style.setProperty('--reveal-delay', `${ScrollReveal.columnOf(item) * ScrollReveal.STAGGER_MS}ms`)
      }
      observer.observe(item)
    })
  }

  /** Column of a card in its grid (0 on one-column phones). */
  private static columnOf(item: HTMLElement): number {
    const grid: HTMLElement = item.parentElement
    const columns: number = getComputedStyle(grid).gridTemplateColumns.split(' ').length || 1
    return Array.prototype.indexOf.call(grid.children, item) % columns
  }
}
