import { canonicalBrowserPreviewUrl, previewLocalAuthority } from "./url-identity"
import { isLoopbackBrowserPreviewUrl } from "./liveness"

const LOCAL_URL_TOKEN = new RegExp(
  String.raw`(?:^|[\s(<"'=])((?:https?://)?${previewLocalAuthority.source}(?!\d)(?:[/?#][^\s<>"'\x60]*)?)`,
  "gi",
)
const ANSI_ESCAPE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~])/g
const MAX_PREVIEW_OUTPUT_SCAN_CHARS = 65_536
const MAX_EXTRACTED_PREVIEW_URLS = 16

export function extractBrowserPreviewUrlsFromText(text: string): string[] {
  const clean = text.replace(ANSI_ESCAPE, "")
  const scan = clean.length > MAX_PREVIEW_OUTPUT_SCAN_CHARS ? clean.slice(-MAX_PREVIEW_OUTPUT_SCAN_CHARS) : clean
  const urls: string[] = []
  const seen = new Set<string>()
  for (const match of scan.matchAll(LOCAL_URL_TOKEN)) {
    const normalized = canonicalBrowserPreviewUrl(trimUrlToken(match[1]))
    if (!normalized) continue
    if (!isLoopbackBrowserPreviewUrl(normalized)) continue
    if (seen.has(normalized)) continue
    seen.add(normalized)
    urls.push(normalized)
    if (urls.length >= MAX_EXTRACTED_PREVIEW_URLS) break
  }
  return urls
}

function trimUrlToken(token: string): string {
  const surplus = { ")": 0, "]": 0, "}": 0 }
  for (const ch of token) {
    if (ch === "(") surplus[")"]--
    else if (ch === "[") surplus["]"]--
    else if (ch === "{") surplus["}"]--
    else if (ch === ")" || ch === "]" || ch === "}") surplus[ch]++
  }
  let end = token.length
  while (end) {
    const last = token[end - 1]
    if (last === ")" || last === "]" || last === "}") {
      if (surplus[last] <= 0) break
      surplus[last]--
    } else if (last !== "," && last !== "." && last !== ";") break
    end--
  }
  return token.slice(0, end)
}
