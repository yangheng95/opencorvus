/**
 * Format an HTTP `Content-Disposition` header using RFC 5987 UTF-8 percent-encoding
 * so Unicode filenames (Chinese, symbols, emoji) never trigger header validation errors.
 */
export function formatContentDisposition(disposition: "inline" | "attachment", filename: string): string {
  const encoded = encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `${disposition}; filename*=UTF-8''${encoded}`
}
