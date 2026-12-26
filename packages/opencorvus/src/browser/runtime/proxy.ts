export type BrowserProxyConfig = {
  server: string
  bypass?: string
  username?: string
  password?: string
}

export function resolveBrowserProxyLaunchArgs(input?: { env?: NodeJS.ProcessEnv; proxyServer?: string }): string[] {
  const env = input?.env ?? process.env
  const proxy = resolveBrowserProxyConfig({ env, proxyServer: input?.proxyServer })
  if (!proxy) return []

  const args = [`--proxy-server=${proxy.server}`]
  const bypassList = resolveBrowserProxyBypassList(env)
  if (bypassList) args.push(`--proxy-bypass-list=${bypassList}`)
  return args
}

export function resolveBrowserProxyConfig(input?: {
  env?: NodeJS.ProcessEnv
  proxyServer?: string
}): BrowserProxyConfig | undefined {
  const env = input?.env ?? process.env
  const normalized = normalizeProxyServer(input?.proxyServer ?? resolveBrowserProxyServer(env))
  if (!normalized) return undefined
  const parsed = new URL(normalized)
  const proxy: BrowserProxyConfig = {
    server: `${parsed.protocol}//${parsed.host}`,
  }
  const username = decodeUrlCredential(parsed.username)
  const password = decodeUrlCredential(parsed.password)
  if (username) proxy.username = username
  if (password) proxy.password = password
  const bypass = resolveBrowserContextProxyBypassList(env)
  if (bypass) proxy.bypass = bypass
  return proxy
}

export function resolveBrowserProxyServer(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return firstNonBlank([
    env.HTTPS_PROXY,
    env.https_proxy,
    env.HTTP_PROXY,
    env.http_proxy,
    env.ALL_PROXY,
    env.all_proxy,
  ])
}

export function resolveBrowserProxyBypassList(env: NodeJS.ProcessEnv = process.env): string {
  return resolveNoProxyTokens(env).join(";")
}

export function resolveBrowserContextProxyBypassList(env: NodeJS.ProcessEnv = process.env): string {
  return resolveNoProxyTokens(env).join(",")
}

function normalizeProxyServer(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  if (!trimmed) return undefined
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

function resolveNoProxyTokens(env: NodeJS.ProcessEnv): string[] {
  const noProxy = firstNonBlank([env.NO_PROXY, env.no_proxy])
  return noProxy
    ? noProxy
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    : ["localhost", "127.0.0.1", "::1", "*.local"]
}

function decodeUrlCredential(value: string): string | undefined {
  if (!value) return undefined
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function firstNonBlank(values: readonly (string | undefined)[]): string | undefined {
  for (const value of values) {
    const trimmed = value?.trim()
    if (trimmed) return trimmed
  }
  return undefined
}
