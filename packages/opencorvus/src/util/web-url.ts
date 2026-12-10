export function isHttpWebpageUrl(input: string): boolean {
  if (!input || input.trim() !== input || /[\u0000-\u001f\u007f]/.test(input)) return false
  try {
    const parsed = new URL(input)
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.length > 0
  } catch {
    return false
  }
}
