/**
 * Google Analytics (gtag.js), started by the page bundles (home.ts,
 * web_app.ts) instead of an inline snippet in every template.
 *
 * @export
 * @class Analytics
 */
export class Analytics {
  public static MEASUREMENT_ID: string = 'UA-24219456-8'
  private static started: boolean = false

  /** Loads gtag.js and sends the page view; once per page. */
  public static start(id: string = Analytics.MEASUREMENT_ID): void {
    if (Analytics.started || !id) {
      return
    }
    Analytics.started = true
    const w: any = window
    w.dataLayer = w.dataLayer || []
    // gtag() queues its arguments object, as Google's snippet does.
    w.gtag = function (): void {
      w.dataLayer.push(arguments)
    }
    w.gtag('js', new Date())
    w.gtag('config', id)
    const script: HTMLScriptElement = document.createElement('script')
    script.async = true
    script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(id)}`
    document.head.appendChild(script)
  }
}
