import path from "path"
import fs from "fs"
import ignore from "ignore"
import { Filesystem } from "../util/filesystem"
import { hostGit } from "../util/git"
import { physicalEntryIdentity, readFileEntry, sameFileEntry } from "../util/file-entry"
import { filePositionKey, walkFileAccess } from "../util/file-access"
import { verifyRelocationTargets, type RelocationTree } from "../util/file-relocation"
import { Instance } from "../project/instance"
import { createInstanceState } from "../project/instance-state"
import { Project } from "../project/project"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { log, UploadInvalidNameError, InvalidPathError, UploadFile, UploadInvalidContentError, UploadConflictError, ConflictError, EntryNotFoundError, Node, DeleteRequest, EntryChangedError } from "./contracts"


const binaryExtensions = new Set([
  "exe",
  "dll",
  "pdb",
  "bin",
  "so",
  "dylib",
  "o",
  "a",
  "lib",
  "wav",
  "mp3",
  "ogg",
  "oga",
  "ogv",
  "ogx",
  "flac",
  "aac",
  "wma",
  "m4a",
  "weba",
  "mp4",
  "avi",
  "mov",
  "wmv",
  "flv",
  "webm",
  "mkv",
  "zip",
  "tar",
  "gz",
  "gzip",
  "bz",
  "bz2",
  "bzip",
  "bzip2",
  "7z",
  "rar",
  "xz",
  "lz",
  "z",
  "pdf",
  "doc",
  "docx",
  "ppt",
  "pptx",
  "xls",
  "xlsx",
  "dmg",
  "iso",
  "img",
  "vmdk",
  "ttf",
  "otf",
  "woff",
  "woff2",
  "eot",
  "sqlite",
  "db",
  "mdb",
  "apk",
  "ipa",
  "aab",
  "xapk",
  "app",
  "pkg",
  "deb",
  "rpm",
  "snap",
  "flatpak",
  "appimage",
  "msi",
  "msp",
  "jar",
  "war",
  "ear",
  "class",
  "kotlin_module",
  "dex",
  "vdex",
  "odex",
  "oat",
  "art",
  "wasm",
  "wat",
  "bc",
  "ll",
  "s",
  "ko",
  "sys",
  "drv",
  "efi",
  "rom",
  "com",
  "cmd",
  "ps1",
  "sh",
  "bash",
  "zsh",
  "fish",
])

const imageExtensions = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "webp",
  "ico",
  "tif",
  "tiff",
  "svgz",
  "avif",
  "apng",
  "jxl",
  "heic",
  "heif",
  "raw",
  "cr2",
  "nef",
  "arw",
  "dng",
  "orf",
  "raf",
  "pef",
  "x3f",
])

const textExtensions = new Set([
  "ts",
  "tsx",
  "mts",
  "cts",
  "mtsx",
  "ctsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "psm1",
  "cmd",
  "bat",
  "json",
  "jsonc",
  "json5",
  "yaml",
  "yml",
  "toml",
  "md",
  "mdx",
  "txt",
  "xml",
  "svg",
  "html",
  "htm",
  "css",
  "scss",
  "sass",
  "less",
  "graphql",
  "gql",
  "sql",
  "ini",
  "cfg",
  "conf",
  "env",
])

const textNames = new Set([
  "dockerfile",
  "makefile",
  ".gitignore",
  ".gitattributes",
  ".editorconfig",
  ".npmrc",
  ".nvmrc",
  ".prettierrc",
  ".eslintrc",
])

export function isImageByExtension(filepath: string): boolean {
  const ext = path.extname(filepath).toLowerCase().slice(1)
  return imageExtensions.has(ext)
}

export function isTextByExtension(filepath: string): boolean {
  const ext = path.extname(filepath).toLowerCase().slice(1)
  return textExtensions.has(ext)
}

export function isTextByName(filepath: string): boolean {
  const name = path.basename(filepath).toLowerCase()
  return textNames.has(name)
}

export function getImageMimeType(filepath: string): string {
  const ext = path.extname(filepath).toLowerCase().slice(1)
  const mimeTypes: Record<string, string> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    bmp: "image/bmp",
    webp: "image/webp",
    ico: "image/x-icon",
    tif: "image/tiff",
    tiff: "image/tiff",
    svg: "image/svg+xml",
    svgz: "image/svg+xml",
    avif: "image/avif",
    apng: "image/apng",
    jxl: "image/jxl",
    heic: "image/heic",
    heif: "image/heif",
  }
  return mimeTypes[ext] || "image/" + ext
}

export function isBinaryByExtension(filepath: string): boolean {
  const ext = path.extname(filepath).toLowerCase().slice(1)
  return binaryExtensions.has(ext)
}

export function isImage(mimeType: string): boolean {
  return mimeType.startsWith("image/")
}

export function shouldEncode(mimeType: string): boolean {
  const type = mimeType.toLowerCase()
  log.info("shouldEncode", { type })
  if (!type) return false

  if (type.startsWith("text/")) return false
  if (type.includes("charset=")) return false

  const parts = type.split("/", 2)
  const top = parts[0]

  const tops = ["image", "audio", "video", "font", "model", "multipart"]
  if (tops.includes(top)) return true

  return false
}

export function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    ((error as { code?: unknown }).code === "ENOENT" || (error as { code?: unknown }).code === "ENOTDIR")
  )
}

export async function realpathIfExists(input: string): Promise<string | undefined> {
  try {
    return await Filesystem.realpath(input)
  } catch (error) {
    if (isMissingPathError(error)) return undefined
    throw error
  }
}

export function normalizeCanonicalPath(input: string): string {
  let normalized = Filesystem.trimTrailingSeparators(path.normalize(input))
  normalized = Filesystem.normalizePath(normalized)
  if (process.platform === "win32") normalized = normalized.toLowerCase()
  return normalized
}

export async function canonicalPath(input: string) {
  const absolute = path.resolve(input)
  const exact = await realpathIfExists(absolute)
  if (exact) return normalizeCanonicalPath(exact)

  const suffix: string[] = []
  let current = absolute
  while (true) {
    const parent = path.dirname(current)
    const name = path.basename(current)
    if (name) suffix.unshift(name)
    if (parent === current) return normalizeCanonicalPath(absolute)
    current = parent
    const existingParent = await realpathIfExists(current)
    if (existingParent) return normalizeCanonicalPath(path.join(existingParent, ...suffix))
  }
}

export function isWithin(base: string, target: string) {
  const separator = base.startsWith("/") ? "/" : path.sep
  return target === base || target.startsWith(base.endsWith(separator) ? base : base + separator)
}

export async function isPathAllowed(input: string) {
  const [target, directory] = await Promise.all([canonicalPath(input), canonicalPath(Instance.directory)])
  if (isWithin(directory, target)) return true
  const worktree = await canonicalPath(Instance.worktree)
  return isWithin(worktree, target)
}

const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/
const MAX_FILE_COMPONENT_LENGTH = 255

export function isPathTooLongError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENAMETOOLONG"
  )
}

export function entryNameKey(name: string): string {
  return process.platform === "win32" ? name.toLowerCase() : name
}

function assertEntryBasename(input: { name: string; label: string; error: "upload" | "file" }): string {
  const { name, label, error } = input
  const createError = (message: string) => {
    if (error === "upload") {
      return new UploadInvalidNameError({ name, message })
    }
    return new InvalidPathError({ path: name, message })
  }
  if (name.length > MAX_FILE_COMPONENT_LENGTH) {
    throw createError(`${label} name exceeds maximum length (${MAX_FILE_COMPONENT_LENGTH}): ${name}`)
  }
  if (!name.isWellFormed()) {
    throw createError(`${label} name contains invalid lone UTF-16 surrogates: ${name}`)
  }
  switch (classifyEntryBasename(name, process.platform === "win32")) {
    case "empty":
      throw createError(`Invalid ${label} name: ${name || "(empty)"}`)
    case "path":
      throw createError(`${label} name must be a basename: ${name}`)
    case "windows-invalid":
      throw createError(`${label} name is invalid on Windows: ${name}`)
    case "windows-reserved":
      throw createError(`${label} name is reserved on Windows: ${name}`)
    case "valid":
      return name
  }
}

export function assertUploadFileName(name: string): string {
  return assertEntryBasename({ name, label: "uploaded file", error: "upload" })
}

function assertFileEntryName(name: string): string {
  return assertEntryBasename({ name, label: "file entry", error: "file" })
}

export function decodeUploadedBase64(file: UploadFile): Buffer {
  if (file.contentBase64.length > 0 && !base64Pattern.test(file.contentBase64)) {
    throw new UploadInvalidContentError({
      name: file.name,
      message: `Uploaded file content is not standard base64: ${file.name}`,
    })
  }
  return Buffer.from(file.contentBase64, "base64")
}

export function writeFileConflict(input: { path: string }): InstanceType<typeof UploadConflictError> {
  return new UploadConflictError({
    path: input.path,
    message: `Upload destination already exists: ${input.path}`,
  })
}

export function fileConflict(input: { path: string; message?: string }): InstanceType<typeof ConflictError> {
  return new ConflictError({
    path: input.path,
    message: input.message ?? `File destination already exists: ${input.path}`,
  })
}

export function fileNotFound(input: { path: string; message?: string }): InstanceType<typeof EntryNotFoundError> {
  return new EntryNotFoundError({
    path: input.path,
    message: input.message ?? `File entry not found: ${input.path}`,
  })
}

export function fileInvalidPath(input: {
  path: string
  message?: string
  reason?: "read_only" | "managed_attachment"
}): InstanceType<typeof InvalidPathError> {
  return new InvalidPathError({
    path: input.path,
    message: input.message ?? `Invalid file path: ${input.path}`,
    ...(input.reason ? { reason: input.reason } : {}),
  })
}

export async function statReadableFile(file: string, full: string): Promise<fs.Stats> {
  let stat: fs.Stats
  try {
    stat = await fs.promises.stat(full)
  } catch (error) {
    if (isMissingPathError(error)) throw fileNotFound({ path: file })
    throw error
  }
  if (!stat.isFile()) {
    throw fileNotFound({ path: file, message: `File entry is not a file: ${file}` })
  }
  return stat
}

export async function assertReadableFile(file: string, full: string): Promise<void> {
  try {
    await fs.promises.access(full, fs.constants.R_OK)
  } catch (error) {
    if (isMissingPathError(error)) throw fileNotFound({ path: file })
    throw error
  }
}

export function relativePathFor(fullPath: string): string {
  return path.relative(Instance.directory, fullPath).split(path.sep).join("/")
}

const PROTECTED_GIT_SEGMENT = /^\.git[ .]*$/i

export function hasProtectedGitSegment(filePath: string): boolean {
  for (const segment of filePath.split(/[\\/]+/)) {
    if (segment && PROTECTED_GIT_SEGMENT.test(segment)) return true
  }
  return false
}

export function assertNotProtectedGitPath(file: string, resolvedPath?: string): void {
  if (hasProtectedGitSegment(file)) {
    throw fileInvalidPath({
      path: file,
      message: `Access denied: .git internals cannot be accessed or modified: ${file}`,
    })
  }
  if (resolvedPath) {
    for (const root of [Instance.directory, Instance.worktree]) {
      const rel = path.relative(root, resolvedPath)
      if (rel && !rel.startsWith("..") && !path.isAbsolute(rel) && hasProtectedGitSegment(rel)) {
        throw fileInvalidPath({
          path: file,
          message: `Access denied: .git internals cannot be accessed or modified: ${file}`,
        })
      }
    }
  }
}

function assertValidRelativePathComponents(file: string): void {
  if (process.platform === "win32" && /^[A-Za-z]:/.test(file)) {
    throw fileInvalidPath({ path: file, message: `File path must not contain a Windows drive prefix: ${file}` })
  }
  for (const segment of file.split(/[\\/]+/)) {
    if (!segment || segment === "." || segment === "..") continue
    if (PROTECTED_GIT_SEGMENT.test(segment)) {
      throw fileInvalidPath({
        path: file,
        message: `Access denied: .git internals cannot be accessed or modified: ${file}`,
      })
    }
    assertFileEntryName(segment)
  }
}

export function basenameForEntry(file: string): string {
  assertValidRelativePathComponents(file)
  return assertFileEntryName(path.basename(file))
}

function parentRelativePath(file: string): string {
  const parent = path.dirname(file)
  return parent === "." ? "" : parent
}

export async function assertAllowedFilePath(input: { file: string; fullPath: string }): Promise<void> {
  if (!input.file.trim()) {
    throw fileInvalidPath({ path: input.file, message: `File path cannot be empty` })
  }
  if (path.isAbsolute(input.file)) {
    throw fileInvalidPath({ path: input.file, message: `File path must be project-relative: ${input.file}` })
  }
  if (input.file.includes("\0")) {
    throw fileInvalidPath({ path: input.file, message: `File path contains a null byte: ${input.file}` })
  }
  if (/[\\/]$/.test(input.file)) {
    throw fileInvalidPath({ path: input.file, message: `File path must not end with a path separator: ${input.file}` })
  }
  assertValidRelativePathComponents(input.file)
  if (!(await isPathAllowed(input.fullPath))) {
    throw fileInvalidPath({ path: input.file, message: `Access denied: path escapes project directory` })
  }
  assertNotProtectedGitPath(input.file, input.fullPath)
}

export async function assertExistingParent(input: { file: string; fullPath: string }): Promise<void> {
  const parent = path.dirname(input.fullPath)
  if (!(await isPathAllowed(parent))) {
    throw fileInvalidPath({ path: input.file, message: `Access denied: parent path escapes project directory` })
  }
  const parentStat = await fs.promises.stat(parent).catch((error) => {
    if (isMissingPathError(error)) return undefined
    throw error
  })
  if (!parentStat?.isDirectory()) {
    throw fileInvalidPath({
      path: input.file,
      message: `Parent directory does not exist: ${parentRelativePath(input.file) || "."}`,
    })
  }
}

export async function assertFileMutationPaths(input: {
  action: "copy" | "move" | "delete"
  source: { file: string; fullPath: string }
  target?: { file: string; fullPath: string }
}): Promise<fs.BigIntStats> {
  const rootError = () =>
    fileInvalidPath({
      path: input.source.file,
      message: `Cannot ${input.action} the project root from the file browser`,
    })
  if (!input.source.file.trim()) throw rootError()
  if (input.target) basenameForEntry(input.target.file)
  if (input.action === "delete") {
    if (input.source.file.includes("\0")) {
      throw fileInvalidPath({ path: input.source.file, message: "Invalid path: NUL byte is not allowed" })
    }
    assertNotProtectedGitPath(input.source.file, input.source.fullPath)
    const parentAllowed = await isPathAllowed(path.dirname(input.source.fullPath))
    if (!parentAllowed) {
      throw fileInvalidPath({ path: input.source.file, message: "Access denied: path escapes project directory" })
    }
  } else {
    await assertAllowedFilePath(input.source)
  }
  if (input.target) {
    await assertAllowedFilePath(input.target)
    await assertExistingParent(input.target)
  }

  const roots = [Instance.directory, Instance.worktree]
  if (roots.some((root) => path.relative(root, input.source.fullPath) === "")) throw rootError()
  const entry = await fs.promises.lstat(input.source.fullPath, { bigint: true }).catch((error) => {
    if (isMissingPathError(error)) throw fileNotFound({ path: input.source.file })
    throw error
  })
  // Use the actual operation path: a terminal link is an entry, while an ancestor link can re-enter a root.
  if (entry.isSymbolicLink()) return entry
  if (input.action === "delete") {
    await assertAllowedFilePath(input.source)
  }
  const [source, ...physicalRoots] = await Promise.all([
    canonicalPath(input.source.fullPath),
    ...roots.map((root) => canonicalPath(root)),
  ])
  if (physicalRoots.includes(source)) throw rootError()
  return entry
}

export async function assertMoveDestinationIndependent(input: {
  sourceFile: string
  sourceFull: string
  sourceEntry: fs.BigIntStats
  targetFull: string
  targetFile: string
}): Promise<void> {
  const source = await readFileEntry(input.sourceFull, input.sourceEntry).catch((error) => {
    if (isMissingPathError(error)) throw fileNotFound({ path: input.sourceFile })
    throw error
  })
  try {
    const results = await walkFileAccess(path.dirname(input.targetFull), {
      observe(entry) {
        if (sameFileEntry(source, entry))
          throw fileInvalidPath({
            path: input.targetFile,
            message: `Destination parent depends on the source entry being moved: ${input.targetFile}`,
          })
      },
    })
    if (results.some((result) => !result.entry?.stat.isDirectory()))
      throw Object.assign(new Error("Missing move destination parent"), { code: "ENOENT" })
  } catch (error) {
    if (isMissingPathError(error)) {
      throw fileInvalidPath({
        path: input.targetFile,
        message: `Parent directory does not exist: ${parentRelativePath(input.targetFile) || "."}`,
      })
    }
    throw error
  }
}

// Use the physical entry, including a dangling link. Content edits do not
// replace an inode. A different birth time distinguishes reused inode numbers.
export function entryStamp(entry: fs.BigIntStats): Pick<Node, "entryKind" | "entryIdentity"> {
  return {
    entryKind: entry.isSymbolicLink() ? "symlink" : entry.isDirectory() ? "directory" : "file",
    entryIdentity: physicalEntryIdentity(entry),
  }
}

export function checkEntry(input: DeleteRequest, entry: fs.BigIntStats) {
  const stamp = entryStamp(entry)
  if (stamp.entryKind !== input.expectedEntryKind || stamp.entryIdentity !== input.expectedEntryIdentity)
    throw new EntryChangedError({ path: input.path, message: `File entry changed since selection: ${input.path}` })
}

export function isObservedFileEntryChangedError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "ERR_FILE_ENTRY_CHANGED")
}

export function fileEntryChanged(input: { path: string; message?: string }) {
  return new EntryChangedError({
    path: input.path,
    message: input.message ?? `File entry changed since selection: ${input.path}`,
  })
}

export async function recheckEntry(input: DeleteRequest, full: string) {
  const entry = await fs.promises.lstat(full, { bigint: true }).catch((error) => {
    if (isMissingPathError(error)) throw fileNotFound({ path: input.path })
    throw error
  })
  checkEntry(input, entry)
}

export function nodeForEntry(
  fullPath: string,
  entry: fs.BigIntStats,
  ignored: (fullPath: string, directory: boolean) => boolean,
): Node {
  const directory = entry.isDirectory()
  return {
    ...entryStamp(entry),
    name: path.basename(fullPath),
    path: relativePathFor(fullPath),
    absolute: fullPath,
    type: directory ? "directory" : "file",
    ignored: ignored(fullPath, directory),
  }
}

export async function stat(file: string): Promise<Node> {
  const fullPath = path.join(Instance.directory, file)
  await assertAllowedFilePath({ file, fullPath })
  return nodeForPath(fullPath)
}

export async function resolveNativeRealpath(target: string): Promise<string> {
  if (typeof fs.realpath.native === "function") {
    return new Promise<string>((resolve, reject) => {
      fs.realpath.native(target, (error, resolved) => {
        if (error) reject(error)
        else resolve(resolved)
      })
    })
  }
  return fs.promises.realpath(target)
}

export async function canonicalEntryPath(fullPath: string, entry: fs.BigIntStats): Promise<string> {
  if (entry.isSymbolicLink()) {
    const parent = path.dirname(fullPath)
    const base = path.basename(fullPath)
    const [canonicalParent, entries] = await Promise.all([
      fs.promises
        .lstat(parent, { bigint: true })
        .then((parentStat) => canonicalEntryPath(parent, parentStat))
        .catch(() => parent),
      fs.promises.readdir(parent).catch(() => [] as string[]),
    ])
    const baseKey = entryNameKey(base)
    const matched = entries.find((candidate) => entryNameKey(candidate) === baseKey) ?? base
    return path.join(canonicalParent, matched)
  }
  try {
    const [canonicalRoot, canonicalTarget] = await Promise.all([
      resolveNativeRealpath(Instance.directory),
      resolveNativeRealpath(fullPath),
    ])
    const rel = path.relative(canonicalRoot, canonicalTarget)
    if (rel === "") return Instance.directory
    if (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) {
      return path.join(Instance.directory, rel)
    }
  } catch {
    // Fall through to caller-supplied path when native realpath is unavailable.
  }
  return fullPath
}

export async function nodeForPath(fullPath: string): Promise<Node> {
  const entry = await fs.promises.lstat(fullPath, { bigint: true }).catch((error) => {
    if (isMissingPathError(error)) throw fileNotFound({ path: relativePathFor(fullPath) })
    throw error
  })
  const canonical = await canonicalEntryPath(fullPath, entry)
  const ignored = await createIgnoreMatcher(path.dirname(canonical))
  return nodeForEntry(canonical, entry, ignored)
}

export async function assertRelocatedSymlinkTargetsAllowed(input: {
  file: string
  tree: RelocationTree
  phase: "source" | "future"
  targetRoot?: string
  retire?: RelocationTree
}): Promise<void> {
  const roots = await Promise.all([canonicalPath(Instance.directory), canonicalPath(Instance.worktree)])
  await verifyRelocationTargets({
    ...input,
    allowed: (position) => roots.some((root) => isWithin(root, filePositionKey(position))),
    fail: (error) =>
      fileInvalidPath({
        path: error.file,
        message:
          error.reason === "outside"
            ? error.phase === "source"
              ? `Cannot relocate symlink target outside the project directory: ${error.file}`
              : `Relocated symlink would escape the project directory: ${error.file}`
            : error.reason === "changed"
              ? `File entry changed while verifying relocation: ${error.file}`
              : error.possible
                ? `Cannot verify recursive future file access: ${error.file}`
                : `Cannot relocate recursive symlink target: ${error.file}`,
      }),
  })
}

export async function validateCopiedTree(source: string, target: string): Promise<void> {
  const [sourceStat, targetStat] = await Promise.all([
    fs.promises.lstat(source, { bigint: true }),
    fs.promises.lstat(target, { bigint: true }),
  ])
  if (
    sourceStat.isDirectory() !== targetStat.isDirectory() ||
    sourceStat.isFile() !== targetStat.isFile() ||
    sourceStat.isSymbolicLink() !== targetStat.isSymbolicLink()
  ) {
    throw new Error(`File.copy publication type mismatch: ${source} -> ${target}`)
  }
  if (sourceStat.isSymbolicLink()) {
    const [sourceEntry, targetEntry] = await Promise.all([
      readFileEntry(source, sourceStat),
      readFileEntry(target, targetStat),
    ])
    if (sourceEntry.link !== targetEntry.link)
      throw new Error(`File.copy symlink creation type mismatch: ${source} -> ${target}`)
    const [sourceLink, targetLink] = await Promise.all([fs.promises.readlink(source), fs.promises.readlink(target)])
    if (sourceLink !== targetLink) throw new Error(`File.copy symlink mismatch: ${source} -> ${target}`)
    return
  }
  if (sourceStat.isFile()) {
    const [sourceBytes, targetBytes] = await Promise.all([fs.promises.readFile(source), fs.promises.readFile(target)])
    if (!sourceBytes.equals(targetBytes)) throw new Error(`File.copy byte mismatch: ${source} -> ${target}`)
    return
  }
  if (!sourceStat.isDirectory()) return
  const [sourceEntries, targetEntries] = await Promise.all([fs.promises.readdir(source), fs.promises.readdir(target)])
  sourceEntries.sort()
  targetEntries.sort()
  if (
    sourceEntries.length !== targetEntries.length ||
    sourceEntries.some((entry, index) => entry !== targetEntries[index])
  ) {
    throw new Error(`File.copy directory entry mismatch: ${source} -> ${target}`)
  }
  for (const entry of sourceEntries) {
    await validateCopiedTree(path.join(source, entry), path.join(target, entry))
  }
}

const IGNORE_FILE_NAMES = [".rgignore", ".ignore", ".gitignore"] as const

// Resolve linked Git metadata once per instance. Always read the current rules.
const gitExcludePath = createInstanceState(
  async () => {
    const cwd = Instance.worktree
    const result = await hostGit(["rev-parse", "--git-path", "info/exclude"], { cwd, timeoutProfile: "fast" })
    if (result.exitCode !== 0) throw new Error("Cannot resolve Git info/exclude: " + result.stderr.toString().trim())
    return path.resolve(cwd, result.text().replace(/\r?\n$/, ""))
  },
  undefined,
  "file-git-exclude-path",
)

export async function createIgnoreMatcher(parentPath: string): Promise<(fullPath: string, directory: boolean) => boolean> {
  const isGitRepo = Project.isGitRepo(Instance.directory)
  const worktree = Filesystem.normalizeWindowsPath(isGitRepo ? Instance.worktree : Instance.directory)
  const parent = Filesystem.normalizeWindowsPath(parentPath)
  let root: { origin: string; offset: string } | null = { origin: worktree, offset: "" }
  if (!Filesystem.contains(worktree, parent)) {
    const physicalWorktree = await Filesystem.realpath(worktree)
    root = null
    let current = parent
    while (true) {
      const physical = await Filesystem.realpath(current)
      if (!Filesystem.contains(physicalWorktree, physical)) break
      root = { origin: current, offset: path.relative(physicalWorktree, physical) }
      const ancestor = path.dirname(current)
      if (ancestor === current) break
      current = ancestor
    }
  }

  const coordinateFor = (fullPath: string): string | null => {
    const full = Filesystem.normalizeWindowsPath(fullPath)
    let coordinate: string
    if (Filesystem.contains(worktree, full)) {
      coordinate = path.relative(worktree, full)
    } else {
      if (root === null) return null
      const suffix = path.relative(root.origin, full)
      coordinate = root.offset ? path.join(root.offset, suffix) : suffix
    }
    return coordinate === "" ? null : coordinate.replace(/\\/g, "/")
  }

  const parentCoordinate = coordinateFor(parent)
  const dirPrefixes = [""]
  if (parentCoordinate) {
    let prefix = ""
    for (const segment of parentCoordinate.split("/").filter(Boolean)) {
      prefix = prefix ? `${prefix}/${segment}` : segment
      dirPrefixes.push(prefix)
    }
  }

  const layers: Array<{ prefix: string; matcher: ReturnType<typeof ignore> }> = []
  async function loadRules(prefix: string, file: string) {
    try {
      const text = await Filesystem.readText(file)
      if (text) layers.push({ prefix, matcher: ignore({ ignorecase: false }).add(text) })
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code
      if (!isMissingPathError(error) && code !== "EISDIR") throw error
    }
  }

  // ripgrep chooses the family first, then the nearest matching file in that family.
  dirPrefixes.reverse()
  const ignoreNames = isGitRepo ? IGNORE_FILE_NAMES : ([".rgignore", ".ignore"] as const)
  for (const name of ignoreNames) {
    for (const prefix of dirPrefixes) await loadRules(prefix, path.join(worktree, prefix, name))
  }
  if (isGitRepo) await loadRules("", await gitExcludePath())

  if (layers.length === 0) return () => false

  const isIgnoredCoordinate = (coordinate: string, directory: boolean): boolean => {
    const segments = coordinate.split("/").filter(Boolean)
    if (segments.length === 0) return false
    // Git and ripgrep never descend into an already-ignored ancestor directory.
    for (let depth = 1; depth < segments.length; depth++) {
      const ancestor = segments.slice(0, depth).join("/")
      if (evaluateLayers(ancestor, true)) return true
    }
    return evaluateLayers(coordinate, directory)
  }

  const evaluateLayers = (coordinate: string, directory: boolean): boolean => {
    for (const { prefix, matcher } of layers) {
      let rel: string
      if (prefix === "") {
        rel = coordinate
      } else if (coordinate.startsWith(`${prefix}/`)) {
        rel = coordinate.slice(prefix.length + 1)
      } else {
        continue
      }
      if (!rel) continue
      const result = matcher.test(directory ? `${rel}/` : rel)
      if (result.ignored || result.unignored) return result.ignored
    }
    return false
  }

  return (fullPath, directory) => {
    const coordinate = coordinateFor(fullPath)
    return coordinate === null ? false : isIgnoredCoordinate(coordinate, directory)
  }
}
