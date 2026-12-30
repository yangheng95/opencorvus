import { Bus } from "@/bus"
import path from "path"
import fs from "fs"
import { classifyEntryBasename } from "@opencorvus-ai/util/entry-basename"
import { Filesystem } from "../util/filesystem"
import { readFileEntry, sameFileEntry, type FileEntry } from "../util/file-entry"
import { observeRelocationTree } from "../util/file-relocation"
import { Instance } from "../project/instance"
import { randomUUID } from "node:crypto"
import { withKeyedLock } from "../util/lock"
import { FileTime } from "./time"
import { Format } from "../format"
import { log } from "./contracts"
import { assertAllowedFilePath, realpathIfExists, fileNotFound, normalizeCanonicalPath, statReadableFile, fileInvalidPath, entryStamp, basenameForEntry, assertExistingParent, fileConflict, nodeForPath, assertFileMutationPaths, checkEntry, fileEntryChanged, isObservedFileEntryChangedError, isMissingPathError, isPathTooLongError, assertMoveDestinationIndependent, assertRelocatedSymlinkTargetsAllowed, recheckEntry, canonicalPath, isWithin, validateCopiedTree, isPathAllowed, assertUploadFileName, entryNameKey, writeFileConflict, decodeUploadedBase64, relativePathFor, hasProtectedGitSegment } from "./paths"
import { assertLosslessEditableText, isTargetWritable, readResolvedContent, readOnlyFile } from "./read"
import * as Contracts from "./contracts"
import * as Read from "./read"
import * as Indexing from "./indexing"
import * as Paths from "./paths"

export namespace File {
  export const MAX_INLINE_READ_BYTES = Contracts.MAX_INLINE_READ_BYTES
  export const Info = Contracts.Info
  export type Info = Contracts.Info
  export const Node = Contracts.Node
  export type Node = Contracts.Node
  export const ListingNode = Contracts.ListingNode
  export type ListingNode = Contracts.ListingNode
  export const ContentRevision = Contracts.ContentRevision
  export const Content = Contracts.Content
  export type Content = Contracts.Content
  export const UploadFile = Contracts.UploadFile
  export type UploadFile = Contracts.UploadFile
  export const UploadRequest = Contracts.UploadRequest
  export type UploadRequest = Contracts.UploadRequest
  export const UploadResult = Contracts.UploadResult
  export type UploadResult = Contracts.UploadResult
  export type UploadPublicationResidue = Contracts.UploadPublicationResidue
  export const UploadPublicationError = Contracts.UploadPublicationError
  export type UploadPublicationError = Contracts.UploadPublicationError
  export const CopyPublicationError = Contracts.CopyPublicationError
  export type CopyPublicationError = Contracts.CopyPublicationError
  export const CreateRequest = Contracts.CreateRequest
  export type CreateRequest = Contracts.CreateRequest
  export const DeleteRequest = Contracts.DeleteRequest
  export type DeleteRequest = Contracts.DeleteRequest
  export const MoveRequest = Contracts.MoveRequest
  export type MoveRequest = Contracts.MoveRequest
  export const CopyRequest = Contracts.CopyRequest
  export type CopyRequest = Contracts.CopyRequest
  export const MoveResult = Contracts.MoveResult
  export type MoveResult = Contracts.MoveResult
  export const CopyResult = Contracts.CopyResult
  export type CopyResult = Contracts.CopyResult
  export const DeleteResult = Contracts.DeleteResult
  export type DeleteResult = Contracts.DeleteResult
  export const UploadInvalidTargetError = Contracts.UploadInvalidTargetError
  export const UploadInvalidNameError = Contracts.UploadInvalidNameError
  export const UploadInvalidContentError = Contracts.UploadInvalidContentError
  export const UploadConflictError = Contracts.UploadConflictError
  export const InvalidPathError = Contracts.InvalidPathError
  export const EntryNotFoundError = Contracts.EntryNotFoundError
  export const ConflictError = Contracts.ConflictError
  export const EntryChangedError = Contracts.EntryChangedError
  export const WriteConflictError = Contracts.WriteConflictError
  export const Event = Contracts.Event
  export const openDownload = Read.openDownload
  export const status = Indexing.status
  export const readSource = Read.readSource
  export const read = Read.read
  export const assertEditableTarget = Read.assertEditableTarget
  export const stat = Paths.stat
  export const list = Indexing.list
  export const search = Indexing.search

  const uploadLocks = new Map<string, Promise<unknown>>()

  async function notifyEdited(files: readonly { file: string; resourceID?: string }[]): Promise<void> {
    await Instance.ensureRegistered()
    const settled = await Promise.allSettled(
      files.map(({ file, resourceID }) =>
        Promise.resolve().then(() =>
          Bus.publishOwned(Event.Edited, {
            file,
            ...(resourceID ? { resourceID } : {}),
            processAuthority: { kind: "host", cwd: Instance.directory },
          }),
        ),
      ),
    )
    const failures = settled.flatMap((result, index) =>
      result.status === "rejected" ? [{ file: files[index]?.file, error: result.reason }] : [],
    )
    if (failures.length > 0) {
      log.warn("post-commit file notifications failed", {
        failures: failures.map(({ file, error }) => ({
          file,
          error: error instanceof Error ? error.message : String(error),
        })),
      })
    }
  }

  export async function writeText(file: string, content: string, expectedRevision: string, expectedEntryIdentity?: string): Promise<Content> {
    using _ = log.time("writeText", { file })
    const full = path.join(Instance.directory, file)
    ContentRevision.parse(expectedRevision)
    await assertAllowedFilePath({ file, fullPath: full })
    const physical = await realpathIfExists(full)
    if (!physical) throw fileNotFound({ path: file })
    await assertAllowedFilePath({ file, fullPath: physical })
    await assertEditableTarget(file, physical)
    const identity = normalizeCanonicalPath(physical)
    const conflict = () =>
      new WriteConflictError({
        path: file,
        message: `File changed since it was loaded: ${file}. Reload the current file before saving.`,
      })
    return FileTime.withLock(physical, async () => {
      await assertAllowedFilePath({ file, fullPath: full })
      const currentPhysical = await realpathIfExists(full)
      if (!currentPhysical) throw fileNotFound({ path: file })
      await assertAllowedFilePath({ file, fullPath: currentPhysical })
      if (normalizeCanonicalPath(currentPhysical) !== identity) throw conflict()
      const existing = await statReadableFile(file, currentPhysical)
      const current = await readResolvedContent(file, currentPhysical, identity)
      if (current.type !== "text" || current.encoding) {
        throw fileInvalidPath({ path: file, message: `Cannot edit binary file: ${file}` })
      }
      if (current.revision === undefined) throw readOnlyFile(file)
      if (current.revision !== expectedRevision) throw conflict()
      const bytes = assertLosslessEditableText(file, content)
      if (expectedEntryIdentity !== undefined) {
        const stamp = entryStamp(await fs.promises.lstat(full, { bigint: true }))
        if (stamp.entryKind !== "file" || stamp.entryIdentity !== expectedEntryIdentity) throw conflict()
      }
      try {
        await Filesystem.writeAtomic(currentPhysical, bytes, existing.mode & 0o777)
      } catch (error) {
        const afterStat = await fs.promises.stat(currentPhysical).catch(() => undefined)
        if (afterStat && !(await isTargetWritable(currentPhysical, afterStat))) {
          throw readOnlyFile(file)
        }
        throw error
      }
      const formatting = await Format.file(currentPhysical, { kind: "host", cwd: Instance.directory })
      const committed = await readResolvedContent(file, currentPhysical, identity, full)
      if (committed.revision && committed.revision !== expectedRevision) {
        // Observation follows the irreversible editor save. Telemetry failures must not trigger a second write.
        try {
          const { FrictionCollector } = await import("@/rsi/friction-collector")
          await FrictionCollector.editorCommit({
            projectID: Instance.project.id, file: currentPhysical,
            previous: current.content, revision: committed.revision,
          })
        } catch (error) {
          log.warn("editor observation failed", { reason: error instanceof Error ? error.name : "UnknownError" })
        }
      }
      const wirePath = relativePathFor(full)
      await notifyEdited([{ file: wirePath, resourceID: committed.resourceID }])
      // Describe this commit even when an external writer changes the file during notification.
      return typeof formatting === "object" ? { ...committed, formatWarning: formatting.warning } : committed
    })
  }

  export async function create(input: CreateRequest): Promise<Node> {
    using _ = log.time("create", { path: input.path, type: input.type })
    const file = input.path
    const full = path.join(Instance.directory, file)
    basenameForEntry(file)
    await assertAllowedFilePath({ file, fullPath: full })
    await assertExistingParent({ file, fullPath: full })
    if (await Filesystem.exists(full)) {
      throw fileConflict({ path: file })
    }

    let formatWarning: string | undefined
    if (input.type === "directory") {
      try {
        await fs.promises.mkdir(full)
      } catch (error) {
        if (error && typeof error === "object" && (error as { code?: string }).code === "EEXIST") {
          throw fileConflict({ path: file })
        }
        if (isPathTooLongError(error)) {
          throw fileInvalidPath({ path: file, message: `File path exceeds host path length limit: ${file}` })
        }
        throw error
      }
    } else {
      const bytes = assertLosslessEditableText(file, input.content ?? "")
      try {
        await fs.promises.writeFile(full, bytes, { flag: "wx" })
      } catch (error) {
        if (error && typeof error === "object" && (error as { code?: string }).code === "EEXIST") {
          throw fileConflict({ path: file })
        }
        if (isPathTooLongError(error)) {
          throw fileInvalidPath({ path: file, message: `File path exceeds host path length limit: ${file}` })
        }
        throw error
      }
      const formatting = await Format.file(full, { kind: "host", cwd: Instance.directory })
      if (typeof formatting === "object") formatWarning = formatting.warning
    }

    const node = await nodeForPath(full)
    await notifyEdited([{ file: node.path }])
    return formatWarning ? { ...node, formatWarning } : node
  }

  export async function move(input: MoveRequest): Promise<MoveResult> {
    using _ = log.time("move", { path: input.path, newPath: input.newPath })
    const source = input.path
    const target = input.newPath
    const sourceFull = path.join(Instance.directory, source)
    const targetFull = path.join(Instance.directory, target)
    const sourceEntry = await assertFileMutationPaths({
      action: "move",
      source: { file: source, fullPath: sourceFull },
      target: { file: target, fullPath: targetFull },
    })

    checkEntry(input, sourceEntry)
    const destination = await fs.promises.lstat(targetFull, { bigint: true }).catch((error) => {
      if (isMissingPathError(error)) return undefined
      throw error
    })
    if (destination) {
      let sourceAddress: FileEntry
      let destinationAddress: FileEntry
      try {
        ;[sourceAddress, destinationAddress] = await Promise.all([
          readFileEntry(sourceFull, sourceEntry),
          readFileEntry(targetFull, destination),
        ])
      } catch (error) {
        if (isObservedFileEntryChangedError(error)) throw fileEntryChanged({ path: source })
        throw error
      }
      // Case aliases of one directory entry still use the native no-replace rename.
      if (path.basename(sourceFull) === path.basename(targetFull) || !sameFileEntry(sourceAddress, destinationAddress)) {
        throw fileConflict({ path: target })
      }
    }
    await assertMoveDestinationIndependent({
      sourceFile: source,
      sourceFull,
      sourceEntry,
      targetFull,
      targetFile: target,
    })
    let relocation: Awaited<ReturnType<typeof observeRelocationTree>>
    try {
      relocation = await observeRelocationTree(sourceFull, sourceEntry)
    } catch (error) {
      if (isObservedFileEntryChangedError(error)) throw fileEntryChanged({ path: source })
      throw error
    }
    await assertRelocatedSymlinkTargetsAllowed({ file: source, tree: relocation, phase: "source" })
    await assertRelocatedSymlinkTargetsAllowed({
      file: source,
      tree: relocation,
      phase: "future",
      targetRoot: targetFull,
      retire: relocation,
    })

    await recheckEntry(input, sourceFull)
    try {
      await Filesystem.renameNoReplace(sourceFull, targetFull)
    } catch (error) {
      if (error && typeof error === "object" && (error as { code?: string }).code === "EEXIST") {
        throw fileConflict({ path: target })
      }
      throw error
    }
    const node = await nodeForPath(targetFull)
    const previousPath = relativePathFor(sourceFull)
    await notifyEdited([{ file: previousPath }, { file: node.path }])
    return {
      previousPath,
      path: node.path,
      node,
    }
  }

  export async function copy(input: CopyRequest): Promise<CopyResult> {
    using _ = log.time("copy", { path: input.path, newPath: input.newPath })
    const source = input.path
    const target = input.newPath
    const sourceFull = path.join(Instance.directory, source)
    const targetFull = path.join(Instance.directory, target)
    const sourceEntry = await assertFileMutationPaths({
      action: "copy",
      source: { file: source, fullPath: sourceFull },
      target: { file: target, fullPath: targetFull },
    })

    if (sourceEntry.isDirectory()) {
      const [sourceCanonical, targetCanonical] = await Promise.all([
        canonicalPath(sourceFull),
        canonicalPath(targetFull),
      ])
      if (isWithin(sourceCanonical, targetCanonical)) {
        throw fileInvalidPath({
          path: target,
          message: `Cannot copy a directory into itself: ${target}`,
        })
      }
    }
    if (await Filesystem.exists(targetFull)) {
      throw fileConflict({ path: target })
    }
    let relocation: Awaited<ReturnType<typeof observeRelocationTree>>
    try {
      relocation = await observeRelocationTree(sourceFull, sourceEntry)
    } catch (error) {
      if (isObservedFileEntryChangedError(error)) throw fileEntryChanged({ path: source })
      throw error
    }
    await assertRelocatedSymlinkTargetsAllowed({ file: source, tree: relocation, phase: "source" })

    const stagingPath = path.join(path.dirname(targetFull), `.opencorvus-copy-${randomUUID()}.staging`)
    const symlinks = new Map<string, { text: string; kind: NonNullable<FileEntry["link"]> }>()
    let published = false
    try {
      await fs.promises.cp(sourceFull, stagingPath, {
        recursive: sourceEntry.isDirectory(),
        errorOnExist: true,
        force: false,
        dereference: false,
        verbatimSymlinks: true,
        async filter(from, to) {
          const stat = await fs.promises.lstat(from, { bigint: true })
          if (!stat.isSymbolicLink()) return true
          const entry = await readFileEntry(from, stat)
          if (!entry.link) throw new Error(`File.copy symlink creation type changed: ${from}`)
          const text = await fs.promises.readlink(from)
          symlinks.set(to, { text, kind: entry.link })
          return false
        },
      })
      for (const [destination, link] of symlinks) {
        await fs.promises.symlink(link.text, destination, link.kind)
      }
      await validateCopiedTree(sourceFull, stagingPath)
      const stagedTree = await observeRelocationTree(stagingPath)
      await assertRelocatedSymlinkTargetsAllowed({
        file: source,
        tree: stagedTree,
        phase: "future",
        targetRoot: targetFull,
      })
      await relocation.verify()
      await Filesystem.renameNoReplace(stagingPath, targetFull)
      published = true
      await validateCopiedTree(sourceFull, targetFull)
    } catch (error) {
      const cleanupFailures: unknown[] = []
      const cleanupTargets = [stagingPath, ...(published ? [targetFull] : [])]
      for (const cleanupTarget of cleanupTargets) {
        try {
          await fs.promises.rm(cleanupTarget, { recursive: true, force: true })
        } catch (cleanupFailure) {
          cleanupFailures.push(cleanupFailure)
        }
      }
      if (cleanupFailures.length > 0) {
        const residue = await Promise.all(
          cleanupTargets.map(async (cleanupTarget): Promise<UploadPublicationResidue> => {
            try {
              await fs.promises.lstat(cleanupTarget)
              return { path: cleanupTarget, exists: true }
            } catch (residueError) {
              return {
                path: cleanupTarget,
                exists: (residueError as NodeJS.ErrnoException | undefined)?.code === "ENOENT" ? false : null,
              }
            }
          }),
        )
        throw new CopyPublicationError(error, cleanupFailures, residue)
      }
      if (error && typeof error === "object" && (error as { code?: string }).code === "EEXIST") {
        throw fileConflict({ path: target })
      }
      throw error
    }
    const node = await nodeForPath(targetFull)
    const sourcePath = relativePathFor(sourceFull)
    await notifyEdited([{ file: node.path }])
    return {
      sourcePath,
      path: node.path,
      node,
    }
  }

  export async function remove(input: DeleteRequest): Promise<DeleteResult> {
    using _ = log.time("remove", { path: input.path })
    const file = input.path
    const full = path.join(Instance.directory, file)
    const entry = await assertFileMutationPaths({ action: "delete", source: { file, fullPath: full } })

    checkEntry(input, entry)
    await recheckEntry(input, full)
    if (input.expectedEntryKind === "directory") {
      await fs.promises.rm(full, { recursive: true, force: false })
    } else {
      await fs.promises.unlink(full)
    }
    const wirePath = relativePathFor(full)
    await notifyEdited([{ file: wirePath }])
    return { path: wirePath }
  }

  export async function upload(input: UploadRequest): Promise<UploadResult[]> {
    using _ = log.time("upload", { targetDir: input.targetDir, files: input.files.map((file) => file.name) })
    const targetDir = input.targetDir
    if (targetDir) {
      if (targetDir.includes("\0") || path.isAbsolute(targetDir) || /^[a-zA-Z]:/.test(targetDir) || hasProtectedGitSegment(targetDir)) {
        throw new UploadInvalidTargetError({
          targetDir,
          message: hasProtectedGitSegment(targetDir)
            ? `Access denied: .git internals cannot be accessed or modified: ${targetDir}`
            : `Invalid upload target directory: ${targetDir}`,
        })
      }
      const segments = targetDir.split(/[\\/]+/).filter(Boolean)
      for (const segment of segments) {
        if (segment === "." || segment === ".." || classifyEntryBasename(segment, process.platform === "win32") !== "valid") {
          throw new UploadInvalidTargetError({
            targetDir,
            message: `Invalid upload target directory: ${targetDir}`,
          })
        }
      }
    }
    const fullTargetDir = targetDir ? path.join(Instance.directory, targetDir) : Instance.directory

    if (!(await isPathAllowed(fullTargetDir)) || hasProtectedGitSegment(relativePathFor(fullTargetDir))) {
      throw new UploadInvalidTargetError({
        targetDir,
        message: hasProtectedGitSegment(relativePathFor(fullTargetDir))
          ? `Access denied: .git internals cannot be accessed or modified: ${targetDir}`
          : `Access denied: upload target escapes project directory`,
      })
    }

    const targetStat = await fs.promises.stat(fullTargetDir).catch(() => undefined)
    if (!targetStat?.isDirectory()) {
      throw new UploadInvalidTargetError({
        targetDir,
        message: `Upload target is not an existing directory: ${targetDir || "."}`,
      })
    }

    const seenNames = new Set<string>()
    const writes: Array<{ name: string; relativePath: string; fullPath: string; bytes: Buffer }> = []
    for (const file of input.files) {
      const name = assertUploadFileName(file.name)
      if (hasProtectedGitSegment(name)) {
        throw new Contracts.UploadInvalidNameError({
          name,
          message: `Access denied: .git internals cannot be accessed or modified: ${name}`,
        })
      }
      const key = entryNameKey(name)
      const fullPath = path.join(fullTargetDir, name)
      const relativePath = relativePathFor(fullPath)
      if (seenNames.has(key)) {
        throw new UploadConflictError({
          path: relativePath,
          message: `Duplicate uploaded file name: ${name}`,
        })
      }
      seenNames.add(key)

      if (!(await isPathAllowed(fullPath))) {
        throw new UploadInvalidNameError({
          name,
          message: `Uploaded file name escapes project directory: ${name}`,
        })
      }
      if (await Filesystem.exists(fullPath)) {
        throw writeFileConflict({ path: relativePath })
      }
      writes.push({
        name,
        relativePath,
        fullPath,
        bytes: decodeUploadedBase64(file),
      })
    }

    return await withKeyedLock(uploadLocks, fullTargetDir, async () => {
      const staged = writes.map((item) => ({
        ...item,
        stagingPath: path.join(fullTargetDir, `.opencorvus-upload-${randomUUID()}.staging`),
      }))
      const published: string[] = []
      const cleanupTargets = () => [...staged.map((item) => item.stagingPath), ...published]
      const cleanup = async (cause: unknown): Promise<never> => {
        const failures: unknown[] = []
        const targets = cleanupTargets()
        for (const target of targets) {
          try {
            await fs.promises.rm(target, { force: true })
          } catch (error) {
            failures.push(error)
          }
        }
        if (failures.length === 0) throw cause
        const residue = await Promise.all(
          targets.map(async (target): Promise<UploadPublicationResidue> => {
            try {
              await fs.promises.lstat(target)
              return { path: target, exists: true }
            } catch (error) {
              if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
                return { path: target, exists: false }
              }
              return { path: target, exists: null }
            }
          }),
        )
        throw new UploadPublicationError(cause, failures, residue)
      }

      try {
        for (const item of staged) {
          await fs.promises.writeFile(item.stagingPath, item.bytes, { flag: "wx" })
          const persisted = await fs.promises.readFile(item.stagingPath)
          if (!persisted.equals(item.bytes)) {
            throw new Error(`File.upload staged bytes do not match ${item.relativePath}`)
          }
        }
        for (const item of staged) {
          try {
            await fs.promises.link(item.stagingPath, item.fullPath)
          } catch (error) {
            if ((error as NodeJS.ErrnoException | undefined)?.code === "EEXIST") {
              throw writeFileConflict({ path: item.relativePath })
            }
            throw error
          }
          published.push(item.fullPath)
          await fs.promises.unlink(item.stagingPath)
        }
      } catch (cause) {
        await cleanup(cause)
      }

      const results = staged.map((item) => ({
        name: item.name,
        path: item.relativePath,
        bytes: item.bytes.byteLength,
      }))
      await notifyEdited(results.map((item) => ({ file: item.path })))
      return results
    })
  }
}
