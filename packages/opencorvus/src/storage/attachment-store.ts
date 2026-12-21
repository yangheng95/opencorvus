import crypto, { randomUUID } from "node:crypto"
import {
  CROSS_PROCESS_LOCK_RETRY,
  SHARED_JSON_FACT_QUEUE_TIMEOUT_MS,
  withProcessLock,
} from "@/util/process-lock"
import fs from "node:fs/promises"
import { setImmediate } from "node:timers/promises"
import path from "node:path"
import { Filesystem } from "@/util/filesystem"
import { createPreparedImageCache } from "@/util/prepared-image-cache"
import {
  DIRECTORY_REFERENCE_MIME,
  ATTACHMENT_IMAGE_DISPLAY_VARIANT,
  ATTACHMENT_IMAGE_PREVIEW_VARIANT as SHARED_ATTACHMENT_IMAGE_PREVIEW_VARIANT,
  SCREENSHOT_BROWSER_THUMBNAIL_VARIANT as SHARED_SCREENSHOT_BROWSER_THUMBNAIL_VARIANT,
} from "@opencorvus-ai/transport-protocol"
import { Project } from "@/project/project"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Database, eq, sql } from "@/storage/db"
import { recordedAttachmentWrites } from "@/session/tool-attachment-facts"
import { InteractiveArtifactTable, MessageTable, PartTable, SessionTable, ToolPartOutcomeTable, ToolPartRequestTable } from "@/session/session.sql"
import {
  EngineArtifactTable,
  EngineArtifactVersionTable,
  EngineChannelBindingTable,
  EngineInteractionRequestTable,
  EngineInteractionOutcomeTable,
  EngineProgressSnapshotTable,
  EngineTaskTable,
} from "@/engine/engine.sql"
import { DecisionLogTable } from "@/decision-log/schema"
import { Log } from "@/util/log"
import { requireRuntimePackage } from "@/runtime/package-require"
import { withKeyedLock } from "@/util/lock"
import { interactionRowsInTransaction, projectInteractionRowInTransaction } from "@/engine/store"
import { ATTACHMENT_ROUTE_PREFIX, ATTACHMENT_WRITE_URL_PATTERN, attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { ConversationHistory } from "@/memory/conversation-history"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")

// Map MIME types to the canonical file extension used when we lay attachments
// down inside a project's .opencorvus/.r/project/attachments store. The list only
// covers MIME types that a provider might send back as multimodal content.
// Anything not in this table uses the filename's own extension, and
// only if that is also missing do we store a raw ".bin" (explicit enough that
// a human or tool can still inspect the file).
const MIME_EXT: Record<string, string> = {
  [DIRECTORY_REFERENCE_MIME]: "directory.json",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  // PPTX means PowerPoint Open XML Presentation.
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  // DOCX means Word Open XML Document.
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  // XLSX means Excel Open XML Spreadsheet.
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "application/json": "json",
  "application/vnd.opencorvus.work-artifact-validation-receipt+json": "work-artifact-receipt.json",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/webm": "weba",
  "audio/ogg": "oga",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
}

const SAFE_EXTENSION = "[a-z0-9][a-z0-9_-]{0,15}"
const SAFE_EXTENSION_RE = new RegExp(`^${SAFE_EXTENSION}$`)

function mediaTypeOf(mime: string): string {
  return (mime || "").split(";", 1)[0]!.trim().toLowerCase()
}

// Reverse of MIME_EXT — built once at module load so writeFromPath can infer
// MIME from a tool-produced PNG path without callers spelling out the MIME
// string at every call site. Unknown extensions throw at write time (rule 1:
// no silent application/octet-stream fallback for content the LLM is meant
// to look at).
const EXT_TO_MIME: Record<string, string> = (() => {
  const out: Record<string, string> = {}
  for (const [mime, ext] of Object.entries(MIME_EXT)) {
    // First-write wins so canonical jpg → image/jpeg (not the duplicate
    // jpg-only entry, if one were added later).
    if (!(ext in out)) out[ext] = mime
  }
  return out
})()

function mimeFromPath(absPath: string): string {
  const ext = path.extname(absPath).replace(/^\./, "").toLowerCase()
  const mime = EXT_TO_MIME[ext]
  if (!mime) {
    throw new Error(
      `AttachmentStore.writeFromPath: unsupported extension '.${ext}' at ${absPath} — pass an explicit mime`,
    )
  }
  return mime
}

let cachedDatabasePathRaw: string | undefined
let cachedDatabaseNamespace: string | undefined

function currentDatabaseNamespace(): string {
  const raw = Database.Path()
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

function storageDir(projectDir: string): string {
  return path.join(ProjectRuntimePaths.attachmentBlobRoot(projectDir), currentDatabaseNamespace())
}

const log = Log.create({ service: "attachment-store" })
const publicationLocks = new Map<string, Promise<unknown>>()

async function withAttachmentPairLock<T>(abs: string, operation: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  return withKeyedLock(
    publicationLocks,
    abs,
    () => withProcessLock(abs, { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY, signal }, operation),
    SHARED_JSON_FACT_QUEUE_TIMEOUT_MS,
    signal,
  )
}

export namespace AttachmentStore {
  function extensionFor(mime: string, filename?: string): string {
    if (filename) {
      const raw = path.extname(filename).replace(/^\./, "").toLowerCase()
      if (SAFE_EXTENSION_RE.test(raw)) return raw
    }
    return MIME_EXT[mediaTypeOf(mime)] ?? "bin"
  }

  function verifyContent(reference: Reference, size: number, sha: string) {
    if (size !== reference.size) throw new Error(`attachment blob does not match canonical metadata: ${reference.url}`)
    if (sha !== reference.sha) throw new Error(`attachment blob digest does not match canonical metadata: ${reference.url}`)
  }

  const CONTENT_CHUNK_BYTES = 256 * 1024

  class PreparedContent {
    readonly #sha: string
    constructor(readonly bytes: Buffer, hash = crypto.createHash("sha256").update(bytes)) {
      this.#sha = hash.digest("hex")
      Object.freeze(this)
    }
    get sha() {
      return this.#sha
    }
  }

  /** The caller transfers a freshly read buffer for read-only use through
   * publication. Project, media and occurrence names remain caller-specific. */
  export async function prepareContent(bytes: Buffer, original?: Reference, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const hash = crypto.createHash("sha256")
    // Keep one ordered digest. Yield between slices so other projects can
    // process input and cancellation before another large decode starts.
    for (let start = 0; start < bytes.length; start += CONTENT_CHUNK_BYTES) {
      if (start) {
        await setImmediate()
        signal?.throwIfAborted()
      }
      hash.update(bytes.subarray(start, start + CONTENT_CHUNK_BYTES))
    }
    const content = new PreparedContent(bytes, hash)
    if (original) verifyContent(original, bytes.byteLength, content.sha)
    return content
  }

  /** Calculate the canonical identity without publishing any bytes. */
  export function describe(projectID: string, data: Buffer | PreparedContent, mime: string, displayName?: string | { generatedStem: string }) {
    const { sha, bytes } = data instanceof PreparedContent ? data : new PreparedContent(data)
    const ext = extensionFor(mime, typeof displayName === "string" ? displayName : undefined)
    const filename = typeof displayName === "object"
      ? contentAddressedDisplayFilename(`${displayName.generatedStem}.${ext}`, sha)
      : displayName
    const name = `${sha}.${ext}`
    return { name, reference: { sha, url: `${ROUTE_PREFIX}/${projectID}/${name}`, mime, size: bytes.byteLength, filename } }
  }

  export const ROUTE_PREFIX = ATTACHMENT_ROUTE_PREFIX
  export const MAX_LOCAL_FILE_ATTACHMENT_BYTES = 50 * 1024 * 1024
  export const SCREENSHOT_BROWSER_THUMBNAIL_VARIANT = SHARED_SCREENSHOT_BROWSER_THUMBNAIL_VARIANT
  export const IMAGE_PREVIEW_VARIANT = SHARED_ATTACHMENT_IMAGE_PREVIEW_VARIANT
  const IMAGE_RENDITION_MIME = "image/webp"
  const IMAGE_RENDITION_PROFILES = {
    [SCREENSHOT_BROWSER_THUMBNAIL_VARIANT]: { width: 360, height: 240, webp: { quality: 78, effort: 4 } },
    [IMAGE_PREVIEW_VARIANT]: { width: 4096, height: 4096, webp: { lossless: true, effort: 4 } },
  } as const
  export type ImageRenditionVariant = keyof typeof IMAGE_RENDITION_PROFILES
  export const ImageRenditionError = NamedError.create(
    "AttachmentImageRenditionError",
    z.object({
      url: z.string(),
      variant: z.enum(Object.keys(IMAGE_RENDITION_PROFILES) as ImageRenditionVariant[]),
      message: z.string(),
    }),
  )

  export const MediaTypeConflictError = NamedError.create(
    "AttachmentMediaTypeConflictError",
    z.object({
      url: z.string(),
      publishedMime: z.string(),
      requestedMime: z.string(),
      message: z.string(),
    }),
  )

  export const TestHooks: {
    afterVerifiedBlobStat?: (input: { projectID: string; name: string; abs: string }) => void | Promise<void>
  } = {}

  export type Reference = {
    sha: string
    url: string
    mime: string
    size: number
    filename?: string
    /** Optional caller-owned annotation; the byte store never derives domain semantics. */
    intent?: string
    /** Optional caller-owned provenance annotation. */
    source?: string
  }

  /**
   * Fail closed when durable JSON/text facts still name a Project occurrence.
   * This is the same retain-surface authority used by attachment garbage
   * collection; Project repair does not maintain a parallel column registry.
   */
  export function hasProjectIdentityReference(projectID: string): boolean {
    return collectReferencedShas().has(projectID)
  }

  function metadataPath(abs: string): string {
    return `${abs}.metadata.json`
  }

  export type PublicationResidue = {
    path: string
    exists: boolean | null
  }

  export class PublicationError extends AggregateError {
    override readonly name = "AttachmentStorePublicationError"

    constructor(
      cause: unknown,
      cleanupFailures: unknown[],
      public readonly residue: PublicationResidue[],
    ) {
      super([cause, ...cleanupFailures], "Attachment publication failed and cleanup left observable residue", {
        cause,
      })
    }
  }

  export type SweepDeletionOutcome =
    | { status: "deleted"; blob: string; metadata: string; bytesFreed: number; blobWasAbsent: boolean }
    | { status: "retry"; blob: string; metadata: string; code: "EBUSY" | "EPERM" }
    | { status: "failed"; blob: string; metadata: string; phase: "blob" | "metadata"; error: string }

  async function inspectResidue(targets: string[]): Promise<PublicationResidue[]> {
    return await Promise.all(
      targets.map(async (target) => {
        try {
          await fs.lstat(target)
          return { path: target, exists: true }
        } catch (error) {
          if (hasNodeErrorCode(error, "ENOENT")) return { path: target, exists: false }
          return { path: target, exists: null }
        }
      }),
    )
  }

  async function cleanupPublication(targets: string[], cause: unknown): Promise<never> {
    const failures: unknown[] = []
    for (const target of targets) {
      try {
        await fs.rm(target, { force: true })
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length > 0) {
      throw new PublicationError(cause, failures, await inspectResidue(targets))
    }
    throw cause
  }

  async function deleteAttachmentPair(input: {
    blob: string
    metadata: string
    bytes: number
    staging: boolean
  }): Promise<SweepDeletionOutcome> {
    let blobWasAbsent = false
    try {
      await fs.unlink(input.blob)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === "EBUSY" || code === "EPERM") {
        return { status: "retry", blob: input.blob, metadata: input.metadata, code }
      }
      if (code === "ENOENT") {
        blobWasAbsent = true
      } else {
        return {
          status: "failed",
          blob: input.blob,
          metadata: input.metadata,
          phase: "blob",
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }
    try {
      // Hidden staging files are enumerated and aged independently, including metadata-only remnants.
      if (!input.staging) await fs.unlink(input.metadata)
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        return {
          status: "failed",
          blob: input.blob,
          metadata: input.metadata,
          phase: "metadata",
          error: error instanceof Error ? error.message : String(error),
        }
      }
    }
    return {
      status: "deleted",
      blob: input.blob,
      metadata: input.metadata,
      bytesFreed: blobWasAbsent ? 0 : input.bytes,
      blobWasAbsent,
    }
  }

  async function inspectPublishedPair(input: {
    projectID: string
    name: string
    abs: string
    metadataAbs: string
    sha: string
    size: number
  }): Promise<{ reference?: Reference; intact: boolean }> {
    const read = (file: string) =>
      fs.readFile(file).catch((error) => {
        if (hasNodeErrorCode(error, "ENOENT") || hasNodeErrorCode(error, "ENOTDIR")) return undefined
        throw error
      })
    const [bytes, metadata] = await Promise.all([read(input.abs), read(input.metadataAbs)])
    let reference: Reference | undefined
    if (metadata !== undefined) {
      try {
        const canonical = parseReferenceMetadata(metadata.toString("utf8"), input)
        if (canonical.sha === input.sha && canonical.size === input.size) reference = canonical
      } catch {
        // An incomplete or malformed receipt retains the existing staging repair contract.
      }
    }
    return {
      reference,
      intact:
        reference !== undefined && bytes !== undefined && bytes.byteLength === input.size &&
        (await prepareContent(bytes)).sha === input.sha,
    }
  }

  function parseReferenceMetadata(text: string, input: { projectID: string; name: string }): Reference {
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
    const located = nameFromUrl(url)
    if (
      !/^[0-9a-f]{64}$/.test(sha) ||
      !input.name.startsWith(`${sha}.`) ||
      !mime ||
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

  /**
   * Persist an attachment under
   * `<project.worktree>/.opencorvus/.r/project/attachments/<database-path-digest>/<sha>.<ext>`.
   * Content-addressed: identical payloads deduplicate to the same file. Returns
   * a reference carrying the HTTP URL that AttachmentRoutes serves.
   *
   * The storage directory is derived from `Project.get(projectID).worktree` —
   * this is the SOLE source of truth for attachment locations. Callers must
   * not pass a directory; doing so previously created a double-source bug
   * where writers used `Instance.directory` (cwd-prone) while readers used
   * `project.worktree`, leaving registered-but-missing files when the two
   * diverged.
   */
  export function write(
    projectID: string,
    data: Buffer | PreparedContent,
    mime: string,
    displayName: { generatedStem: string },
    signal?: AbortSignal,
  ): Promise<Reference & { filename: string }>
  export function write(projectID: string, data: Buffer | PreparedContent, mime: string, filename?: string, signal?: AbortSignal): Promise<Reference>
  export async function write(
    projectID: string,
    data: Buffer | PreparedContent,
    mime: string,
    displayName?: string | { generatedStem: string },
    signal?: AbortSignal,
  ): Promise<Reference> {
    signal?.throwIfAborted()
    if (!mime) throw new Error("AttachmentStore.write requires a non-empty mime type")
    const content = data instanceof PreparedContent ? data : await prepareContent(data, undefined, signal)
    const { name, reference } = describe(projectID, content, mime, displayName)
    return publish(projectID, name, reference, content.bytes, signal)
  }

  /** Restore only the original resource. A display name may have a different extension. */
  export async function restoreReference(
    projectID: string,
    file: Pick<Reference, "url" | "mime" | "filename">,
    bytes: Buffer,
  ): Promise<boolean> {
    const target = nameFromUrl(file.url)
    if (!target || target.projectID !== projectID || !file.mime) return false
    const { reference } = describe(projectID, await prepareContent(bytes), file.mime, file.filename)
    if (!target.name.startsWith(`${reference.sha}.`)) return false
    const suffix = target.name.slice(reference.sha.length + 1)
    if (!SAFE_EXTENSION_RE.test(suffix) && suffix !== extensionFor(file.mime)) return false
    await publish(projectID, target.name, { ...reference, url: file.url }, bytes)
    return true
  }

  async function publish(projectID: string, name: string, reference: Reference, data: Buffer, signal?: AbortSignal): Promise<Reference> {
    const project = Project.get(projectID)
    if (!project) throw new Error(`AttachmentStore.write: unknown project ${projectID}`)
    const { sha, mime } = reference
    const dir = storageDir(project.worktree)
    await fs.mkdir(dir, { recursive: true })
    const abs = path.join(dir, name)
    const metadataAbs = metadataPath(abs)
    // Cancellation ends the wait for ownership. Once admitted, settle the
    // entire publication or its cleanup before releasing the pair.
    return await withAttachmentPairLock(abs, async () => {
      const published = await inspectPublishedPair({ projectID, name, abs, metadataAbs, sha, size: data.byteLength })
      if (published.reference && published.reference.mime !== mime) {
        throw new MediaTypeConflictError({
          url: reference.url,
          publishedMime: published.reference.mime,
          requestedMime: mime,
          message: `Attachment ${reference.url} is already published as ${published.reference.mime}; requested ${mime}.`,
        })
      }
      if (published.intact) return reference
      const publication = published.reference ?? reference

      const stagingKey = `.${name}.staging-${randomUUID()}`
      const stagingBlob = path.join(dir, stagingKey)
      const stagingMetadata = `${stagingBlob}.metadata.json`
      const cleanupTargets = [stagingBlob, stagingMetadata, abs, metadataAbs]
      try {
        await Promise.all([fs.rm(abs, { force: true }), fs.rm(metadataAbs, { force: true })])
        await fs.writeFile(stagingBlob, data, { flag: "wx" })
        await fs.writeFile(stagingMetadata, JSON.stringify(publication, null, 2), { flag: "wx" })
        const staged = await inspectPublishedPair({
          projectID, name, abs: stagingBlob, metadataAbs: stagingMetadata, sha, size: data.byteLength,
        })
        if (!staged.intact || staged.reference?.mime !== mime) {
          throw new Error(`AttachmentStore.write: staged pair failed integrity validation for ${projectID}/${name}`)
        }
        await fs.rename(stagingBlob, abs)
        await fs.rename(stagingMetadata, metadataAbs)
        const committed = await inspectPublishedPair({ projectID, name, abs, metadataAbs, sha, size: data.byteLength })
        if (!committed.intact || committed.reference?.mime !== mime) {
          throw new Error(`AttachmentStore.write: published pair failed integrity validation for ${projectID}/${name}`)
        }
        return reference
      } catch (cause) {
        return await cleanupPublication(cleanupTargets, cause)
      }
    }, signal)
  }

  async function readAttachmentBytes(source: string | fs.FileHandle, signal?: AbortSignal): Promise<Buffer> {
    signal?.throwIfAborted()
    try {
      return await fs.readFile(source, { signal })
    } catch (error) {
      // Both path and handle reads can wrap the original cancellation. Keep
      // independent filesystem errors even if cancellation arrived concurrently.
      if (signal?.aborted && error instanceof Error && error.name === "AbortError" &&
        Object.is(error.cause, signal.reason)) throw signal.reason
      throw error
    }
  }

  /**
   * Read a local file into memory with an upfront size guard so oversized
   * binary attachments cannot OOM the host process before persistence.
   */
  export async function readBoundedLocalFile(
    absPath: string,
    maxBytes = MAX_LOCAL_FILE_ATTACHMENT_BYTES,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    signal?.throwIfAborted()
    const stat = await fs.stat(absPath)
    if (stat.size > maxBytes) {
      throw new Error(`Local attachment file exceeds ${maxBytes} byte limit (${stat.size} bytes): ${absPath}`)
    }
    const bytes = await readAttachmentBytes(absPath, signal)
    if (bytes.byteLength > maxBytes) {
      throw new Error(`Local attachment file exceeds ${maxBytes} byte limit (${bytes.byteLength} bytes): ${absPath}`)
    }
    return bytes
  }

  /**
   * Convenience: read a file from absolute path and persist into the
   * content-addressed store. Single source for tool producers (acceptance
   * screenshot/verify, future MCP image migration) so callers never roll
   * their own readFile + base64 + data-URL pipeline (which was the OOM
   * driver — see attachment-store single-source contract).
   */
  export async function writeFromPath(
    projectID: string,
    absPath: string,
    mime?: string,
    filename?: string,
  ): Promise<Reference> {
    const bytes = await readBoundedLocalFile(absPath)
    const resolvedMime = mime ?? mimeFromPath(absPath)
    const resolvedFilename = filename ?? path.basename(absPath)
    return await write(projectID, bytes, resolvedMime, resolvedFilename)
  }

  /** Resolve a stored filename back to its absolute path for the given project. */
  export function resolveAbsolute(projectID: string, name: string): string | undefined {
    if (!name || name === "." || name === ".." || /[/\\\0:]/.test(name)) return undefined
    const project = Project.get(projectID)
    if (!project) return undefined
    const dir = path.resolve(storageDir(project.worktree))
    const abs = path.resolve(dir, name)
    if (path.dirname(abs) !== dir) return undefined
    return abs
  }

  /** Identify a blob path in this Project's actual database-scoped store. */
  export function nameFromAbsolutePath(projectID: string, absolutePath: string): { projectID: string; name: string } | undefined {
    const absolute = path.resolve(absolutePath)
    const basename = path.basename(absolute)
    const name = process.platform === "win32" ? basename.toLowerCase() : basename
    if (!/^[a-f0-9]{64}\.[^/\\]+$/.test(name) || name.endsWith(".metadata.json")) return undefined
    const project = Project.get(projectID)
    if (!project || path.relative(storageDir(project.worktree), path.dirname(absolute)) !== "") return undefined
    return { projectID, name }
  }

  export function readVerifiedFile(projectID: string, name: string, options?: { maxBytes?: number; signal?: AbortSignal }) {
    return readVerifiedReference({ ...options, projectID, url: `${ROUTE_PREFIX}/${projectID}/${name}` })
  }

  /** Read a stored name under its explicit project with the same checks as a canonical URL. */
  export async function read(projectID: string, name: string): Promise<Buffer> {
    const { bytes } = await readVerifiedFile(projectID, name)
    return bytes
  }

  async function readReferenceUnlocked(projectID: string, name: string, abs: string): Promise<Reference> {
    const text = await fs.readFile(metadataPath(abs), "utf8")
    return parseReferenceMetadata(text, { projectID, name })
  }

  /** Read the canonical metadata sidecar for a stored attachment reference. */
  export async function readReference(projectID: string, name: string, signal?: AbortSignal): Promise<Reference> {
    const abs = resolveAbsolute(projectID, name)
    if (!abs) throw new Error(`attachment ${projectID}/${name} is not resolvable`)
    return await withAttachmentPairLock(abs, () => readReferenceUnlocked(projectID, name, abs), signal)
  }

  /** Check the chunks actually supplied by the authorized text reader. */
  export function createContentVerifier(reference: Reference) {
    const hash = crypto.createHash("sha256")
    let size = 0
    function update(chunk: Uint8Array) {
      hash.update(chunk)
      size += chunk.byteLength
    }
    return {
      update,
      finish() {
        verifyContent(reference, size, hash.digest("hex"))
      },
    }
  }

  export type ReadAdmission = { tryAcquire(): boolean; acquire(): Promise<void> }

  /**
   * Resolve and validate a caller-carried canonical attachment reference.
   * URL ownership, metadata, and the underlying blob must all agree before a
   * conversation, Mission, or Task can retain an out-of-band upload ref.
   */
  export async function readVerifiedReference(input: {
    projectID: string
    url: string
    mime?: string
    maxBytes?: number
    signal?: AbortSignal
    admission?: ReadAdmission
  }): Promise<{ reference: Reference; bytes: Buffer }> {
    input.signal?.throwIfAborted()
    const located = nameFromUrl(input.url)
    if (!located) throw new Error(`attachment URL is not canonical: ${input.url}`)
    if (located.projectID !== input.projectID) {
      throw new Error(`attachment belongs to project ${located.projectID}, expected ${input.projectID}: ${input.url}`)
    }
    const abs = resolveAbsolute(located.projectID, located.name)
    if (!abs) throw new Error(`attachment ${located.projectID}/${located.name} is not resolvable`)
    const read = async () => {
      const reference = await readReferenceUnlocked(located.projectID, located.name, abs)
      const handle = await fs.open(abs, "r")
      let bytes: Buffer
      try {
        const before = await handle.stat()
        if (!before.isFile() || before.size !== reference.size) {
          throw new Error(`attachment blob does not match canonical metadata: ${input.url}`)
        }
        await TestHooks.afterVerifiedBlobStat?.({ projectID: located.projectID, name: located.name, abs })
        if (input.maxBytes !== undefined && before.size > input.maxBytes) {
          throw new Error(`attachment blob exceeds ${input.maxBytes} bytes: ${input.url}`)
        }
        bytes = await readAttachmentBytes(handle, input.signal)
        const after = await handle.stat()
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
          throw new Error(`attachment blob changed while being read: ${input.url}`)
        }
      } finally {
        await handle.close()
      }
      await prepareContent(bytes, reference, input.signal)
      if (input.mime !== undefined && input.mime !== reference.mime) {
        throw new Error(`attachment MIME does not match canonical metadata: ${input.url}`)
      }
      return { reference, bytes }
    }
    // A file already locked by a writer must not consume a read slot.
    // Conversely, never keep the file locked while waiting for a slot.
    const { admission, signal } = input
    if (!admission) return withAttachmentPairLock(abs, read, signal)
    const ready = await withAttachmentPairLock(abs, async () => admission.tryAcquire() ? read() : undefined, signal)
    if (ready) return ready
    await admission.acquire()
    return withAttachmentPairLock(abs, read, signal)
  }

  export async function requireReference(input: Parameters<typeof readVerifiedReference>[0]): Promise<Reference> {
    return (await readVerifiedReference(input)).reference
  }

  /** One verification per original and declared media type within a single
   * input. Share only the metadata promise. A new input always reopens the file. */
  export function userInputReferences(signal?: AbortSignal) {
    const pending = new Map<string, Promise<Reference>>()
    return (input: { projectID: string; url: string; mime: string }) => {
      signal?.throwIfAborted()
      const key = JSON.stringify([input.projectID, input.url, input.mime])
      const existing = pending.get(key)
      if (existing) return existing
      const verified = requireReference({ ...input, signal })
      pending.set(key, verified)
      return verified
    }
  }

  const preparedRendition = createPreparedImageCache<Blob>("preview", (image) => image.size)

  /** All representations start with a fresh verified original, including cache hits. */
  export async function readRepresentation(
    projectID: string,
    name: string,
    variant: ImageRenditionVariant | typeof ATTACHMENT_IMAGE_DISPLAY_VARIANT | "",
    signal?: AbortSignal,
  ) {
    const original = await readVerifiedFile(projectID, name, { signal })
    if (!variant) return original
    if (variant === ATTACHMENT_IMAGE_DISPLAY_VARIANT) {
      if (mediaTypeOf(original.reference.mime) !== "image/svg+xml") return original
      variant = IMAGE_PREVIEW_VARIANT
    }

    const key = JSON.stringify([currentDatabaseNamespace(), original.reference.url, variant])
    const profile = IMAGE_RENDITION_PROFILES[variant]
    return preparedRendition(key, async () => {
      try {
        const image = await sharp(original.bytes, { failOn: "error" })
          .rotate()
          .resize({
            width: profile.width,
            height: profile.height,
            fit: "inside",
            withoutEnlargement: true,
          })
          .webp(profile.webp)
          .toBuffer()
        return new Blob([image], { type: IMAGE_RENDITION_MIME })
      } catch (cause) {
        throw new ImageRenditionError({
          url: original.reference.url,
          variant,
          message: "Unable to generate an image rendition from this attachment.",
        }, { cause })
      }
    })
  }

  /** A staged attachment — the result of copying a content-addressed task
   *  attachment into a build worktree's `references/` subdirectory so the
   *  build agent sees a worktree-LOCAL relative path it can pass to tools
   *  whose sandbox checks reject paths escaping the worktree (rule 1: the
   *  sandbox refuses every path outside the worktree; the staging step is
   *  what gives the agent a path inside it). */
  export interface StagedAttachment {
    /** Path relative to the worktree (e.g. `references/screenshot.png`). */
    relPath: string
    /** Absolute path inside the worktree. */
    absPath: string
    /** MIME type carried over from the source reference. */
    mime: string
    /** Original filename (when present), preserved verbatim before staging. */
    originalFilename?: string
  }

  /** Subdirectory under each build worktree where staged user-contract
   *  attachments live. Single source for build-reference staging. */
  export const STAGED_REFERENCES_SUBDIR = "references"

  /** The same two names are used for publishing and finding an earlier staged copy. */
  export function stagedFilenames(input: Pick<Reference, "sha" | "mime" | "filename">, index = 0) {
    const primary = displayFilename({ ...input, index })
    return [primary, contentAddressedDisplayFilename(primary, input.sha)] as const
  }

  /** Publish the verified bytes without reopening a mutable source or overwriting local edits. */
  export async function stageToWorktree(
    projectID: string,
    attachments: readonly (Pick<Reference, "url"> & Partial<Reference>)[] | undefined,
    worktreeDir: string,
  ): Promise<StagedAttachment[]> {
    if (!attachments?.length) return []
    const root = await fs.realpath(worktreeDir)
    const refsDir = path.join(root, STAGED_REFERENCES_SUBDIR)
    await fs.mkdir(refsDir, { recursive: true })
    if (!Filesystem.contains(root, await fs.realpath(refsDir))) {
      throw new Error(`Staging directory is outside the build worktree: ${refsDir}`)
    }

    const staged: StagedAttachment[] = []
    for (const [index, input] of attachments.entries()) {
      const { reference, bytes } = await readVerifiedReference({ projectID, url: input.url, mime: input.mime })
      if (
        (input.sha !== undefined && input.sha !== reference.sha) ||
        (input.size !== undefined && input.size !== reference.size)
      ) {
        throw new Error(`Attachment identity does not match the published reference: ${reference.url}`)
      }
      const originalFilename = input.filename ?? reference.filename
      const names = stagedFilenames({ ...reference, filename: originalFilename }, index)
      let filename: string | undefined
      for (const name of names) {
        const file = path.join(refsDir, name)
        if (!(await Filesystem.exists(file)) && await Filesystem.writeAtomicIfAbsent(file, bytes)) {
          filename = name
          break
        }
        const stat = await fs.lstat(file)
        if (stat.isFile() && stat.size === bytes.length && (await fs.readFile(file)).equals(bytes)) {
          filename = name
          break
        }
      }
      if (!filename) {
        throw new Error(`AttachmentStore.stageToWorktree: staged filename collision for ${STAGED_REFERENCES_SUBDIR}/${names[1]}`)
      }
      staged.push({
        relPath: `${STAGED_REFERENCES_SUBDIR}/${filename}`,
        absPath: path.join(refsDir, filename),
        mime: reference.mime,
        originalFilename,
      })
    }
    return staged
  }

  function contentAddressedDisplayFilename(filename: string, sha: string): string {
    const ext = path.extname(filename)
    const stem = filename.slice(0, filename.length - ext.length)
    return `${stem}-${sha.slice(0, 8)}${ext}`
  }

  function hasNodeErrorCode(error: unknown, code: string): boolean {
    return typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === code
  }

  /** Render a markdown bullet list of staged attachment paths for the
   *  build agent's user message — appended alongside / instead of the URL
   *  reference list when staging happened. */
  export function renderStagedList(staged: readonly StagedAttachment[]): string {
    if (staged.length === 0) return ""
    const lines = staged
      .map(
        (s) => `- \`${s.relPath}\` — ${s.mime}` + (s.originalFilename ? ` (originally \`${s.originalFilename}\`)` : ""),
      )
      .join("\n")
    return (
      `\n\n## Staged Reference Files (already inside this worktree)\n` +
      `These files were copied here so you can pass them to tools that reject paths outside the worktree.\n` +
      `Use the relative paths verbatim — do NOT \`cp\` them again to other locations.\n${lines}`
    )
  }

  // ASCII-printable + space; reject shell metacharacters, path separators, dot entries, and edge whitespace/trailing dot.
  const SAFE_FILENAME_RE = /^[A-Za-z0-9._\-一-鿿 ]+$/

  function isSafeDisplayFilename(name: string): boolean {
    return (
      SAFE_FILENAME_RE.test(name) &&
      name !== "." &&
      name !== ".." &&
      name.trim() === name &&
      !name.endsWith(".")
    )
  }

  /**
   * Single source of truth for "what name should the LLM / user see for
   * this attachment?" (CLAUDE.md rule 9). Use this everywhere a sha-based
   * raw storage handle would otherwise show through, including worktree staging.
   *
   * Generated display-name policy when `original` is missing or contains
   * shell-unsafe characters:
   *   1. `attachment-{index+1}-{sha8}.{ext}` — preserves task-relative
   *      ordering and traces back to storage; readable at a glance.
   *   2. With no sha:  `attachment-{index+1}-noref.{ext}` — signals the
   *      missing provenance instead of letting the caller invent one.
   *
   * Never returns a 64-char sha alone: that is the storage filename, not
   * a UI / LLM filename, and surfacing it directly was the bug a previous
   * commit tried to fix only for the staging path.
   */
  export function displayFilename(input: { filename?: string; mime?: string; sha?: string; index?: number }): string {
    if (input.filename && isSafeDisplayFilename(input.filename)) return input.filename
    const ext = extensionFor(input.mime ?? "", input.filename)
    const shaPrefix = (input.sha ?? "").slice(0, 8) || "noref"
    const idx = typeof input.index === "number" ? input.index + 1 : 1
    return `attachment-${idx}-${shaPrefix}.${ext}`
  }

  /** Extract the stored filename (`<sha>.<ext>`) from a reference URL. */
  export const nameFromUrl = attachmentNameFromUrl

  /** Resolve history, project URLs and attachment shorthand. When a workspace
   * is provided, bind an exact local store path as well. The caller admits
   * each physical path before reading its publication metadata and bytes. */
  export function resolveReadLocator(
    raw: string, projectID: string, directory?: string, lookup?: ConversationHistory.AttachmentLookup,
  ) {
    if (!raw) return undefined
    const occurrence = ConversationHistory.resolveAttachmentLocator(raw.trim(), projectID, lookup)
    const trimmed = occurrence.url
    const located = nameFromUrl(trimmed)
    if (located) {
      if (!ATTACHMENT_WRITE_URL_PATTERN.test(trimmed)) {
        throw new Error("Use the attachmentRefs locator or the original project URL with its complete 64-character content ID and extension.")
      }
      const abs = resolveAbsolute(located.projectID, located.name)
      if (!abs) throw new Error(`attachment ${trimmed} not found in project ${located.projectID}`)
      return { path: abs, ...located, ...(occurrence.locator ? { occurrence } : {}) }
    }
    const schemeMatch = trimmed.match(/^attachment:(?:\/\/)?(.+)$/i)
    if (!schemeMatch) {
      if (!directory) return undefined
      const absolute = path.isAbsolute(raw) ? raw : path.resolve(directory, raw)
      const stored = nameFromAbsolutePath(projectID, absolute)
      if (!stored) return undefined
      const canonical = resolveAbsolute(stored.projectID, stored.name)
      return canonical ? { path: canonical, ...stored } : undefined
    }
    const name = schemeMatch[1].replace(/^\/+/, "")
    if (!name || name.includes("/") || name.includes("\\")) {
      throw new Error(`attachment shorthand must be 'attachment:<sha>.<ext>' without directory parts: ${trimmed}`)
    }
    const abs = resolveAbsolute(projectID, name)
    if (!abs) throw new Error(`attachment ${name} not resolvable in current project`)
    return { path: abs, projectID, name }
  }

  /** Resolve synchronously so a lookup never crosses an authorization or
   * execution boundary. Keep failures in input order for the batch reader. */
  export function resolveReadLocators(paths: readonly string[], projectID: string, directory?: string) {
    const lookup = new ConversationHistory.AttachmentLookup(projectID)
    const uploads = new Map<string, NonNullable<ReturnType<typeof resolveReadLocator>>>()
    return paths.map(raw => {
      try {
        const location = uploads.get(raw) ?? resolveReadLocator(raw, projectID, directory, lookup)
        if (location?.occurrence) uploads.set(raw, location)
        return { location }
      } catch (error) {
        return { error }
      }
    })
  }

  // ── Garbage collection ────────────────────────────────────────────────
  //
  // AttachmentStore.write is content-addressed and write-only: identical
  // payloads dedupe to the same `<sha>.<ext>` file. Before the GC pass
  // added below, nothing ever deleted those files — every removed part /
  // session / task left its referenced bytes behind on disk. The first
  // OOM forensic pass (attachment-store single-source contract)
  // found that screenshot tools were bloating `part.data` with
  // inline base64 instead of using the store at all. As the migration
  // moves them onto the store, the on-disk directory becomes the single
  // source — and that source needs reaping.
  //
  // A published canonical pair is durable input even before a user sends it.
  // Database references and publication metadata both retain original bytes.
  // Only aged, unreferenced blobs without publication metadata are collectible.

  /** Keep fresh, incomplete blobs while their publication may still be in flight. */
  const GC_MIN_AGE_MS = 60_000

  const compoundExtensions = Object.values(MIME_EXT)
    .filter(extension => extension.includes("."))
    .map(extension => extension.replaceAll(".", "\\."))
  const blobPattern = String.raw`([0-9a-f]{64})\.(?:` + [...compoundExtensions, SAFE_EXTENSION].join("|") + ")"
  const REFERENCE_RE = new RegExp(String.raw`/attachment/[^/"\s]+/${blobPattern}(?![a-z0-9_-])`, "gi")
  const blobName = new RegExp(`^${blobPattern}$`, "i")
  const stagingName = new RegExp(
    String.raw`^\.(${blobPattern})\.staging-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.metadata\.json)?$`, "i",
  )

  async function fileState(file: string) {
    return fs.lstat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
  }

  /**
   * Enumerate every `<sha>.<ext>` currently on disk under the project's
   * `.opencorvus/.r/project/attachments/` directory. Returns `[]` when the directory
   * does not exist (no attachments have ever been written for this project).
   */
  export async function listOnDisk(projectID: string): Promise<
    {
      sha: string
      name: string
      abs: string
      size: number
      mtimeMs: number
      stagingFor?: string
    }[]
  > {
    const project = Project.get(projectID)
    if (!project) throw new Error(`AttachmentStore.listOnDisk: unknown project ${projectID}`)
    const dir = storageDir(project.worktree)
    const entries = await fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return [] as string[]
      throw err
    })
    const out: { sha: string; name: string; abs: string; size: number; mtimeMs: number; stagingFor?: string }[] = []
    for (const name of entries) {
      const staging = stagingName.exec(name)
      const canonical = staging?.[1] ?? name
      const match = blobName.exec(canonical)
      if (!match) continue
      const abs = path.join(dir, name)
      const stat = await fileState(abs)
      if (!stat?.isFile()) continue
      out.push({
        sha: match[1]!.toLowerCase(), name, abs, size: stat.size, mtimeMs: stat.mtimeMs,
        ...(staging && { stagingFor: path.join(dir, canonical) }),
      })
    }
    return out
  }

  /**
   * Sha-extraction primitive shared by every contributor to the live set:
   * stringify whatever JSON-shaped payload we got, run the canonical
   * `/attachment/<projectID>/<sha>.<ext>` regex over it, accumulate into the
   * per-project Map. Keeping the discovery rule in a single function is rule 8
   * (no double source): the regex + URL parser pair is the only place that
   * decides "is this a sha reference, and which project does it belong to".
   *
   * Callers pass any JSON-serializable value (drizzle gives us already-parsed
   * objects for json-mode columns). Null / undefined payloads short-circuit
   * so a nullable JSON column never costs an extra branch at every call site.
   */
  function harvestReferences(payload: unknown, byProject: Map<string, Set<string>>) {
    if (payload === null || payload === undefined) return
    const json = typeof payload === "string" ? payload : JSON.stringify(payload)
    for (const match of json.matchAll(REFERENCE_RE)) {
      const located = nameFromUrl(match[0])
      if (!located) continue
      const set = byProject.get(located.projectID) ?? new Set<string>()
      set.add(match[1].toLowerCase())
      byProject.set(located.projectID, set)
    }
  }

  /**
   * Return the deduplicated set of shas that are still live, grouped by
   * project. A sha is live iff at least one legitimate durable retain
   * surfaces still references it:
   *
   *   • Tool outcomes and committed attachment writes in failed script progress
   *   • `part.data` and
   *     `interactive_artifact.payload`      (session conversation content)
   *   • `engine_task.attachments`           (USER-CONTRACT files)
   *   • `engine_task.system_artifacts`      (SYSTEM-GENERATED evidence)
   *   • `decision_log.value/reason`         (Visual QA annotated evidence refs)
   *   • `engine_artifact.payload`           (design manifests, browser-preview
   *                                          evidence, acceptance evidence,
   *                                          Session attachment bindings)
   *   • `engine_interaction_request`,
   *     `engine_progress_snapshot`, and
   *     `engine_channel_binding` payloads    (durable task-scoped runtime facts)
   *
   * Walking only `part.data` (the pre-fix behaviour) violated rule 8: shas
   * registered through `appendTaskAttachment` / `appendTaskSystemArtifact`
   * looked orphan to sweep() between registration and the first session-part
   * that referenced them, so any visual reference older than `GC_MIN_AGE_MS`
   * got unlinked and the build agent ENOENTed on stageToWorktree() copy.
   *
   * These database surfaces share the canonical URL shape. The same serialized
   * reference reader covers them without per-row parsing; publication metadata
   * separately retains complete canonical originals outside database rows.
   */
  export function collectReferencedShas(projectID?: string): Map<string, Set<string>> {
    const byProject = new Map<string, Set<string>>()
    Database.use((db) => {
      const partRows = projectID
        ? db
            .select({ data: PartTable.data })
            .from(PartTable)
            .innerJoin(MessageTable, eq(MessageTable.id, PartTable.message_id))
            .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
            .where(eq(SessionTable.project_id, projectID))
            .all()
        : db.select({ data: PartTable.data }).from(PartTable).all()
      for (const row of partRows) {
        harvestReferences(row.data, byProject)
      }
      const outcomes = db.select({
        data: ToolPartOutcomeTable.data,
        writes: sql<string | null>`CASE WHEN json_extract(${ToolPartOutcomeTable.data}, '$.outcome') = 'failed'
          THEN ${recordedAttachmentWrites()} END`,
      }).from(ToolPartOutcomeTable)
        .innerJoin(ToolPartRequestTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
      const toolOutcomeRows = projectID
        ? outcomes.innerJoin(MessageTable, eq(MessageTable.id, ToolPartRequestTable.message_id))
          .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
          .where(eq(SessionTable.project_id, projectID)).all()
        : outcomes.all()
      for (const row of toolOutcomeRows) {
        harvestReferences(row.data, byProject)
        harvestReferences(row.writes, byProject)
      }
      const interactiveArtifactRows = projectID
        ? db
            .select({ payload: InteractiveArtifactTable.payload })
            .from(InteractiveArtifactTable)
            .innerJoin(MessageTable, eq(InteractiveArtifactTable.message_id, MessageTable.id))
            .innerJoin(SessionTable, eq(MessageTable.session_id, SessionTable.id))
            .where(eq(SessionTable.project_id, projectID))
            .all()
        : db.select({ payload: InteractiveArtifactTable.payload }).from(InteractiveArtifactTable).all()
      for (const row of interactiveArtifactRows) {
        harvestReferences(row.payload, byProject)
      }
      const taskQuery = db
        .select({
          attachments: EngineTaskTable.attachments,
          system_artifacts: EngineTaskTable.system_artifacts,
        })
        .from(EngineTaskTable)
      const taskRows = projectID ? taskQuery.where(eq(EngineTaskTable.project_id, projectID)).all() : taskQuery.all()
      for (const row of taskRows) {
        harvestReferences(row.attachments, byProject)
        harvestReferences(row.system_artifacts, byProject)
      }

      const decisionRows = projectID
        ? db
            .select({ value: DecisionLogTable.value, reason: DecisionLogTable.reason })
            .from(DecisionLogTable)
            .innerJoin(EngineTaskTable, eq(DecisionLogTable.task_id, EngineTaskTable.id))
            .where(eq(EngineTaskTable.project_id, projectID))
            .all()
        : db.select({ value: DecisionLogTable.value, reason: DecisionLogTable.reason }).from(DecisionLogTable).all()
      for (const row of decisionRows) {
        harvestReferences(row.value, byProject)
        harvestReferences(row.reason, byProject)
      }

      const artifactRows = projectID
        ? [
            ...db
              .select({ payload: EngineArtifactTable.payload })
              .from(EngineArtifactTable)
              .innerJoin(EngineTaskTable, eq(EngineArtifactTable.task_id, EngineTaskTable.id))
              .where(eq(EngineTaskTable.project_id, projectID))
              .all(),
            ...db
              .select({ payload: EngineArtifactVersionTable.payload })
              .from(EngineArtifactVersionTable)
              .innerJoin(EngineTaskTable, eq(EngineArtifactVersionTable.task_id, EngineTaskTable.id))
              .where(eq(EngineTaskTable.project_id, projectID))
              .all(),
          ]
        : [
            ...db.select({ payload: EngineArtifactTable.payload }).from(EngineArtifactTable).all(),
            ...db.select({ payload: EngineArtifactVersionTable.payload }).from(EngineArtifactVersionTable).all(),
          ]
      for (const row of artifactRows) harvestReferences(row.payload, byProject)

      const interactionRows = projectID
        ? interactionRowsInTransaction(db, { projectID })
        : db.select().from(EngineInteractionRequestTable).all()
      for (const entry of interactionRows) {
        const row = projectInteractionRowInTransaction(db, entry)
        harvestReferences(row.title, byProject)
        harvestReferences(row.body, byProject)
        harvestReferences(row.payload, byProject)
        harvestReferences(row.response, byProject)
      }

      const progressRows = projectID
        ? db
            .select({
              summary: EngineProgressSnapshotTable.summary,
              payload: EngineProgressSnapshotTable.payload,
            })
            .from(EngineProgressSnapshotTable)
            .innerJoin(EngineTaskTable, eq(EngineProgressSnapshotTable.task_id, EngineTaskTable.id))
            .where(eq(EngineTaskTable.project_id, projectID))
            .all()
        : db
            .select({
              summary: EngineProgressSnapshotTable.summary,
              payload: EngineProgressSnapshotTable.payload,
            })
            .from(EngineProgressSnapshotTable)
            .all()
      for (const row of progressRows) {
        harvestReferences(row.summary, byProject)
        harvestReferences(row.payload, byProject)
      }

      const channelRows = projectID
        ? db
            .select({ payload: EngineChannelBindingTable.payload })
            .from(EngineChannelBindingTable)
            .innerJoin(EngineTaskTable, eq(EngineChannelBindingTable.task_id, EngineTaskTable.id))
            .where(eq(EngineTaskTable.project_id, projectID))
            .all()
        : db.select({ payload: EngineChannelBindingTable.payload }).from(EngineChannelBindingTable).all()
      for (const row of channelRows) harvestReferences(row.payload, byProject)
    })
    return byProject
  }

  /**
   * Collect aged, unreferenced blobs without publication metadata. Canonical
   * originals remain durable while a Composer or another caller owns their URL,
   * even before any database row references them. Age is not deletion authority
   * for a completed publication. Metadata errors remain the reader's contract.
   *
   * Returns the count and total byte size of deleted orphans for logging.
   * Idempotent: running twice in a row deletes 0 the second time.
   */
  export async function sweep(projectID: string): Promise<{
    deleted: number
    bytesFreed: number
    skippedYoung: number
    kept: number
    retries: Array<{ blob: string; metadata: string; code: "EBUSY" | "EPERM" }>
    failures: Array<{ blob: string; metadata: string; phase: "blob" | "metadata"; error: string }>
  }> {
    const files = await listOnDisk(projectID)
    if (files.length === 0) {
      return { deleted: 0, bytesFreed: 0, skippedYoung: 0, kept: 0, retries: [], failures: [] }
    }
    const referenced = collectReferencedShas(projectID).get(projectID) ?? new Set<string>()
    const now = Date.now()
    let deleted = 0
    let bytesFreed = 0
    let skippedYoung = 0
    let kept = 0
    const retries: Array<{ blob: string; metadata: string; code: "EBUSY" | "EPERM" }> = []
    const failures: Array<{ blob: string; metadata: string; phase: "blob" | "metadata"; error: string }> = []
    for (const f of files) {
      if (!f.stagingFor && referenced.has(f.sha)) {
        kept++
        continue
      }
      const metadata = metadataPath(f.abs)
      const outcome = await withAttachmentPairLock(f.stagingFor ?? f.abs, async () => {
        const current = await fileState(f.abs)
        if (!current?.isFile()) return { status: "absent" as const }
        const publication = !f.stagingFor && await fileState(metadata)
        if (publication) return { status: "published" as const }
        // Re-read age inside the writer's lock; a fresh incomplete publication
        // may have replaced the older directory snapshot.
        if (now - current.mtimeMs < GC_MIN_AGE_MS) return { status: "young" as const }
        return deleteAttachmentPair({ blob: f.abs, metadata, bytes: current.size, staging: !!f.stagingFor })
      })
      if (outcome.status === "absent") continue
      if (outcome.status === "published") {
        kept++
        continue
      }
      if (outcome.status === "young") {
        skippedYoung++
        continue
      }
      if (outcome.status === "retry") {
        retries.push({ blob: outcome.blob, metadata: outcome.metadata, code: outcome.code })
        continue
      }
      if (outcome.status === "failed") {
        failures.push({
          blob: outcome.blob,
          metadata: outcome.metadata,
          phase: outcome.phase,
          error: outcome.error,
        })
        continue
      }
      deleted++
      bytesFreed += outcome.bytesFreed
    }
    log.info("AttachmentStore.sweep", {
      projectID,
      deleted,
      bytesFreed,
      skippedYoung,
      kept,
      retries,
      failures,
    })
    if (retries.length > 0 || failures.length > 0) {
      log.warn("AttachmentStore.sweep left retryable or failed residue", {
        projectID,
        retries,
        failures,
      })
    }
    return { deleted, bytesFreed, skippedYoung, kept, retries, failures }
  }
}
