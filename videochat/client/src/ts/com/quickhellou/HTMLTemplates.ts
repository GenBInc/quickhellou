/**
 * Escapes text for use inside HTML element content or a quoted attribute.
 * Chat messages come from other participants, so they must never be
 * inserted as markup.
 */
export function escapeHTML(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
