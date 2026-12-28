import { tryServerUrl } from "./runtime-url"

const TAURI_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"])
let allowedOrigins = new Set<string>()

// Vite connects directly. For `tauri dev`, opt in with OPENCORVUS_CORS=http://localhost:5173.
// The listener already merges server.cors and repeatable --cors options.
export function configureCorsOrigins(input: readonly string[] = []) {
  const environment = (process.env.OPENCORVUS_CORS ?? "").split(",").map((origin) => origin.trim())
  allowedOrigins = new Set(
    [...input, ...environment].filter((origin) => {
      const url = URL.parse(origin)
      return url && (url.protocol === "http:" || url.protocol === "https:") && url.origin === origin
    }),
  )
}

export function isDesktopOrigin(input: string | undefined) {
  return input !== undefined && TAURI_ORIGINS.has(input)
}

export function isAllowedRequestOrigin(request: Request) {
  const origin = request.headers.get("origin")
  if (origin === null || isDesktopOrigin(origin) || allowedOrigins.has(origin)) return true

  // Bun constructs the URL from Host. Bind both to the listener when serving over the network.
  const url = new URL(request.url)
  if ((url.protocol !== "http:" && url.protocol !== "https:") || origin !== url.origin) return false
  const listener = tryServerUrl()
  if (listener && listener.origin !== origin) return false
  const host = request.headers.get("host")?.toLowerCase()
  if (host === undefined || host === url.host) return true
  const defaultPort = url.protocol === "https:" ? "443" : "80"
  return !url.port && host === `${url.host}:${defaultPort}`
}
