export type ServeOpts = {
  hostname?: string
  port?: number
  fetch: (req: Request) => Response | Promise<Response>
}

export type Server = {
  hostname: string
  port: number
  stop: (force?: boolean) => void
}

export type Serve = (opts: ServeOpts) => Server

export function adapt(serve?: Serve) {
  if (serve) return serve
  return (opts: ServeOpts) => Bun.serve(opts) as unknown as Server
}

export function path(raw: string | undefined, defaultPath: string) {
  if (!raw) return defaultPath
  if (raw.startsWith("/")) return raw
  return `/${raw}`
}

export function base(raw: string) {
  return raw.endsWith("/") ? raw.slice(0, -1) : raw
}

export function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal?.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    timer.unref?.()
    signal?.addEventListener("abort", done, { once: true })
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
    const request = fetcher()
      .then(({ token, ttlSeconds }) => {
        const ttl = typeof ttlSeconds === "number" && Number.isFinite(ttlSeconds) ? ttlSeconds : defaultTtlSeconds
        cached = token
        expires = Date.now() + Math.max(60, ttl - 60) * 1000
        return token
      })
      .finally(() => {
        if (pending === request) pending = undefined
      })
    pending = request
    return request
  }
}
