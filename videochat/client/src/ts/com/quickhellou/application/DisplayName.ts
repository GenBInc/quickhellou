/**
 * The name others see on this user's tile (SFU calls).
 *
 * It comes from the page URL (?name=, e.g. set by the console for its
 * operators) or from what the user typed in an earlier call, kept in this
 * browser only.
 *
 * @export
 * @class DisplayName
 */
export class DisplayName {
  /** Longest name; the server cuts at the same length (views/livekit.py). */
  public static MAX_LENGTH: number = 40
  private static STORAGE_KEY: string = 'qh.displayName'
  private static GUEST_KEY: string = 'qh.guestName.'

  /** The name to join with, '' when there is none. */
  public static get(): string {
    const fromUrl: string = DisplayName.fromUrl()
    if (fromUrl) {
      return fromUrl
    }
    try {
      return DisplayName.clean(window.localStorage.getItem(DisplayName.STORAGE_KEY))
    } catch (e) {
      return '' // storage blocked (private mode, cookies off)
    }
  }

  /** The page link sets the name (?name=), which wins over a typed one. */
  public static hasUrlName(): boolean {
    return !!DisplayName.fromUrl()
  }

  /** Remembers the name for the next calls; returns it cleaned. */
  public static save(name: string): string {
    const cleaned: string = DisplayName.clean(name)
    try {
      if (cleaned) {
        window.localStorage.setItem(DisplayName.STORAGE_KEY, cleaned)
      } else {
        window.localStorage.removeItem(DisplayName.STORAGE_KEY)
      }
    } catch (e) {
      // not kept, used for this call only
    }
    return cleaned
  }

  /**
   * One line of printable text, at most MAX_LENGTH characters, like the
   * server's clean_name().
   */
  public static clean(name: string): string {
    if (!name) {
      return ''
    }
    // Control and invisible formatting characters (e.g. right-to-left
    // overrides) go; any run of whitespace becomes one space.
    const printable: string = String(name)
      .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    return printable.slice(0, DisplayName.MAX_LENGTH).trim()
  }

  /**
   * "Guest 2": the label the server gave this tab in |room| when it joined
   * without a name, so a rejoin keeps it. Kept for this tab only: the next
   * call starts without it.
   */
  public static guestName(room: string): string {
    try {
      return DisplayName.clean(window.sessionStorage.getItem(DisplayName.GUEST_KEY + room))
    } catch (e) {
      return ''
    }
  }

  public static rememberGuestName(room: string, name: string): void {
    try {
      window.sessionStorage.setItem(DisplayName.GUEST_KEY + room, DisplayName.clean(name))
    } catch (e) {
      // this call only
    }
  }

  /**
   * Label for a participant without a name (the server numbers guests; this
   * is for when it could not): stable for everyone in the call.
   */
  public static fallback(identity: string): string {
    const suffix: string = String(identity || '').replace(/[^A-Za-z0-9]/g, '').slice(-4)
    return suffix ? `Guest ${suffix.toUpperCase()}` : 'Guest'
  }

  /** Join query string: the page's own, with the display name added. */
  public static joinQuery(search: string, name: string): string {
    const params: string[] = (search || '')
      .replace(/^\?/, '')
      .split('&')
      .filter((part: string) => part && part.split('=')[0] !== 'name')
    if (name) {
      params.push(`name=${encodeURIComponent(name)}`)
    }
    return params.length ? `?${params.join('&')}` : ''
  }

  private static fromUrl(): string {
    const match: RegExpMatchArray = window.location.search.match(/[?&]name=([^&]*)/)
    if (!match) {
      return ''
    }
    try {
      return DisplayName.clean(decodeURIComponent(match[1].replace(/\+/g, ' ')))
    } catch (e) {
      return ''
    }
  }
}
