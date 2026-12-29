/**
 * reCAPTCHA v3 (pyserver/qhv2/recaptcha.py, docs/recaptcha.md).
 *
 * The site key comes from <meta name="recaptcha-site-key">; without one
 * (keys unset) nothing loads and tokens are empty. Google's script loads
 * once someone starts filling a form, not with the page. Forms with
 * data-recaptcha-action get a fresh token in a hidden recaptcha_token field
 * when they are sent. When there is no token, `error:<reason>` goes in its
 * place: the server refuses it and logs the reason.
 */
interface Grecaptcha {
  ready(callback: () => void): void
  execute(siteKey: string, options: { action: string }): Promise<string>
}

declare global {
  interface Window {
    grecaptcha?: Grecaptcha
  }
}

const SCRIPT = 'https://www.google.com/recaptcha/api.js?render='
const LOAD_TIMEOUT_MS = 8000
let loading: Promise<Grecaptcha | null> | null = null

export function siteKey(): string {
  const meta: HTMLMetaElement | null = document.querySelector('meta[name=recaptcha-site-key]')
  return (meta && meta.content) || ''
}

/** Loads Google's script once; resolves to grecaptcha, or null if blocked. */
export function loadRecaptcha(): Promise<Grecaptcha | null> {
  const key = siteKey()
  if (!key) {
    return Promise.resolve(null)
  }
  if (!loading) {
    loading = new Promise((resolve) => {
      const script = document.createElement('script')
      script.src = SCRIPT + encodeURIComponent(key)
      script.async = true
      script.addEventListener('load', () => {
        const grecaptcha = window.grecaptcha
        if (grecaptcha) {
          grecaptcha.ready(() => resolve(grecaptcha))
        } else {
          resolve(null)
        }
      })
      script.addEventListener('error', () => {
        loading = null
        resolve(null)
      })
      document.head.appendChild(script)
    })
  }
  return loading
}

/** A token for |action|, '' without a key, or `error:<reason>` (script blocked, wrong key, Google down). */
export async function recaptchaToken(action: string): Promise<string> {
  const key = siteKey()
  if (!key) {
    return ''
  }
  const why = (reason: string): string => {
    console.warn(`reCAPTCHA: no token for ${action} (${reason})`)
    return `error:${reason}`
  }
  let step = 'loading the script'
  // One deadline for loading and executing: execute() can stall (Google's
  // frame blocked or slow), and the form must still go out.
  const token = (async (): Promise<string> => {
    const grecaptcha = await loadRecaptcha()
    if (!grecaptcha) {
      return why('script not loaded: blocked in the browser, or the key is not a v3 key')
    }
    step = 'getting a token'
    return (await grecaptcha.execute(key, { action })) || why('Google gave an empty token')
  })().catch((error: unknown) => why(`Google: ${(error instanceof Error && error.message) || error || 'unknown error'}`))
  let timer = 0
  const timeout = new Promise<string>((resolve) => {
    timer = window.setTimeout(() => resolve(why(`timeout while ${step}`)), LOAD_TIMEOUT_MS)
  })
  return Promise.race([token, timeout]).finally(() => window.clearTimeout(timer))
}

/** Starts loading Google's script when a field inside |root| gets focus. */
export function preloadOnFocus(root: HTMLElement): void {
  if (!siteKey()) {
    return
  }
  const preload = (): void => {
    root.removeEventListener('focusin', preload)
    loadRecaptcha()
  }
  root.addEventListener('focusin', preload)
}

/** Forms with data-recaptcha-action send a token along. */
export function protectForms(): void {
  if (!siteKey()) {
    return
  }
  document.querySelectorAll<HTMLFormElement>('form[data-recaptcha-action]').forEach((form) => {
    preloadOnFocus(form)
    let sending = false
    form.addEventListener('submit', async (event: Event) => {
      event.preventDefault()
      if (sending) {
        return
      }
      sending = true
      let field: HTMLInputElement | null = form.querySelector('input[name=recaptcha_token]')
      if (!field) {
        field = document.createElement('input')
        field.type = 'hidden'
        field.name = 'recaptcha_token'
        form.appendChild(field)
      }
      field.value = await recaptchaToken(form.dataset.recaptchaAction || '')
      HTMLFormElement.prototype.submit.call(form)
    })
  })
}
