import type { McpUiDownloadFileRequest, McpUiResourceCsp } from "@modelcontextprotocol/ext-apps/app-bridge"

export const MCP_APP_MAX_DOWNLOAD_BYTES = 20 * 1024 * 1024

function cspSource(values: string[] | undefined, fallback: string): string {
  return values?.length ? values.join(" ") : fallback
}

export function mcpAppContentSecurityPolicy(csp: McpUiResourceCsp | undefined): string {
  const resources = csp?.resourceDomains?.length ? ` ${csp.resourceDomains.join(" ")}` : ""
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' blob:${resources}`,
    `style-src 'unsafe-inline'${resources}`,
    `img-src data: blob:${resources}`,
    `font-src data:${resources}`,
    `media-src data: blob:${resources}`,
    `worker-src blob:${resources}`,
    `connect-src ${cspSource(csp?.connectDomains, "'none'")}`,
    `frame-src ${cspSource(csp?.frameDomains, "'none'")}`,
    `base-uri ${cspSource(csp?.baseUriDomains, "'none'")}`,
    "object-src 'none'",
    "form-action 'none'",
  ].join("; ")
}

function bytesFromBase64(value: string): Uint8Array {
  const decoded = atob(value)
  const bytes = new Uint8Array(decoded.length)
  for (let index = 0; index < decoded.length; index++) bytes[index] = decoded.charCodeAt(index)
  return bytes
}

export function mcpAppDownloadBytes(resource: { text?: unknown; blob?: unknown }, remainingBytes: number): Uint8Array {
  let payload: Uint8Array | undefined
  if (typeof resource.text === "string") {
    if (resource.text.length > remainingBytes) {
      throw new McpDownloadLimitError("bytes")
    }
    payload = new TextEncoder().encode(resource.text)
  } else if (typeof resource.blob === "string") {
    if (resource.blob.length > Math.ceil(remainingBytes / 3) * 4 + 4) {
      throw new McpDownloadLimitError("bytes")
    }
    payload = bytesFromBase64(resource.blob)
  }
  if (!payload) throw new Error("MCP App download resource has no text or blob content")
  if (payload.byteLength > remainingBytes) {
    throw new McpDownloadLimitError("bytes")
  }
  return payload
}

export const MCP_APP_MAX_DOWNLOAD_FILES = 20

export class McpDownloadLimitError extends Error {
  constructor(readonly limit: "bytes" | "files") {
    super(limit === "bytes" ? `MCP App download exceeds ${MCP_APP_MAX_DOWNLOAD_BYTES} bytes` : "Invalid download file count")
  }
}

export async function resolveMcpDownloadManifest(
  contents: McpUiDownloadFileRequest["params"]["contents"],
  read: (uri: string) => Promise<readonly { uri: string; mimeType?: string; text?: unknown; blob?: unknown }[]>,
) {
  const files: { name: string; blob: Blob }[] = []
  let remaining = MCP_APP_MAX_DOWNLOAD_BYTES
  if (!contents.length || contents.length > MCP_APP_MAX_DOWNLOAD_FILES) throw new McpDownloadLimitError("files")
  for (const item of contents) {
    const resources = item.type === "resource_link" ? await read(item.uri) : [item.resource]
    if (!resources.length || files.length + resources.length > MCP_APP_MAX_DOWNLOAD_FILES)
      throw new McpDownloadLimitError("files")
    for (const resource of resources) {
      const bytes = mcpAppDownloadBytes(resource, remaining)
      remaining -= bytes.byteLength
      files.push({
        name: item.type === "resource_link" && resources.length === 1 ? item.name : resource.uri,
        blob: new Blob([new Uint8Array(bytes)], { type: resource.mimeType || "application/octet-stream" }),
      })
    }
  }
  return files
}
