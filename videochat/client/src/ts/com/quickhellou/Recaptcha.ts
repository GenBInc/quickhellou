/**
 * reCAPTCHA v3 (pyserver/qhv2/recaptcha.py, docs/recaptcha.md).
 *
 * The site key comes from <meta name="recaptcha-site-key">; without one
 * (keys unset) nothing loads and tokens are empty. Google's script loads
 * once someone starts filling a form, not with the page. Forms with
 * data-recaptcha-action get a fresh token in a hidden recaptcha_token field
 * when they are sent.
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

/** A token for |action|, or '' (no key, script blocked, Google down). */
export async function recaptchaToken(action: string): Promise<string> {
  const key = siteKey()
  if (!key) {
    return ''
  }
  // One deadline for loading and executing: execute() can stall (Google's
  // frame blocked or slow), and the form must still go out.
  const token = (async (): Promise<string> => {
    const grecaptcha = await loadRecaptcha()
    return grecaptcha ? await grecaptcha.execute(key, { action }) : ''
  })().catch(() => '')
  const timeout = new Promise<string>((resolve) => window.setTimeout(() => resolve(''), LOAD_TIMEOUT_MS))
  return Promise.race([token, timeout])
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
