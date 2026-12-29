/**
 * reCAPTCHA v3 (pyserver/common/recaptcha.py, docs/recaptcha.md).
 *
 * The site key comes from <meta name="recaptcha-site-key"> or a
 * data-recaptcha-site-key attribute; without one (keys unset) nothing loads
 * and tokens are empty. Google's script loads once someone starts filling a
 * form, not with the page. Forms with data-recaptcha-action get a fresh
 * token in a hidden recaptcha_token field when they are sent.
 */
const SCRIPT = 'https://www.google.com/recaptcha/api.js?render='
const LOAD_TIMEOUT_MS = 8000
let loading = null

export const siteKey = () => {
  const holder = document.querySelector('[data-recaptcha-site-key]')
  if (holder && holder.dataset.recaptchaSiteKey) {
    return holder.dataset.recaptchaSiteKey
  }
  const meta = document.querySelector('meta[name=recaptcha-site-key]')
  return (meta && meta.content) || ''
}

/** Loads Google's script once; resolves to grecaptcha, or null if blocked. */
export const loadRecaptcha = () => {
  const key = siteKey()
  if (!key) {
    return Promise.resolve(null)
  }
  if (!loading) {
    loading = new Promise((resolve) => {
      const script = document.createElement('script')
      script.src = SCRIPT + encodeURIComponent(key)
      script.async = true
      script.addEventListener('load', () => window.grecaptcha.ready(() => resolve(window.grecaptcha)))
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
export const recaptchaToken = async (action) => {
  const key = siteKey()
  if (!key) {
    return ''
  }
  // One deadline for loading and executing: execute() can stall (Google's
  // frame blocked or slow), and the form must still go out.
  const token = (async () => {
    const grecaptcha = await loadRecaptcha()
    return grecaptcha ? await grecaptcha.execute(key, { action }) : ''
  })().catch(() => '')
  const timeout = new Promise((resolve) => window.setTimeout(() => resolve(''), LOAD_TIMEOUT_MS))
  return Promise.race([token, timeout])
}

/** Starts loading Google's script when a field (not the language switcher) gets focus. */
export const preloadOnFormFocus = () => {
  if (!siteKey()) {
    return
  }
  const preload = (event) => {
    const field = event.target
    if (field.matches && field.matches('input, textarea') && !field.closest('.language-form')) {
      document.removeEventListener('focusin', preload)
      loadRecaptcha()
    }
  }
  document.addEventListener('focusin', preload)
}

/** Forms with data-recaptcha-action send a token along. */
export const protectForms = () => {
  if (!siteKey()) {
    return
  }
  preloadOnFormFocus()
  document.querySelectorAll('form[data-recaptcha-action]').forEach((form) => {
    let sending = false
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      if (sending) {
        return
      }
      sending = true
      let field = form.querySelector('input[name=recaptcha_token]')
      if (!field) {
        field = document.createElement('input')
        field.type = 'hidden'
        field.name = 'recaptcha_token'
        form.appendChild(field)
      }
      field.value = await recaptchaToken(form.dataset.recaptchaAction)
      HTMLFormElement.prototype.submit.call(form)
    })
  })
}
