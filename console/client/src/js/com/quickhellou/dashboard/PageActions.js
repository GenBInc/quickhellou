/**
 * Behaviour that templates ask for with data attributes, so that they need
 * no inline scripts or onclick handlers (the Content-Security-Policy blocks
 * those: console/security_headers.py).
 *
 *   data-post-url="/x"     a link or switch that changes data: sent as a POST
 *                          form with the CSRF token (data-confirm asks first)
 *   data-click="#id"       clicks another element (a hidden file input)
 *   data-submit="#id"      submits a form
 *   data-submit-on-change  on an input: submits its form when it changes
 */
const csrfToken = () => (document.querySelector('meta[name=csrf-token]') || {}).content || ''

const postTo = (url) => {
  const form = document.createElement('form')
  form.method = 'post'
  form.action = url
  const token = document.createElement('input')
  token.type = 'hidden'
  token.name = 'csrfmiddlewaretoken'
  token.value = csrfToken()
  form.appendChild(token)
  document.body.appendChild(form)
  form.submit()
}

export function initPageActions() {
  document.addEventListener('click', (event) => {
    const post = event.target.closest('[data-post-url]')
    if (post) {
      event.preventDefault()
      if (post.dataset.confirm && !window.confirm(post.dataset.confirm)) {
        return
      }
      postTo(post.dataset.postUrl)
      return
    }
    const clicker = event.target.closest('[data-click]')
    if (clicker) {
      event.preventDefault()
      const target = document.querySelector(clicker.dataset.click)
      if (target) {
        target.click()
      }
      return
    }
    const submitter = event.target.closest('[data-submit]')
    if (submitter) {
      event.preventDefault()
      const form = document.querySelector(submitter.dataset.submit)
      if (form) {
        form.submit()
      }
    }
  })
  document.addEventListener('change', (event) => {
    const input = event.target.closest('[data-submit-on-change]')
    if (input && input.form) {
      input.form.submit()
    }
  })
}
