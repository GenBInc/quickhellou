import { Message } from './messages'
import { de } from './de'
import { es } from './es'
import { pl } from './pl'

/**
 * Translations of the video chat client. English is the source: the English
 * text is the key (`t('Guest {n}', { n: 3 })`), `{name}` placeholders are
 * filled from |vars|. The page's language is the one the server rendered it
 * in (`<html lang>`, from Django's LocaleMiddleware: cookie, then the
 * browser's languages).
 *
 * A new text: add it to messages.ts and to every catalog (pl.ts, de.ts,
 * es.ts); tsc fails on a text missing from a catalog, or one no longer used.
 */
export type Language = 'en' | 'pl' | 'de' | 'es'

export const LANGUAGES: ReadonlyArray<{ code: Language; name: string }> = [
  { code: 'en', name: 'English' },
  { code: 'pl', name: 'Polski' },
  { code: 'de', name: 'Deutsch' },
  { code: 'es', name: 'Español' },
]

const CATALOGS: { [code: string]: { readonly [key: string]: string } } = { pl, de, es }

/** The cookie Django's LocaleMiddleware reads (LANGUAGE_COOKIE_NAME). */
const COOKIE: string = 'django_language'

let active: Language | null = null

export const currentLanguage = (): Language => {
  if (active === null) {
    const lang: string = (document.documentElement.getAttribute('lang') || '').slice(0, 2).toLowerCase()
    active = LANGUAGES.some((language) => language.code === lang) ? (lang as Language) : 'en'
  }
  return active
}

/** The current language's own name ("Polski"). */
export const currentLanguageName = (): string => {
  const code: Language = currentLanguage()
  return LANGUAGES.filter((language) => language.code === code)[0].name
}

export const t = (text: Message, vars?: { [name: string]: string | number }): string => {
  const catalog = CATALOGS[currentLanguage()]
  let result: string = (catalog && catalog[text]) || text
  if (vars) {
    result = result.replace(/\{(\w+)\}/g, (match: string, name: string): string =>
      Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : match
    )
  }
  return result
}

/**
 * A participant's name as this page shows it: the server names people
 * without a name "Guest 2" (in English, the same for everyone in the room).
 */
export const displayName = (name: string): string => {
  const guest: RegExpMatchArray | null = /^Guest (\d+|[0-9A-F]{4})$/.exec(name || '')
  if (guest) {
    return t('Guest {n}', { n: guest[1] })
  }
  return name === 'Guest' ? t('Guest') : name
}

/** Saves |code| for the next pages (the cookie) and reloads this one in it. */
export const setLanguage = (code: Language): void => {
  if (!LANGUAGES.some((language) => language.code === code)) {
    return
  }
  const secure: string = location.protocol === 'https:' ? '; Secure' : ''
  document.cookie = `${COOKIE}=${code}; path=/; max-age=31536000; SameSite=Lax${secure}`
  location.reload()
}
