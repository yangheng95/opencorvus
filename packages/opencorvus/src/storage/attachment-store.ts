import * as sweepOwner from "./attachment-store-sweep"
import { storageDir, withAttachmentPairLock } from "./attachment-store-sweep"
import { SAFE_EXTENSION_RE, mimeFromPath, parseValidMimeType as parseValidAttachmentMimeType, sameMimeIdentity, extensionFor } from "./attachment-names"
import { randomUUID } from "node:crypto"
import fs from "node:fs/promises"
import fileSystem, { lstatSync, renameSync, type Stats } from "node:fs"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { admitAttachmentBinding, hasAttachmentBinding } from "./attachment-retention"
import path from "node:path"
import { Filesystem } from "@/util/filesystem"
import { ATTACHMENT_IMAGE_DISPLAY_VARIANT } from "@opencorvus-ai/transport-protocol"
import { Project } from "@/project/project"
import { attachmentNamespace, metadataPath, parseReferenceMetadata } from "./attachment-metadata"
import { Database, NotFoundError } from "@/storage/db"
import { ATTACHMENT_WRITE_URL_PATTERN } from "@opencorvus-ai/transport-protocol"
import { ConversationHistory } from "@/memory/conversation-history"
import * as content from "./attachment-content"
import { PreparedContent, hasNodeErrorCode, cleanupPublication, readAttachmentBytes } from "./attachment-content"

export namespace AttachmentStore {
  export const parseValidMimeType = parseValidAttachmentMimeType
  export type SweepDeletionOutcome = sweepOwner.SweepDeletionOutcome
  export const listOnDisk = sweepOwner.listOnDisk
  export const collectReferencedNames = sweepOwner.collectReferencedNames
  export const collectReferencedShas = sweepOwner.collectReferencedShas
  export const sweep = sweepOwner.sweep

  export const ReferencedError = NamedError.create(
    "AttachmentReferencedError",
    z.object({ message: z.string(), url: z.string(), reason: z.enum(["referenced", "binding"]) }),
  )
  export const DeletionReceipt = z.discriminatedUnion("status", [
    z.object({ status: z.literal("deleted"), url: z.string(), bytesFreed: z.number().int().nonnegative() }),
    z.object({
      status: z.literal("retry"),
      url: z.string(),
      phase: z.enum(["blob", "metadata"]),
      code: z.enum(["EBUSY", "EPERM", "EACCES"]),
      bytesFreed: z.number().int().nonnegative(),
    }),
  ]).meta({ ref: "AttachmentDeletionReceipt" })
  export type DeletionReceipt = z.infer<typeof DeletionReceipt>

  export import prepareContent = content.prepareContent
  export import describe = content.describe
  export import ROUTE_PREFIX = content.ROUTE_PREFIX
  export import MAX_LOCAL_FILE_ATTACHMENT_BYTES = content.MAX_LOCAL_FILE_ATTACHMENT_BYTES
  export import SCREENSHOT_BROWSER_THUMBNAIL_VARIANT = content.SCREENSHOT_BROWSER_THUMBNAIL_VARIANT
  export import IMAGE_PREVIEW_VARIANT = content.IMAGE_PREVIEW_VARIANT
  export type ImageRenditionVariant = content.ImageRenditionVariant
  export import ImageRenditionError = content.ImageRenditionError
  export import MediaTypeConflictError = content.MediaTypeConflictError
  export import ProjectBoundaryError = content.ProjectBoundaryError
  export import InvalidImageError = content.InvalidImageError
  export import validateUploadImageBytes = content.validateUploadImageBytes
  export import TestHooks = content.TestHooks
  export type Reference = content.Reference
  export type PublicationResidue = content.PublicationResidue
  export import PublicationError = content.PublicationError
  export import readBoundedLocalFile = content.readBoundedLocalFile
  export import createContentVerifier = content.createContentVerifier
  export interface StagedAttachment extends content.StagedAttachment {}
  export import STAGED_REFERENCES_SUBDIR = content.STAGED_REFERENCES_SUBDIR
  export import stagedFilenames = content.stagedFilenames
  export import renderStagedList = content.renderStagedList
  export import displayFilename = content.displayFilename
  export import nameFromUrl = content.nameFromUrl

  /**
   * Fail closed when durable JSON/text facts still name a Project occurrence.
   * This is the same retain-surface authority used by attachment garbage
   * collection; Project repair does not maintain a parallel column registry.
   */
  export function hasProjectIdentityReference(projectID: string): boolean {
    return collectReferencedShas().has(projectID)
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
    if (!parseValidAttachmentMimeType(declaredMime)) {
      throw new Error(`AttachmentStore.write requires a valid RFC 9110 media type: ${declaredMime}`)
    }
    const content = data instanceof PreparedContent ? data : await prepareContent(data, undefined, signal)
    const { name, reference } = describe(projectID, content, declaredMime, displayName)
    return publish(projectID, name, reference, content.bytes, signal)
  }

  /**
   * Canonical user-supplied byte materialization boundary. Enforces RFC 9110
   * media-type syntax and raster image decode integrity before publication so
   * raw uploads, inline data URLs, and task/mission byte attachments share one
   * validation contract.
   */
  export function writeUserUpload(
    projectID: string,
    data: Buffer | PreparedContent,
    mime: string,
    displayName: { generatedStem: string },
    signal?: AbortSignal,
  ): Promise<Reference & { filename: string }>
  export function writeUserUpload(
    projectID: string,
    data: Buffer | PreparedContent,
    mime: string,
    filename?: string,
    signal?: AbortSignal,
  ): Promise<Reference>
  export async function writeUserUpload(
    projectID: string,
    data: Buffer | PreparedContent,
    mime: string,
    displayName?: string | { generatedStem: string },
    signal?: AbortSignal,
  ): Promise<Reference> {
    signal?.throwIfAborted()
    const declaredMime = mime.trim()
    if (!parseValidAttachmentMimeType(declaredMime)) {
      throw new Error(`Invalid attachment media type: ${declaredMime || mime}`)
    }
    const bytes = data instanceof PreparedContent ? data.bytes : data
    await validateUploadImageBytes(bytes, declaredMime)
    return write(projectID, data, declaredMime, displayName as string | undefined, signal)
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
        await admitAttachmentBinding(abs)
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
          item.reference = staged.reference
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

  function sameFile(before: Stats | undefined, after: Stats | undefined) {
    if (!before || !after) return before === after
    return before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
      before.ctimeMs === after.ctimeMs && before.mtimeMs === after.mtimeMs
  }

  /** Only an explicit operator request may retire a publication. The SQLite
   * writer spans the live-set read and both unlinks, with no asynchronous gap.
   * Remove the blob first so a failed cleanup retains its canonical receipt. */
  export async function deletePublished(input: {
    projectID: string
    generation: string
    worktree: string
    name: string
    signal?: AbortSignal
  }): Promise<DeletionReceipt> {
    const { projectID, name } = input
    const url = `${ROUTE_PREFIX}/${projectID}/${name}`
    const missing = () => new NotFoundError({ message: "Attachment not found" })
    if (!ATTACHMENT_WRITE_URL_PATTERN.test(url)) throw missing()
    const abs = resolveAbsolute(projectID, name)
    if (!abs || abs !== path.resolve(storageDir(input.worktree), name)) throw missing()
    const metadata = metadataPath(abs)
    try {
      return await withAttachmentPairLock(abs, async () => {
        const sidecar = await fs.lstat(metadata)
        if (!sidecar.isFile()) throw missing()
        const reference = await readReferenceUnlocked(projectID, name, abs)
        const blob = lstatSync(abs, { throwIfNoEntry: false })
        if (blob) {
          if (!blob.isFile() || blob.size !== reference.size) throw missing()
          const verifier = createContentVerifier(reference)
          for await (const chunk of fileSystem.createReadStream(abs, { signal: input.signal })) verifier.update(chunk)
          verifier.finish()
        }
        const binding = await hasAttachmentBinding(abs)
        input.signal?.throwIfAborted()
        return Database.immediateTransaction((db): DeletionReceipt => {
          const owner = Project.occurrence(projectID)
          if (owner?.generation !== input.generation || owner.project.worktree !== input.worktree ||
              resolveAbsolute(projectID, name) !== abs || reference.url !== url) throw missing()
          Project.assertDurableAdmissionOpen(db, projectID)
          const referenced = collectReferencedNames(projectID).get(projectID)?.has(name.toLowerCase())
          if (referenced || binding) {
            throw new ReferencedError({
              url,
              reason: referenced ? "referenced" : "binding",
              message: "The attachment is retained by a durable reference or an active binding.",
            })
          }
          if (!sameFile(blob, lstatSync(abs, { throwIfNoEntry: false })) ||
              !sameFile(sidecar, lstatSync(metadata, { throwIfNoEntry: false }))) throw missing()
          let bytesFreed = 0
          for (const phase of ["blob", "metadata"] as const) {
            try {
              fileSystem.unlinkSync(phase === "blob" ? abs : metadata)
              if (phase === "blob") bytesFreed = reference.size
            } catch (error) {
              const code = (error as NodeJS.ErrnoException).code
              if (code === "ENOENT") continue
              if (code === "EBUSY" || code === "EPERM" || code === "EACCES") {
                return { status: "retry", phase, url, code, bytesFreed }
              }
              throw error
            }
          }
          return { status: "deleted", url, bytesFreed }
        })
      }, input.signal)
    } catch (error) {
      if (hasNodeErrorCode(error, "ENOENT") || hasNodeErrorCode(error, "ENOTDIR")) throw missing()
      throw error
    }
  }

  /** Read the canonical metadata sidecar for a stored attachment reference. */
  export async function readReference(projectID: string, name: string, signal?: AbortSignal): Promise<Reference> {
    const abs = resolveAbsolute(projectID, name)
    if (!abs) throw new Error(`attachment ${projectID}/${name} is not resolvable`)
    return await withAttachmentPairLock(
      abs,
      async () => {
        try {
          return await readReferenceUnlocked(projectID, name, abs)
        } catch (error) {
          if (hasNodeErrorCode(error, "ENOENT") || hasNodeErrorCode(error, "ENOTDIR")) {
            throw new NotFoundError({ message: `Attachment not found: ${ROUTE_PREFIX}/${projectID}/${name}` })
          }
          throw error
        }
      },
      signal,
    )
  }

  /** Check the chunks actually supplied by the authorized text reader. */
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
      let reference: Reference
      try {
        reference = await readReferenceUnlocked(located.projectID, located.name, abs)
      } catch (error) {
        // A blob without its canonical metadata receipt is an unpublished partial
        // write (e.g. hard termination mid-publication), never a published asset.
        if (hasNodeErrorCode(error, "ENOENT") || hasNodeErrorCode(error, "ENOTDIR")) {
          throw new NotFoundError({ message: `Attachment not found: ${input.url}` })
        }
        throw error
      }
      let handle: fs.FileHandle
      try {
        handle = await fs.open(abs, "r")
      } catch (error) {
        if (hasNodeErrorCode(error, "ENOENT") || hasNodeErrorCode(error, "ENOTDIR")) {
          throw new NotFoundError({ message: `Attachment not found: ${input.url}` })
        }
        throw error
      }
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
        throw new MediaTypeConflictError({
          url: reference.url,
          publishedMime: reference.mime,
          requestedMime: input.mime,
          message: `Attachment ${reference.url} is already published as ${reference.mime}; requested ${input.mime}.`,
        })
      }
      await admitAttachmentBinding(abs)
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

  export async function readRepresentation(
    projectID: string,
    name: string,
    variant: ImageRenditionVariant | typeof ATTACHMENT_IMAGE_DISPLAY_VARIANT | "",
    signal?: AbortSignal,
  ): Promise<{ reference: Reference; bytes: Buffer } | Blob> {
    return content.readRepresentation(readVerifiedFile, () => attachmentNamespace(Database.Path()), projectID, name, variant, signal)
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
