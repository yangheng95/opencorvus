import { webhookPathname } from "@opencorvus-ai/channel-config"

type ServeOpts = {
  hostname?: string
  port?: number
  fetch: (req: Request) => Response | Promise<Response>
}

export type Server = {
  hostname: string | undefined
  port: number | undefined
  stop(force?: boolean): Promise<void>
}

export type Serve = (opts: ServeOpts) => Server

export function adapt(serve?: Serve): Serve {
  if (serve) return serve
  return (opts: ServeOpts) => Bun.serve(opts)
}

export function path(raw: string | undefined, defaultPath: string) {
  if (raw === undefined) return defaultPath
  const pathname = webhookPathname(raw)
  if (pathname === undefined) throw new Error("Invalid webhook pathname")
  return pathname
}

export function base(raw: string) {
  return raw.replace(/\/+$/, "")
}

export function httpWebhookUrl(raw: string): string | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return undefined
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) return undefined
  return parsed.toString()
}

export function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) map.delete(key)
  map.set(key, value)
  while (map.size > maxSize) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

const MAX_TIMER_DELAY_MS = 2_147_483_647

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || !Number.isFinite(ms) || ms <= 0) return Promise.resolve()
  const deadline = Date.now() + ms
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let settled = false
    const done = () => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const arm = () => {
      if (settled || signal?.aborted) {
        done()
        return
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) {
        done()
        return
      }
      timer = setTimeout(arm, Math.min(remaining, MAX_TIMER_DELAY_MS))
      timer.unref?.()
    }
    signal?.addEventListener("abort", done, { once: true })
    arm()
  })
}

export function createSingleFlightTokenCache(
  fetcher: () => Promise<{ token: string; ttlSeconds?: number }>,
  defaultTtlSeconds = 3600,
): () => Promise<string> {
  let cached: string | undefined
  let expires = 0
  let pending: Promise<string> | undefined

  return async () => {
    if (cached && expires > Date.now()) return cached
    if (pending) return pending
    const request = Promise.resolve()
      .then(() => fetcher())
      .then(({ token, ttlSeconds }) => {
        const ttl = typeof ttlSeconds === "number" && Number.isFinite(ttlSeconds) ? ttlSeconds : defaultTtlSeconds
        const safeTtlSeconds = ttl <= 0 ? 0 : ttl > 60 ? ttl - 60 : ttl / 2
        cached = token
        expires = safeTtlSeconds > 0 ? Date.now() + safeTtlSeconds * 1000 : 0
        return token
      })
      .finally(() => {
        if (pending === request) pending = undefined
      })
    pending = request
    return request
  }
}

export function deadline(ms: number, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([timeout, signal]) : timeout
}
