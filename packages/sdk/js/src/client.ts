export * from "./gen/types.gen.js"

import { assertWellFormedUnicode } from "@opencorvus-ai/util/text-decoding"
import { encodeBasicAuthHeader } from "@opencorvus-ai/util/base64"
import { DEFAULT_SERVER_URL } from "./defaults.js"
import { createClient } from "./gen/client/client.gen.js"
import { type Config } from "./gen/client/types.gen.js"
import { getUnicodeDirectoryHeader, mergeHeaders } from "./gen/client/utils.gen.js"
import { OpenCorvusClient as GeneratedOpenCorvusClient } from "./gen/sdk.gen.js"
import { isTaskRecordReadRoute, routeAcceptsOptionalProjectDirectory, routeRequiresProjectDirectory } from "./route-policy.js"

export class OpenCorvusClient extends GeneratedOpenCorvusClient {
  /** Resolve a resource through this client's actual transport, including its service prefix. */
  resourceUrl(path: string): string {
    const url = new URL(this.client.buildUrl({ url: path }))
    url.username = ""
    url.password = ""
    return url.href
  }
}

export type OpenCorvusClientConfig = Config & {
  /** Project path on the server, transmitted exactly regardless of the client's operating system. */
  directory?: string
  username?: string
  password?: string
}

function headerBag(headers: Config["headers"]) {
  return mergeHeaders(headers)
}

function withDirectoryQuery(
  request: Request,
  fallbackDirectory: string | undefined,
  route: string,
  headerDirectory?: string,
) {
  const url = new URL(request.url)
  const requiresDirectory = routeRequiresProjectDirectory(route, request.method)
  const isTaskRead = isTaskRecordReadRoute(route, request.method)
  const acceptsOptionalDirectory = routeAcceptsOptionalProjectDirectory(route, request.method)
  if (!requiresDirectory && !acceptsOptionalDirectory) return request
  const existingDirectoryQuery = url.searchParams.get("directory")
  if (existingDirectoryQuery?.trim()) return request
  if (request.headers.get("x-opencorvus-directory")?.trim()) return request
  const explicitHeader = headerDirectory?.trim() ? headerDirectory : undefined
  const directory = explicitHeader ?? (requiresDirectory || isTaskRead ? fallbackDirectory : undefined)
  if (!directory) return request
  assertWellFormedUnicode(directory, "project directory")
  url.searchParams.set("directory", directory)
  return new Request(url, request)
}

function withBlobContentType(request: Request, body: unknown) {
  if (!(body instanceof Blob) || !body.type) return request
  const current = request.headers.get("content-type")?.trim().toLowerCase()
  if (current && current !== "*/*") return request
  request.headers.set("Content-Type", body.type)
  return request
}

export function createOpenCorvusClient(input?: OpenCorvusClientConfig) {
  const { directory, username, password, ...rest } = input ?? {}
  let config: Config = { ...rest, baseUrl: rest.baseUrl ?? DEFAULT_SERVER_URL }

  const fetcher =
    config.fetch ??
    ((async (req: Request & { timeout?: false }) => {
      req.timeout = false
      return fetch(req)
    }) as typeof fetch)
  config = {
    ...config,
    fetch: fetcher,
  }

  if (password) {
    const headers = headerBag(config.headers)
    if (!headers.has("authorization")) {
      headers.set("Authorization", encodeBasicAuthHeader(username ?? "opencorvus", password))
    }
    config = {
      ...config,
      headers,
    }
  }

  const client = createClient(config)
  client.interceptors.request.use((request, options) => withBlobContentType(request, options.body))
  client.interceptors.request.use((request, options) =>
    withDirectoryQuery(request, directory, options.url, getUnicodeDirectoryHeader(options.headers)),
  )
  return new OpenCorvusClient({ client })
}
