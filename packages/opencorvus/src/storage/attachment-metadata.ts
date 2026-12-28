import crypto from "node:crypto"
import path from "node:path"
import { attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { parseValidMimeType } from "./attachment-names"
import type { AttachmentStore } from "./attachment-store"

let cachedDatabasePathRaw: string | undefined
let cachedDatabaseNamespace: string | undefined

export function attachmentNamespace(raw: string): string {
  if (raw === cachedDatabasePathRaw && cachedDatabaseNamespace !== undefined) {
    return cachedDatabaseNamespace
  }
  const databasePath = path.resolve(raw)
  const pathIdentity = process.platform === "win32" ? databasePath.toLowerCase() : databasePath
  const databaseNamespace = crypto.createHash("sha256").update(pathIdentity).digest("hex")
  cachedDatabasePathRaw = raw
  cachedDatabaseNamespace = databaseNamespace
  return databaseNamespace
}

export function attachmentStorageDir(projectDir: string, databasePath: string): string {
  return path.join(ProjectRuntimePaths.attachmentBlobRoot(projectDir), attachmentNamespace(databasePath))
}

export function metadataPath(abs: string): string {
  return `${abs}.metadata.json`
}

export function parseReferenceMetadata(text: string, input: { projectID: string; name: string }): AttachmentStore.Reference {
  const malformed = `AttachmentStore.readReference: malformed metadata for ${input.projectID}/${input.name}`
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (cause) {
    throw new Error(malformed, { cause })
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(malformed)
  }
  const record = value as Record<string, unknown>
  const sha = typeof record.sha === "string" ? record.sha : ""
  const url = typeof record.url === "string" ? record.url : ""
  const mime = typeof record.mime === "string" ? record.mime : ""
  const size = typeof record.size === "number" ? record.size : Number.NaN
  const filename = typeof record.filename === "string" ? record.filename : undefined
  const located = attachmentNameFromUrl(url)
  if (
    !/^[0-9a-f]{64}$/.test(sha) ||
    !input.name.startsWith(`${sha}.`) ||
    !mime ||
    !parseValidMimeType(mime) ||
    !Number.isFinite(size) ||
    size < 0 ||
    located?.projectID !== input.projectID ||
    located.name !== input.name
  ) {
    throw new Error(`AttachmentStore.readReference: metadata does not match ${input.projectID}/${input.name}`)
  }
  return {
    sha,
    url,
    mime,
    size,
    ...(filename ? { filename } : {}),
  }
}
