let serverUrl: URL | undefined

export function tryServerUrl(): URL | undefined {
  return serverUrl
}

export function requireServerUrl(): URL {
  if (!serverUrl) throw new Error("Server.url() called before serve() — server not started")
  return serverUrl
}

export function setServerUrl(url: URL | undefined): void {
  serverUrl = url
}

export function clearServerUrl(expected?: URL): void {
  if (!expected || serverUrl === expected) serverUrl = undefined
}
