import { escapeHTML } from '../HTMLTemplates'

/**
 * Rules and formatting for text chat content: limits, which files show as a
 * picture, sizes and links. Everything here is pure, so it is easy to test.
 *
 * Files come from other participants: only raster image types are ever shown
 * in the page, and everything else is handed out as a download with a
 * neutral type, so a received HTML or SVG file never runs in this origin.
 */
export class ChatContent {
  /** Largest file one person can send (and anyone accepts). */
  public static MAX_FILE_BYTES: number = 25 * 1024 * 1024
  /** Most files waiting to be sent at once. */
  public static MAX_PENDING_FILES: number = 10
  /** Longest text message, in characters. */
  public static MAX_TEXT_LENGTH: number = 5000

  /** Image types shown inline. Not SVG: it can carry script. */
  private static PREVIEW_TYPES: string[] = [
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/avif',
    'image/bmp',
  ]

  /** Whether a file of this type is shown as a picture. */
  public static isPreviewableImage(mimeType: string): boolean {
    return ChatContent.PREVIEW_TYPES.indexOf(String(mimeType || '').toLowerCase()) >= 0
  }

  /**
   * A blob safe to hand to the page: its own type for pictures, a neutral
   * download type for anything else.
   */
  public static safeBlob(parts: BlobPart[], mimeType: string): Blob {
    const type: string = ChatContent.isPreviewableImage(mimeType)
      ? String(mimeType).toLowerCase()
      : 'application/octet-stream'
    return new Blob(parts, { type })
  }

  /** "820 B", "14 KB", "3.4 MB". */
  public static formatBytes(bytes: number): string {
    const value: number = Math.max(0, Number(bytes) || 0)
    if (value < 1024) {
      return `${value} B`
    }
    if (value < 1024 * 1024) {
      return `${Math.round(value / 1024)} KB`
    }
    const mb: number = value / (1024 * 1024)
    return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`
  }

  /** A file name that can be shown and saved: one line, not empty. */
  public static cleanFileName(name: string, fallback: string = 'file'): string {
    const cleaned: string = String(name || '')
      .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
      .replace(/[\\/]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120)
    return cleaned || fallback
  }

  /**
   * Name for a pasted file: screenshots arrive as "image.png", so they get
   * the time instead ("Pasted image 14-05-09.png").
   */
  public static pastedFileName(name: string, mimeType: string, now: Date = new Date()): string {
    if (name && !/^image\.(png|jpe?g|gif|webp|bmp)$/i.test(name)) {
      return ChatContent.cleanFileName(name)
    }
    const pad = (n: number): string => (n < 10 ? '0' : '') + n
    const time: string = `${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
    const extension: string = (String(mimeType || '').split('/')[1] || 'png').replace('jpeg', 'jpg')
    return `Pasted image ${time}.${extension}`
  }

  /** "14:05". */
  public static formatTime(date: Date): string {
    const pad = (n: number): string => (n < 10 ? '0' : '') + n
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  }

  /**
   * Message text as HTML: escaped, with http(s) links made clickable. Line
   * breaks stay as they are (the bubble keeps white space).
   */
  public static toHTML(text: string): string {
    const escaped: string = escapeHTML(text)
    return escaped.replace(
      /https?:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<])+/g,
      (match: string): string => {
        // A sentence's full stop or closing bracket is not part of the link.
        const trimmed: string = match.replace(/[.,;:!?)\]]+$/, '')
        const rest: string = match.slice(trimmed.length)
        return `<a href="${trimmed}" target="_blank" rel="noopener noreferrer">${trimmed}</a>${rest}`
      }
    )
  }
}
