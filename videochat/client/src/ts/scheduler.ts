/**
 * Setup future talk page (templates/scheduler.html, views/scheduler.py). The
 * form works without this script; it adds the browser's time zone, so the
 * server reads the time as the sender meant it, and the earliest time.
 */
import { LanguageSwitcher } from './com/quickhellou/i18n/LanguageSwitcher'
import { protectForms } from './com/quickhellou/Recaptcha'

const pad = (n: number): string => (n < 10 ? '0' : '') + n

const localInputValue = (date: Date): string =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
  `T${pad(date.getHours())}:${pad(date.getMinutes())}`

const init = (): void => {
  LanguageSwitcher.init()
  protectForms()
  const form: HTMLFormElement | null = document.querySelector('.schedule__form')
  if (!form) {
    return
  }
  let zone: string = ''
  try {
    zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  } catch (error) {
    zone = ''
  }
  const tz: HTMLInputElement | null = form.querySelector('input[name=tz]')
  if (zone && tz && !tz.value) {
    tz.value = zone
    const hint: HTMLElement | null = form.querySelector('[data-tz]')
    if (hint) {
      hint.textContent = zone
    }
  }
  const start: HTMLInputElement | null = form.querySelector('input[name=start]')
  if (start) {
    start.min = localInputValue(new Date())
    if (!start.value) {
      // The next full hour: a sensible start that is never in the past.
      const next: Date = new Date()
      next.setHours(next.getHours() + 1, 0, 0, 0)
      start.value = localInputValue(next)
    }
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init)
} else {
  init()
}
