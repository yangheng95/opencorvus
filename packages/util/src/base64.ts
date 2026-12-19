/**
 * Browser-safe base64 encoder for binary payloads. Both the webview and
 * the extension host run on engines (V8 / Chromium) that ship Uint8Array
 * + btoa/atob. We avoid Buffer here so the same module loads cleanly in
 * both runtimes — no node-specific shim.
 */
export function uint8ToBase64(bytes: Uint8Array): string {
  // 8 KiB chunks: V8/Safari/Bun all accept this without "too many
  // arguments to function" (which fired around 65 535 in older
  // engines, 32 768 in some Safari builds — audit-2026-04-29
  // transport F4).
  let bin = ""
  const CHUNK = 0x2000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const sub = bytes.subarray(i, i + CHUNK)
    bin += String.fromCharCode(...sub)
  }
  // btoa is available in webview and in Node 16+.
  return btoa(bin)
}

/** Encode the exact UTF-8 bytes, including an explicitly empty user name. */
export function encodeBasicAuthHeader(username: string, password: string): string {
  return `Basic ${uint8ToBase64(new TextEncoder().encode(`${username}:${password}`))}`
}
