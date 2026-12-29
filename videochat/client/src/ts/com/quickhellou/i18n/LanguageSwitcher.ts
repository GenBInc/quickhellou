import { currentLanguage, Language, LANGUAGES, setLanguage } from './I18n'

/**
 * Binds every `<select class="language-switcher">` of the page (the footers):
 * fills it with the languages, selects the current one and switches on change.
 */
export class LanguageSwitcher {
  /** Asked before switching (the page reloads): false keeps the language. */
  private static guard: (() => boolean) | null = null

  public static setGuard(guard: (() => boolean) | null): void {
    LanguageSwitcher.guard = guard
  }

  public static init(): void {
    const selects: NodeListOf<HTMLSelectElement> = document.querySelectorAll('select.language-switcher')
    for (let index = 0; index < selects.length; index++) {
      LanguageSwitcher.bind(selects[index])
    }
  }

  public static bind(select: HTMLSelectElement): void {
    if (select.getAttribute('data-bound') !== null) {
      return
    }
    select.setAttribute('data-bound', '')
    if (select.options.length === 0) {
      LANGUAGES.forEach((language) => {
        const option: HTMLOptionElement = document.createElement('option')
        option.value = language.code
        option.textContent = language.name
        option.lang = language.code
        select.appendChild(option)
      })
    }
    select.value = currentLanguage()
    select.addEventListener('change', (): void => {
      if (select.value === currentLanguage()) {
        return
      }
      if (LanguageSwitcher.guard && !LanguageSwitcher.guard()) {
        select.value = currentLanguage()
        return
      }
      setLanguage(select.value as Language)
    })
  }
}
