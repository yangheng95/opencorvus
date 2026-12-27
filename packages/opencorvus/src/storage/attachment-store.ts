import * as sweepOwner from "./attachment-store-sweep"
import { storageDir, withAttachmentPairLock } from "./attachment-store-sweep"
import {
  SAFE_EXTENSION_RE,
  mediaTypeOf,
  mimeFromPath,
  parseValidMimeType as parseValidAttachmentMimeType,
  sameMimeIdentity,
  extensionFor,
  displayFilename as attachmentDisplayFilename,
} from "./attachment-names"
import crypto, { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import { renameSync } from "node:fs"
import { setImmediate } from "node:timers/promises"
import path from "node:path"
import { Filesystem } from "@/util/filesystem"
import { createPreparedImageCache } from "@/util/prepared-image-cache"
import {
  ATTACHMENT_IMAGE_DISPLAY_VARIANT,
  ATTACHMENT_IMAGE_PREVIEW_VARIANT as SHARED_ATTACHMENT_IMAGE_PREVIEW_VARIANT,
  SCREENSHOT_BROWSER_THUMBNAIL_VARIANT as SHARED_SCREENSHOT_BROWSER_THUMBNAIL_VARIANT
} from "@opencorvus-ai/transport-protocol"
import { Project } from "@/project/project"
import { attachmentNamespace, metadataPath, parseReferenceMetadata } from "./attachment-metadata"
import { Database } from "@/storage/db"
import { requireRuntimePackage } from "@/runtime/package-require"
import { ATTACHMENT_ROUTE_PREFIX, ATTACHMENT_WRITE_URL_PATTERN, attachmentNameFromUrl } from "@opencorvus-ai/transport-protocol"
import { ConversationHistory } from "@/memory/conversation-history"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"

const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")

export namespace AttachmentStore {
  export const parseValidMimeType = parseValidAttachmentMimeType
  export type SweepDeletionOutcome = sweepOwner.SweepDeletionOutcome
  export const listOnDisk = sweepOwner.listOnDisk
  export const collectReferencedShas = sweepOwner.collectReferencedShas
  export const sweep = sweepOwner.sweep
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

  export const ProjectBoundaryError = NamedError.create(
    "AttachmentProjectBoundaryError",
    z.object({
      url: z.string(),
      actualProjectID: z.string(),
      expectedProjectID: z.string(),
      message: z.string(),
    }),
  )

  export const InvalidImageError = NamedError.create(
    "AttachmentInvalidImageError",
    z.object({
      mime: z.string(),
      size: z.number().int().nonnegative(),
      message: z.string(),
    }),
  )

  const VALIDATED_RASTER_IMAGE_MIMES = new Set([
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
    "image/bmp",
    "image/avif",
  ])

  export async function validateUploadImageBytes(bytes: Buffer, mime: string): Promise<void> {
    const mediaType = mediaTypeOf(mime)
    if (!VALIDATED_RASTER_IMAGE_MIMES.has(mediaType)) return
    if (bytes.byteLength === 0) {
      throw new InvalidImageError({
        mime,
        size: 0,
        message: `Uploaded ${mediaType} attachment is empty (0 bytes).`,
      })
    }
    try {
      const metadata = await sharp(bytes, { failOn: "error" }).metadata()
      if (!metadata.width || !metadata.height) {
        throw new Error("Decoded image has no dimensions")
      }
    } catch (cause) {
      throw new InvalidImageError(
        {
          mime,
          size: bytes.byteLength,
          message: `Uploaded ${mediaType} attachment is not a valid readable image.`,
        },
        { cause },
      )
    }
  }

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

  async function inspectPublishedPair(input: {
    projectID: string
    name: string
    abs: string
    metadataAbs: string
    sha: string
    size: number
  }): Promise<{ reference?: Reference; intact: boolean; verifiedBytes: boolean; hadBlob: boolean; hadMetadata: boolean }> {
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
    const verifiedBytes = bytes !== undefined && bytes.byteLength === input.size && (await prepareContent(bytes)).sha === input.sha
    return { reference, verifiedBytes, intact: !!reference && verifiedBytes, hadBlob: !!bytes, hadMetadata: !!metadata }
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
    const declaredMime = mime.trim()
    const content = data instanceof PreparedContent ? data : await prepareContent(data, undefined, signal)
    const { name, reference } = describe(projectID, content, declaredMime, displayName)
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

  type Move = { staging: string; target: string; existed: boolean; installed?: boolean }
  type Resource = { name: string; reference: Reference; data: Buffer }

  async function publish(projectID: string, name: string, reference: Reference, data: Buffer, signal?: AbortSignal) {
    const resource: Resource = { name, reference, data }
    await withStagedResources(projectID, [resource], async moves => {
      for (const move of moves) {
        await fs.rename(move.staging, move.target)
        move.installed = true
      }
    }, signal)
    return {
      ...resource.reference,
      ...(reference.filename !== undefined ? { filename: reference.filename } : {}),
    }
  }

  /** Hold all pair locks through the database commit, always in canonical path order.
   * The writer calls publish only after admitting all immutable Message and Part facts. */
  export async function restoreSnapshot(projectID: string, resources: Resource[], commit: (publish: () => void) => void) {
    await withStagedResources(projectID, resources, async moves => {
      commit(() => {
        Database.requireActiveTransaction("AttachmentStore.restoreSnapshot")
        for (const move of moves) {
          renameSync(move.staging, move.target)
          move.installed = true
        }
      })
    })
  }

  async function withStagedResources(projectID: string, resources: Resource[],
    commit: (moves: Move[]) => Promise<void>, signal?: AbortSignal) {
    const owner = Project.occurrence(projectID)
    if (!owner) throw new Error(`AttachmentStore.write: unknown project ${projectID}`)
    const dir = storageDir(owner.project.worktree)
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
    if (process.platform !== "win32") await fs.chmod(dir, 0o700)
    const moves: Move[] = []
    if (new Set(resources.map(item => item.name)).size !== resources.length) throw new Error("Duplicate attachment target")
    resources.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    async function stage(index: number): Promise<void> {
      const item = resources[index]
      if (!item) {
        const current = Project.occurrence(projectID)
        if (current?.generation !== owner?.generation || current?.project.worktree !== owner?.project.worktree)
          throw new Error("Attachment project changed during publication")
        return commit(moves)
      }
      const { name, reference, data } = item
      const { sha, mime } = reference
      const target = nameFromUrl(reference.url)
      if (target?.projectID !== projectID || target.name !== name || !name.startsWith(sha + ".") ||
          (!SAFE_EXTENSION_RE.test(name.slice(sha.length + 1)) && name.slice(sha.length + 1) !== extensionFor(mime)))
        throw new Error("Invalid attachment resource identity")
      const abs = path.join(dir, name)
      const metadataAbs = metadataPath(abs)
      return withAttachmentPairLock(abs, async () => {
        const published = await inspectPublishedPair({ projectID, name, abs, metadataAbs, sha, size: data.byteLength })
        if (published.reference && !sameMimeIdentity(published.reference.mime, mime)) {
          throw new MediaTypeConflictError({
            url: reference.url,
            publishedMime: published.reference.mime,
            requestedMime: mime,
            message: `Attachment ${reference.url} is already published as ${published.reference.mime}; requested ${mime}.`,
          })
        }
        if (published.intact) {
          if (published.reference) item.reference = published.reference
          return stage(index + 1)
        }
        const publication = published.reference ?? reference

        const stagingKey = `.${name}.staging-${randomUUID()}`
        const stagingBlob = path.join(dir, stagingKey)
        const stagingMetadata = `${stagingBlob}.metadata.json`
        const cleanupTargets: string[] = []
        async function prepare(staging: string, target: string, existed: boolean, bytes: Buffer | string) {
          const handle = await fs.open(staging, "wx", 0o600)
          cleanupTargets.push(staging)
          try {
            await handle.writeFile(bytes)
          } finally {
            await handle.close()
          }
          moves.push({ staging, target, existed })
        }
        try {
          if (!published.verifiedBytes) await prepare(stagingBlob, abs, published.hadBlob, data)
          if (!published.reference) await prepare(stagingMetadata, metadataAbs, published.hadMetadata, JSON.stringify(publication, null, 2))
          const staged = await inspectPublishedPair({
            projectID, name, abs: published.verifiedBytes ? abs : stagingBlob,
            metadataAbs: published.reference ? metadataAbs : stagingMetadata, sha, size: data.byteLength,
          })
          if (!staged.intact || !staged.reference || !sameMimeIdentity(staged.reference.mime, mime)) {
            throw new Error(`AttachmentStore.write: staged pair failed integrity validation for ${projectID}/${name}`)
          }
          await stage(index + 1)
        } catch (cause) {
          // Never unlink a path which existed at admission. A successful repair
          // of shared bytes remains valid even if another resource failed.
          for (const move of moves) {
            if (move.installed && !move.existed && cleanupTargets.includes(move.staging)) cleanupTargets.push(move.target)
          }
          return cleanupPublication(cleanupTargets, cause)
        }
      }, signal)
    }
    await stage(0)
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
      throw new ProjectBoundaryError({
        url: input.url,
        actualProjectID: located.projectID,
        expectedProjectID: input.projectID,
        message: `attachment belongs to project ${located.projectID}, expected ${input.projectID}: ${input.url}`,
      })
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
      if (input.mime !== undefined && !sameMimeIdentity(input.mime, reference.mime)) {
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

    const key = JSON.stringify([attachmentNamespace(Database.Path()), original.reference.url, variant])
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

  export const displayFilename = attachmentDisplayFilename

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

}
