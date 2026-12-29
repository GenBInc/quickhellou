/**
 * reCAPTCHA v3 (pyserver/common/recaptcha.py, docs/recaptcha.md).
 *
 * The site key comes from <meta name="recaptcha-site-key"> or a
 * data-recaptcha-site-key attribute; without one (keys unset) nothing loads
 * and tokens are empty. Google's script loads once someone starts filling a
 * form, not with the page. Forms with data-recaptcha-action get a fresh
 * token in a hidden recaptcha_token field when they are sent. When there is
 * no token, `error:<reason>` goes in its place: the server refuses it and
 * logs the reason.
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

/** A token for |action|, '' without a key, or `error:<reason>` (script blocked, wrong key, Google down). */
export const recaptchaToken = async (action) => {
  const key = siteKey()
  if (!key) {
    return ''
  }
  const why = (reason) => {
    console.warn(`reCAPTCHA: no token for ${action} (${reason})`)
    return `error:${reason}`
  }
  let step = 'loading the script'
  // One deadline for loading and executing: execute() can stall (Google's
  // frame blocked or slow), and the form must still go out.
  const token = (async () => {
    const grecaptcha = await loadRecaptcha()
    if (!grecaptcha) {
      return why('script not loaded: blocked in the browser, or the key is not a v3 key')
    }
    step = 'getting a token'
    return (await grecaptcha.execute(key, { action })) || why('Google gave an empty token')
  })().catch((error) => why(`Google: ${(error && error.message) || error || 'unknown error'}`))
  let timer = 0
  const timeout = new Promise((resolve) => {
    timer = window.setTimeout(() => resolve(why(`timeout while ${step}`)), LOAD_TIMEOUT_MS)
  })
  return Promise.race([token, timeout]).finally(() => window.clearTimeout(timer))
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
