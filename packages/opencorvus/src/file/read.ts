import { formatPatch, structuredPatch } from "diff"
import path from "path"
import fs from "fs"
import { Filesystem } from "../util/filesystem"
import { Instance } from "../project/instance"
import { Project } from "../project/project"
import { PromotionJournal } from "../project/promotion-journal"
import { decodeText, TextDecodingError } from "@opencorvus-ai/util/text-decoding"
import { baseMediaType, delimitedTextFormat } from "@opencorvus-ai/util/mime"
import { isDecodableText } from "@opencorvus-ai/util/text-mime"
import { Readable } from "node:stream"
import { isUtf8 } from "node:buffer"
import { Database, sql } from "../storage/db"
import { hostGit } from "../util/git"
import { AttachmentStore } from "../storage/attachment-store"
import { contentResourceID, contentRevision } from "./content-revision"
import { isMissingPathError, fileNotFound, assertAllowedFilePath, assertNotProtectedGitPath, realpathIfExists, statReadableFile, isImage, isImageByExtension, getImageMimeType, isTextByExtension, isTextByName, isBinaryByExtension, shouldEncode, assertReadableFile, fileInvalidPath, isPathAllowed, normalizeCanonicalPath, canonicalPath, canonicalEntryPath, resolveNativeRealpath, entryStamp } from "./paths"
import { Content, MAX_INLINE_READ_BYTES, log } from "./contracts"


async function readFileBytes(file: string, full: string): Promise<Buffer> {
  try {
    return await Filesystem.readBytes(full)
  } catch (error) {
    if (isMissingPathError(error)) throw fileNotFound({ path: file })
    throw error
  }
}

function fileAttachment(file: string, full: string) {
  const stored = AttachmentStore.nameFromAbsolutePath(Instance.project.id, full)
  if (!stored) return
  const { projectID, name } = stored
  function fail(error: unknown): never {
    if (isMissingPathError(error)) {
      throw fileNotFound({ path: file, message: `Attachment metadata not found for file: ${file}` })
    }
    throw error
  }
  return {
    metadata: () => AttachmentStore.readReference(projectID, name).catch(fail),
    read: (options: { maxBytes?: number; signal?: AbortSignal }) =>
      AttachmentStore.readVerifiedFile(projectID, name, options).catch(fail),
  }
}

function attachmentFilename(reference: AttachmentStore.Reference) {
  return reference.filename ?? AttachmentStore.displayFilename(reference)
}

/** An explicit original-file read, independent of preview encoding and models. */
export async function openDownload(file: string, signal?: AbortSignal, scope: "project" | "source" = "project") {
  let physical: string
  let canonicalNamePath: string | undefined
  if (scope === "source") {
    physical = await resolveSourceFilePath(file)
    canonicalNamePath = await resolveNativeRealpath(physical).catch(() => physical)
  } else {
    const full = path.resolve(Instance.directory, file)
    await assertAllowedFilePath({ file, fullPath: full })
    const resolved = await realpathIfExists(full)
    if (!resolved) throw fileNotFound({ path: file })
    await assertAllowedFilePath({ file, fullPath: resolved })
    physical = resolved
    const entry = await fs.promises.lstat(full, { bigint: true }).catch(() => undefined)
    canonicalNamePath = entry ? await canonicalEntryPath(full, entry) : undefined
  }
  await statReadableFile(file, physical)
  const attachment = fileAttachment(file, physical)
  if (attachment) {
    const { reference, bytes } = await attachment.read({ signal })
    signal?.throwIfAborted()
    let offset = 0
    const stream = new Readable({
      signal,
      read(size) {
        const chunk = bytes.subarray(offset, offset + size)
        offset += chunk.length
        this.push(chunk.length ? chunk : null)
      },
    })
    return { filename: attachmentFilename(reference), stream }
  }
  const filename = path.basename(canonicalNamePath ?? file)
  const handle = await fs.promises.open(physical, "r").catch((error) => {
    if (isMissingPathError(error)) throw fileNotFound({ path: file })
    throw error
  })
  try {
    if (!(await handle.stat()).isFile()) throw fileNotFound({ path: file, message: `File entry is not a file: ${file}` })
    return { filename, stream: handle.createReadStream({ signal }) }
  } catch (error) {
    await handle.close()
    throw error
  }
}

function isUtf8Text(bytes: Uint8Array): boolean {
  return isUtf8(bytes) && !bytes.includes(0)
}

export function assertLosslessEditableText(file: string, content: string): Buffer {
  if (!content.isWellFormed()) {
    throw fileInvalidPath({
      path: file,
      message: `Cannot save content as lossless UTF-8 text without null bytes: ${file}`,
    })
  }
  const bytes = Buffer.from(content, "utf8")
  if (!isUtf8Text(bytes) || bytes.toString("utf8") !== content) {
    throw fileInvalidPath({
      path: file,
      message: `Cannot save content as lossless UTF-8 text without null bytes: ${file}`,
    })
  }
  return bytes
}

function previewFormat(file: string, full: string, reference?: AttachmentStore.Reference): {
  kind: "text" | "base64" | "binary"
  mimeType?: string
} {
  if (reference) {
    const mimeType = baseMediaType(reference.mime)
    if (mimeType === "application/pdf" || (isImage(mimeType) && mimeType !== "image/svg+xml")) {
      return { kind: "base64", mimeType }
    }
    if (mimeType === "image/svg+xml" || isDecodableText(reference.mime, reference.filename)) {
      return { kind: "text", mimeType }
    }
    return mimeType === "application/octet-stream" ? { kind: "binary" } : { kind: "binary", mimeType }
  }
  const ext = path.extname(file).toLowerCase()
  if (ext === ".pdf") return { kind: "base64", mimeType: "application/pdf" }
  if (ext === ".svg") return { kind: "text", mimeType: "image/svg+xml" }
  if (isImageByExtension(file)) return { kind: "base64", mimeType: getImageMimeType(file) }
  const text = isTextByExtension(file) || isTextByName(file)
  if (!text && isBinaryByExtension(file)) return { kind: "binary" }
  const mimeType = Filesystem.mimeType(full)
  if (!text && shouldEncode(mimeType)) return { kind: isImage(mimeType) ? "base64" : "binary", mimeType }
  return { kind: "text", mimeType }
}

export async function readResolvedContent(file: string, full: string, identity?: string, entryPath?: string): Promise<Content> {
  const stat = await statReadableFile(file, full)
  await assertReadableFile(file, full)
  const entryIdentity = entryPath
    ? await fs.promises
        .lstat(entryPath, { bigint: true })
        .then((entry) => entryStamp(entry).entryIdentity)
        .catch(() => undefined)
    : undefined
  const entryIdentityField = entryIdentity ? { entryIdentity } : {}
  const attachment = fileAttachment(file, full)
  const oversized = stat.size > MAX_INLINE_READ_BYTES
  const snapshot = attachment && !oversized ? await attachment.read({ maxBytes: MAX_INLINE_READ_BYTES }) : undefined
  const reference = snapshot?.reference ?? await attachment?.metadata()
  if (reference && reference.size !== stat.size) throw new Error(`attachment blob does not match canonical metadata: ${reference.url}`)
  const label = reference && identity !== undefined ? { displayName: attachmentFilename(reference) } : {}
  const { kind, mimeType } = previewFormat(file, full, reference)
  if (oversized || kind === "binary") {
    return { type: "binary", content: "", sizeBytes: stat.size, ...(mimeType && { mimeType }), ...label, ...entryIdentityField }
  }

  const bytes = snapshot?.bytes ?? await readFileBytes(file, full)
  if (kind === "base64") {
    return { type: "text", content: bytes.toString("base64"), mimeType, encoding: "base64", ...label, ...entryIdentityField }
  }
  let content: string
  try {
    content = decodeText(bytes, reference?.mime, { ignoreBOM: true })
  } catch (error) {
    if (!(error instanceof TextDecodingError)) throw error
    return { type: "binary", content: "", sizeBytes: bytes.byteLength, decodeFailureEncoding: error.encoding.toUpperCase(), ...label, ...entryIdentityField }
  }
  if (content.includes("\0")) return { type: "binary", content: "", sizeBytes: bytes.byteLength, ...label, ...entryIdentityField }
  const text = {
    type: "text" as const,
    content,
    ...label,
    ...entryIdentityField,
    ...((delimitedTextFormat(mimeType) || mimeType === "image/svg+xml") && { mimeType }),
  }
  if (reference || identity === undefined || !isUtf8Text(bytes) || !(await isTargetWritable(full, stat))) return text
  return { ...text, revision: contentRevision(identity, bytes), resourceID: contentResourceID(identity) }
}

export async function readSource(file: string): Promise<Content> {
  using _ = log.time("read-source", { file })
  return readResolvedContent(file, await resolveSourceFilePath(file))
}

async function hasPersistedSourceCitation(
  projectID: string,
  candidateKeys: ReadonlySet<string>,
): Promise<boolean> {
  const rows = Database.use((db) =>
    db.all<{ cited_path: string }>(sql`
      SELECT DISTINCT json_extract(p.data, '$.path') AS cited_path
      FROM part p
      INNER JOIN message m ON m.id = p.message_id
      INNER JOIN session s ON s.id = m.session_id
      WHERE s.project_id = ${projectID}
        AND json_extract(p.data, '$.type') = 'source-file'
        AND json_type(p.data, '$.path') = 'text'
        AND NOT EXISTS (
          SELECT 1
          FROM protocol_event d
          WHERE d.aggregate_type = 'session'
            AND d.aggregate_id = s.id
            AND d.type = 'session.deleted'
        )
    `),
  )
  for (const row of rows) {
    if (typeof row.cited_path !== "string" || !row.cited_path) continue
    const resolvedCited = path.resolve(row.cited_path)
    if (candidateKeys.has(Filesystem.normalizeForCompare(resolvedCited))) return true
    const physicalCited = await realpathIfExists(resolvedCited)
    if (physicalCited && candidateKeys.has(Filesystem.normalizeForCompare(physicalCited))) return true
  }
  return false
}

async function resolveSourceFilePath(file: string): Promise<string> {
  if (file.includes("\0")) {
    throw fileInvalidPath({ path: file, message: `File path contains a null byte: ${file}` })
  }
  if (!path.isAbsolute(file)) {
    throw fileInvalidPath({ path: file, message: `Source file path must be absolute: ${file}` })
  }
  const requested = path.resolve(file)
  assertNotProtectedGitPath(file, requested)
  const source = await PromotionJournal.resolveSourcePath({
    projectID: Instance.project.id,
    projectGeneration: Instance.projectGeneration,
    worktree: Instance.worktree,
    file: requested,
  })
  assertNotProtectedGitPath(file, source)
  const physical = await realpathIfExists(source)
  if (!physical) {
    if (await isPathAllowed(source)) throw fileNotFound({ path: file })
    throw fileInvalidPath({
      path: file,
      message: `Access denied: source file is outside the project workspace and has no persisted citation: ${file}`,
    })
  }
  assertNotProtectedGitPath(file, physical)
  if (await isPathAllowed(physical)) return physical
  const candidateKeys = new Set([
    Filesystem.normalizeForCompare(requested),
    Filesystem.normalizeForCompare(source),
    Filesystem.normalizeForCompare(physical),
  ])
  if (await hasPersistedSourceCitation(Instance.project.id, candidateKeys)) {
    return physical
  }
  throw fileInvalidPath({
    path: file,
    message: `Access denied: source file is outside the project workspace and has no persisted citation: ${file}`,
  })
}

async function canonicalGitPath(full: string): Promise<string> {
  const resolveNative = async (target: string) => {
    if (process.platform === "win32" && typeof fs.realpathSync.native === "function") {
      try {
        return fs.realpathSync.native(target)
      } catch {
        return await Filesystem.realpath(target)
      }
    }
    return await Filesystem.realpath(target)
  }
  const [canonicalWorktree, canonicalTarget] = await Promise.all([
    resolveNative(Instance.worktree).catch(() => Instance.worktree),
    resolveNative(full).catch(() => full),
  ])
  return path.relative(canonicalWorktree, canonicalTarget).split(path.sep).join("/")
}

async function readGitFileBaseline(file: string, full: string): Promise<string | undefined> {
  const gitPath = await canonicalGitPath(full)
  const git = async (args: string[], operation: string) => {
    const result = await hostGit(["--literal-pathspecs", "-c", "core.fsmonitor=false", ...args], {
      cwd: Instance.worktree,
      timeoutProfile: "default",
    })
    if (result.exitCode !== 0) {
      throw new Error(
        `Git ${operation} failed for file ${file}: ${result.stderr.toString().trim() || `exit ${result.exitCode}`}`,
      )
    }
    return result.text()
  }
  const status = await git(
    ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=no", "--", gitPath],
    "file status",
  )
  const records = status.split("\0")
  if (records.pop() !== "") throw new Error(`Invalid Git file status for ${file}: unterminated record`)
  let head: string | undefined
  let changed = false
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!
    if (record.startsWith("# ")) {
      const separator = record.indexOf(" ", 2)
      if (separator < 0) throw new Error(`Invalid Git file status header for ${file}`)
      if (record.slice(2, separator) === "branch.oid") {
        const value = record.slice(separator + 1)
        if (head !== undefined || (value !== "(initial)" && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))) {
          throw new Error(`Invalid Git HEAD status for ${file}`)
        }
        head = value
      }
      continue
    }
    const kind = record.slice(0, 2)
    const fields = kind === "1 " ? 8 : kind === "2 " ? 9 : kind === "u " ? 10 : kind === "? " || kind === "! " ? 1 : 0
    if (!fields) throw new Error(`Invalid Git file status entry for ${file}`)
    let pathStart = 0
    for (let field = 0; field < fields; field++) {
      const separator = record.indexOf(" ", pathStart)
      if (separator <= pathStart) throw new Error(`Invalid Git file status fields for ${file}`)
      pathStart = separator + 1
    }
    const currentPath = record.slice(pathStart)
    if (!currentPath) throw new Error(`Invalid Git file status path for ${file}`)
    let originalPath: string | undefined
    if (kind === "2 ") {
      originalPath = records[++index]
      if (!originalPath) throw new Error(`Invalid Git rename source for ${file}`)
    }
    if (kind !== "? " && kind !== "! " && (currentPath === gitPath || originalPath === gitPath)) changed = true
  }
  if (head === undefined) throw new Error(`Git file status omitted HEAD for ${file}`)
  if (!changed) return undefined
  // The protocol identifies an unborn branch; a failed object read does not.
  if (head === "(initial)") return ""
  const tree = await git(["ls-tree", "-z", "--full-tree", head, "--", gitPath], "file tree read")
  const entries = tree.split("\0")
  if (entries.pop() !== "") throw new Error(`Invalid Git file tree for ${file}`)
  let object: string | null | undefined
  for (const entry of entries) {
    const separator = entry.indexOf("\t")
    if (separator < 0) throw new Error(`Invalid Git file tree entry for ${file}`)
    if (entry.slice(separator + 1) !== gitPath) continue
    const [mode, type, candidate, extra] = entry.slice(0, separator).split(" ")
    if (
      object !== undefined ||
      extra !== undefined ||
      !candidate ||
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(candidate)
    ) {
      throw new Error(`Invalid Git HEAD file entry: ${file}`)
    }
    if (type === "blob" && (mode === "100644" || mode === "100755" || mode === "120000")) {
      object = candidate
    } else if ((type === "tree" && mode === "040000") || (type === "commit" && mode === "160000")) {
      object = null
    } else {
      throw new Error(`Invalid Git HEAD file mode and type: ${file}`)
    }
  }
  // A successful tree query proves whether an old file blob existed at this path.
  return object == null ? "" : git(["cat-file", "blob", object], "file blob read")
}

export async function read(file: string, options: { includeDiff?: boolean } = {}): Promise<Content> {
  using _ = log.time("read", { file })
  const full = path.join(Instance.directory, file)
  await assertAllowedFilePath({ file, fullPath: full })

  const physical = await realpathIfExists(full)
  if (!physical) throw fileNotFound({ path: file })
  if (!(await isPathAllowed(physical))) {
    throw fileInvalidPath({ path: file, message: `Access denied: path escapes project directory` })
  }
  const result = await readResolvedContent(file, physical, normalizeCanonicalPath(physical), full)
  if (options.includeDiff === false || result.type !== "text" || result.encoding || result.revision === undefined) return result
  const content = result.content

  if (Project.isGitRepo(Instance.directory)) {
    const original = await readGitFileBaseline(file, physical)
    if (original !== undefined) {
      const patch = structuredPatch(file, file, original, content, "old", "new", {
        context: Infinity,
      })
      const diff = formatPatch(patch)
      return { ...result, patch, diff }
    }
  }
  return result
}

export function readOnlyFile(file: string, reason: "read_only" | "managed_attachment" = "read_only") {
  return fileInvalidPath({ path: file, reason, message: `Cannot edit read-only file: ${file}` })
}

/** Single source of truth for editability across read projections and write admission. */
export async function isTargetWritable(
  target: string,
  existingStat?: fs.Stats | fs.BigIntStats,
  options?: { allowMissing?: boolean },
): Promise<boolean> {
  if (AttachmentStore.nameFromAbsolutePath(Instance.project.id, target)) return false
  let info = existingStat
  if (!info) {
    try {
      info = await fs.promises.stat(target)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (code === "ENOENT") return options?.allowMissing === true
      if (code === "EACCES" || code === "EPERM") return false
      throw error
    }
  }
  if ((Number(info.mode) & 0o222) === 0) return false
  try {
    await fs.promises.access(target, fs.constants.W_OK)
    return true
  } catch {
    return false
  }
}

/** Published originals and read-only targets remain immutable even when the caller can write their parent directory. */
export async function assertEditableTarget(
  file: string,
  physical?: string,
  options?: { allowMissing?: boolean },
) {
  const target = physical ?? await canonicalPath(file)
  if (AttachmentStore.nameFromAbsolutePath(Instance.project.id, target)) {
    throw readOnlyFile(file, "managed_attachment")
  }
  if (!(await isTargetWritable(target, undefined, options))) throw readOnlyFile(file, "read_only")
}
