const OPENCORVUS_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*opencorvus\.ai$/
const TAURI_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"])

let allowedOrigins: readonly string[] = []

export function configureCorsOrigins(input: readonly string[] = []) {
  allowedOrigins = [...input]
}

function parseHttpOrigin(input: string): URL | undefined {
  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    return undefined
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
  if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) return undefined
  if (parsed.origin !== input) return undefined
  return parsed
}

export function isDesktopOrigin(input: string | undefined) {
  return input !== undefined && TAURI_ORIGINS.has(input)
}

export function isAllowedCorsOrigin(input: string | undefined) {
  if (!input) return true
  const parsed = parseHttpOrigin(input)
  if (
    parsed &&
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]")
  ) {
    return true
  }
  if (isDesktopOrigin(input)) return true
  if (OPENCORVUS_ORIGIN.test(input)) return true
  return allowedOrigins.includes(input)
}

export function isAllowedRequestOrigin(input: string | undefined, host: string | undefined) {
  if (!input) return true
  if (host && sameHost(input, host)) return true
  return isAllowedCorsOrigin(input)
}

function sameHost(origin: string, host: string) {
  const parsed = parseHttpOrigin(origin)
  if (!parsed) return false
  const normalizedHost = host.trim().toLowerCase()
  if (!normalizedHost) return false
  if (parsed.host === normalizedHost) return true
  const defaultPort = parsed.protocol === "https:" ? ":443" : ":80"
  return parsed.port === "" && `${parsed.host}${defaultPort}` === normalizedHost
}
