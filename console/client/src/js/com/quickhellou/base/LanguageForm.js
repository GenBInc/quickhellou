/**
 * Language switcher (templates/language_form.html): picking a language sends
 * the form, so the button is only needed without JavaScript.
 */
export const initLanguageForms = () => {
  document.querySelectorAll('form.language-form').forEach((form) => {
    const select = form.querySelector('select[name=language]')
    const submit = form.querySelector('.language-form__submit')
    if (submit) {
      submit.hidden = true
    }
    if (select) {
      select.addEventListener('change', () => form.submit())
    }
  })
}
