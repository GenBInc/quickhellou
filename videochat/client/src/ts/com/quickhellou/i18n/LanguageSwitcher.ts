import { currentLanguage, Language, LANGUAGES, setLanguage } from './I18n'

/**
 * Binds every `<select class="language-switcher">` of the page (the footers):
 * fills it with the languages, selects the current one and switches on change.
 * Footer selects are shown as a small menu of our own (the system's list
 * can't be styled in most browsers); the select stays, hidden, and the menu
 * picks through it. The call's Settings dialog keeps its plain select.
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
    if (!select.classList.contains('device-settings__select')) {
      LanguageSwitcher.enhance(select)
    }
  }

  private static enhance(select: HTMLSelectElement): void {
    const menu: HTMLDivElement = document.createElement('div')
    menu.className = 'lang-menu'
    Array.prototype.slice.call(select.classList).forEach((name: string) => {
      if (name !== 'language-switcher') {
        menu.classList.add(name)
      }
    })

    const button: HTMLButtonElement = document.createElement('button')
    button.type = 'button'
    button.className = 'lang-menu__button'
    button.setAttribute('aria-haspopup', 'listbox')
    button.setAttribute('aria-expanded', 'false')
    button.setAttribute('aria-label', select.getAttribute('aria-label') || 'Language')
    const label: HTMLSpanElement = document.createElement('span')
    label.className = 'lang-menu__label'
    const chevron: HTMLSpanElement = document.createElement('span')
    chevron.className = 'lang-menu__chevron'
    chevron.setAttribute('aria-hidden', 'true')
    button.append(label, chevron)

    const list: HTMLUListElement = document.createElement('ul')
    list.className = 'lang-menu__list'
    list.setAttribute('role', 'listbox')
    list.setAttribute('aria-label', button.getAttribute('aria-label') || '')
    list.hidden = true
    const items: HTMLLIElement[] = Array.prototype.map.call(select.options, (option: HTMLOptionElement) => {
      const item: HTMLLIElement = document.createElement('li')
      item.className = 'lang-menu__option'
      item.setAttribute('role', 'option')
      item.tabIndex = -1
      item.lang = option.value
      item.dataset.value = option.value
      item.textContent = option.textContent
      list.appendChild(item)
      return item
    }) as HTMLLIElement[]

    const sync = (): void => {
      const current: HTMLOptionElement | undefined = select.options[select.selectedIndex]
      label.textContent = current ? current.textContent : ''
      items.forEach((item) => item.setAttribute('aria-selected', String(item.dataset.value === select.value)))
    }
    const isOpen = (): boolean => !list.hidden
    const close = (focusButton: boolean): void => {
      if (!isOpen()) {
        return
      }
      list.hidden = true
      menu.classList.remove('js-open')
      button.setAttribute('aria-expanded', 'false')
      if (focusButton) {
        button.focus()
      }
    }
    const open = (): void => {
      sync()
      list.hidden = false
      menu.classList.add('js-open')
      button.setAttribute('aria-expanded', 'true')
      const selected: HTMLLIElement = items.filter((item) => item.dataset.value === select.value)[0] || items[0]
      if (selected) {
        selected.focus()
      }
    }
    const choose = (value: string): void => {
      close(true)
      if (value !== select.value) {
        select.value = value
        select.dispatchEvent(new Event('change'))
      }
      sync()
    }

    button.addEventListener('click', (): void => (isOpen() ? close(true) : open()))
    button.addEventListener('keydown', (event: KeyboardEvent): void => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        open()
      }
    })
    list.addEventListener('click', (event: MouseEvent): void => {
      const item: HTMLElement | null = (event.target as HTMLElement).closest('.lang-menu__option')
      if (item && item.dataset.value) {
        choose(item.dataset.value)
      }
    })
    list.addEventListener('keydown', (event: KeyboardEvent): void => {
      const index: number = items.indexOf(document.activeElement as HTMLLIElement)
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        const step: number = event.key === 'ArrowDown' ? 1 : -1
        items[(index + step + items.length) % items.length].focus()
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        items[event.key === 'Home' ? 0 : items.length - 1].focus()
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        if (index >= 0) {
          choose(items[index].dataset.value || '')
        }
      } else if (event.key === 'Escape') {
        event.preventDefault()
        close(true)
      } else if (event.key === 'Tab') {
        close(false)
      }
    })
    document.addEventListener('click', (event: MouseEvent): void => {
      if (!menu.contains(event.target as Node)) {
        close(false)
      }
    })

    sync()
    select.hidden = true
    select.tabIndex = -1
    select.parentNode!.insertBefore(menu, select)
    menu.append(button, list, select)
  }
}
