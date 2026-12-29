import { MDCFloatingLabel } from '@material/floating-label'
import { MDCTextField } from '@material/textfield'
import { MDCRipple } from '@material/ripple'
import { initLanguageForms } from './com/quickhellou/base/LanguageForm'
import { protectForms } from './com/quickhellou/base/Recaptcha'

document.addEventListener('DOMContentLoaded', () => {
  initLanguageForms()
  protectForms()

  initMessages();

  const inputElements = Array.from(document.querySelectorAll('.mdc-text-field'))
  inputElements.forEach((inputElement) => {
    MDCTextField.attachTo(inputElement)
  })

  const labelElements = Array.from(
    document.querySelectorAll('.mdc-floating-label')
  )
  labelElements.forEach((labelElement) => {
    MDCFloatingLabel.attachTo(labelElement)
  })

  const submitButton = document.querySelector('.form__submit')
  if (submitButton) {
    MDCRipple.attachTo(submitButton)
  }

})

const initMessages = () => {
  const ulMessages = document.querySelector('ul.messages')
  if (!!ulMessages) {
    ulMessages.classList.add('js-fade')
  }
}