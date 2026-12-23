/**
 * Remembers, for one page load, that this browser tab has just started a room
 * from the home page: its call page then joins at once and shows the
 * invitation overlay, with no "Join" step. The mark is kept in sessionStorage
 * (this tab only), not in the URL, so a link copied from the address bar still
 * asks the people it is sent to to confirm.
 */
export class StartedRoom {
  private static KEY: string = 'qh-started-room'

  /** Marks the room this tab is about to open. */
  public static mark(roomId: string): void {
    try {
      window.sessionStorage.setItem(StartedRoom.KEY, roomId)
    } catch (e) {
      // Storage off (privacy mode): the call page asks to join, as before.
    }
  }

  /** Whether this tab started the room; the mark counts once (not on reload). */
  public static consume(roomId: string): boolean {
    try {
      const started: string | null = window.sessionStorage.getItem(StartedRoom.KEY)
      window.sessionStorage.removeItem(StartedRoom.KEY)
      return started !== null && started === roomId
    } catch (e) {
      return false
    }
  }
}
