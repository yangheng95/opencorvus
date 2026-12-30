import { fileMutations } from "./file-mutations"
import z from "zod"
import * as path from "path"
import { formattingFeedback, toolTextChange } from "./text-change"
import { assertWellFormedUnicode } from "@opencorvus-ai/util/text-decoding"
import { assertTextBytesNotBinary } from "./text-file"
import { Tool } from "./tool"
import { publishFileChanges, type CommittedFileChange } from "./publish-file-changes"
import { Instance } from "../project/instance"
import { Patch } from "../patch"
import { assertExternalDirectory, assertValidToolFilePath, writeScope } from "./external-directory"
import { boundedEditDiffSnippet } from "./edit"
import DESCRIPTION from "./apply_patch.txt"
import { File } from "../file"
import { executionFiles, executionProcessAuthority } from "./execution-files"
import { Format } from "../format"
import { FileTime } from "../file/time"
import { FileCheckpoints, type FileCheckpointChange } from "@/snapshot/checkpoint"
import { LspManager } from "@/lsp/manager"
import { Filesystem } from "../util/filesystem"

function resolvePatchTargetPath(rawPath: string): string {
  assertValidToolFilePath(rawPath)
  const normalized = process.platform === "win32" ? Filesystem.windowsPath(rawPath) : rawPath
  const resolved = path.resolve(Instance.directory, normalized)
  assertValidToolFilePath(rawPath, resolved)
  return resolved
}

function isWindowsCaseOnlyRename(sourcePath: string, destPath: string): boolean {
  if (process.platform !== "win32") return false
  return (
    FileTime.revisionKey(sourcePath) === FileTime.revisionKey(destPath) &&
    path.dirname(sourcePath).toLowerCase() === path.dirname(destPath).toLowerCase() &&
    path.basename(sourcePath) !== path.basename(destPath)
  )
}

const PatchParams = z
  .object({
    patchText: z.string().min(1, "patchText is required").describe("V4A patch (`*** Begin Patch` ... `*** End Patch`)"),
  })
  .strict()

export const ApplyPatchTool = Tool.define("apply_patch", {
  description: DESCRIPTION,
  parameters: PatchParams,
  async execute(params, ctx) {
    const processAuthority = executionProcessAuthority(ctx)
    if (!params.patchText) {
      throw new Error("patchText is required")
    }
    assertWellFormedUnicode(params.patchText, "apply_patch patchText")

    let hunks: Patch.Hunk[]
    try {
      hunks = Patch.parsePatch(params.patchText).hunks
    } catch (error) {
      throw new Error(`apply_patch verification failed: ${error}`)
    }

    if (hunks.length === 0) {
      const normalized = params.patchText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
      if (normalized === "*** Begin Patch\n*** End Patch") {
        throw new Error("patch rejected: empty patch")
      }
      throw new Error("apply_patch verification failed: no hunks found")
    }

    const fileChanges: Array<{
      filePath: string
      oldContent: string
      oldBytes?: Buffer
      newContent: string
      type: "add" | "update" | "delete" | "move"
      movePath?: string
    }> = []

    const taskFileHost = executionFiles(ctx)
    const mutations = fileMutations(taskFileHost, ctx)
    const scope = await writeScope(ctx)
    const seenSourcePaths = new Set<string>()
    const physicalTargets = new Map<string, string>()
    const seenDestPaths = new Set<string>()
    const createTargets = new Set<string>()

    // Phase 1: Complete pre-verification of all files, permissions, UTF-8 validity,
    // read-before-edit revision concurrency, and hunk replacements BEFORE any disk write.
    for (const hunk of hunks) {
      const filePath = resolvePatchTargetPath(hunk.path)
      const key = FileTime.revisionKey(filePath)
      if (seenSourcePaths.has(key) || seenDestPaths.has(key)) {
        throw new Error(
          `apply_patch verification failed: duplicate section for ${filePath}; combine all hunks for one file into a single section`,
        )
      }
      seenSourcePaths.add(key)
      physicalTargets.set(filePath, key)
      await assertExternalDirectory(ctx, filePath)
      await scope.checkWrite(filePath)

      switch (hunk.type) {
        case "add": {
          assertWellFormedUnicode(hunk.contents, `apply_patch add ${filePath}`)
          assertTextBytesNotBinary(Buffer.from(hunk.contents, "utf8"), filePath)
          seenDestPaths.add(key)
          createTargets.add(key)
          await Patch.assertNewFileTargetDoesNotExist(filePath, "Add File", taskFileHost)
          fileChanges.push({
            filePath,
            oldContent: "",
            newContent: hunk.contents,
            type: "add",
          })
          break
        }

        case "update": {
          const stats = await taskFileHost.stat(filePath).catch(() => null)
          if (!stats || stats.isDirectory()) {
            throw new Error(`apply_patch verification failed: Failed to read file to update: ${filePath}`)
          }
          const oldBytes = await mutations.observe(filePath, !hunk.move_path)
          FileTime.assertUnmodifiedIfObserved(ctx.sessionID, filePath, oldBytes)

          const oldContent = Patch.decodePatchSourceBytes(oldBytes, filePath)
          let newContent: string
          try {
            newContent = Patch.deriveNewContentsFromContent(filePath, oldContent, hunk.chunks)
          } catch (error) {
            throw new Error(`apply_patch verification failed: ${error}`)
          }
          assertWellFormedUnicode(newContent, `apply_patch update ${filePath}`)
          const nextBytes = Buffer.from(newContent, "utf8")
          assertTextBytesNotBinary(nextBytes, filePath)

          const movePath = hunk.move_path ? resolvePatchTargetPath(hunk.move_path) : undefined
          if (!movePath && oldBytes.equals(nextBytes)) {
            physicalTargets.delete(filePath)
            break
          }
          if (movePath) {
            const moveKey = FileTime.revisionKey(movePath)
            const caseOnlyRename = isWindowsCaseOnlyRename(filePath, movePath)
            if (seenDestPaths.has(moveKey) || (!caseOnlyRename && seenSourcePaths.has(moveKey))) {
              throw new Error(`apply_patch verification failed: duplicate Move to target ${movePath}`)
            }
            seenDestPaths.add(moveKey)
            if (!caseOnlyRename) {
              physicalTargets.set(movePath, moveKey)
              createTargets.add(moveKey)
            }
            await assertExternalDirectory(ctx, movePath)
            await scope.checkWrite(movePath)
            if (!caseOnlyRename) {
              await Patch.assertNewFileTargetDoesNotExist(movePath, "Move to", taskFileHost)
            }
          }

          fileChanges.push({
            filePath,
            oldContent,
            oldBytes,
            newContent,
            type: movePath ? "move" : "update",
            movePath,
          })
          break
        }

        case "delete": {
          const stats = await taskFileHost.lstat(filePath).catch((error: NodeJS.ErrnoException) => {
            if (error?.code === "ENOENT") return undefined
            throw error
          })
          if (!stats) {
            throw new File.EntryNotFoundError({
              path: filePath,
              message: `File not found: ${filePath}`,
            })
          }
          if (stats.isDirectory()) {
            throw new Error(`apply_patch verification failed: Path is a directory, not a file: ${filePath}`)
          }
          const oldBytes = await mutations.observe(filePath, false).catch((error) => {
            throw new Error(`apply_patch verification failed: ${error}`)
          })
          FileTime.assert(ctx.sessionID, filePath, oldBytes)
          const oldContent = Patch.decodePatchSourceBytes(oldBytes)
          fileChanges.push({
            filePath,
            oldContent,
            oldBytes,
            newContent: "",
            type: "delete",
          })
          break
        }
      }
    }

    // Reject file-vs-ancestor hierarchy conflicts before creating directories or writing any file.
    const survivingFiles = new Map<string, string>()
    for (const change of fileChanges) {
      if (change.type === "delete") continue
      const target = change.movePath ?? change.filePath
      survivingFiles.set(FileTime.revisionKey(target), target)
    }
    const deletedKeys = new Set<string>()
    for (const change of fileChanges) {
      if (change.type === "delete" || change.type === "move") {
        deletedKeys.add(FileTime.revisionKey(change.filePath))
      }
    }
    for (const [, target] of survivingFiles) {
      let ancestor = path.dirname(target)
      while (true) {
        const ancestorKey = FileTime.revisionKey(ancestor)
        const conflictingFile = survivingFiles.get(ancestorKey)
        if (conflictingFile) {
          throw new Error(
            `apply_patch verification failed: path conflict between file ${conflictingFile} and nested target ${target}`,
          )
        }
        if (!deletedKeys.has(ancestorKey)) {
          const stat = await taskFileHost.lstat(ancestor).catch(() => undefined)
          if (stat && !stat.isDirectory()) {
            throw new Error(
              `apply_patch verification failed: ancestor path ${ancestor} for ${target} is an existing file`,
            )
          }
        }
        const nextParent = path.dirname(ancestor)
        if (nextParent === ancestor) break
        ancestor = nextParent
      }
    }

    function comparison(change: (typeof fileChanges)[number]) {
      const { diff, comparison } = toolTextChange(
        change.filePath,
        change.oldContent,
        change.newContent,
        change.movePath,
      )
      return {
        filePath: change.filePath,
        relativePath: path.relative(Instance.worktree, change.movePath ?? change.filePath).replaceAll("\\", "/"),
        type: change.type,
        diff,
        ...comparison,
        movePath: change.movePath,
      }
    }

    if (fileChanges.length === 0) {
      return {
        title: "No changes to apply.",
        metadata: { files: [] as ReturnType<typeof comparison>[], diff: "" },
        output: "No changes to apply.",
      }
    }

    let metadata = { files: [] as ReturnType<typeof comparison>[], diff: "" }
    const comparedFiles: ReturnType<typeof comparison>[] = []
    const formatting: string[] = []
    const checkpointEntries: FileCheckpointChange[] = []
    const lspTargets: Array<{ filePath: string; content: string }> = []
    const allLockPaths = [...physicalTargets.keys()]

    // Phase 2: Transactional commit under deterministic sorted multi-file locks.
    // If any file mutation or formatter fails mid-patch, roll back all prior
    // mutations in reverse order before rethrowing so the workspace never splits.
    const checkpointWarning = await FileTime.withLocks(allLockPaths, async () => {
        for (const [target, key] of physicalTargets) {
          if (FileTime.revisionKey(target) !== key) {
            throw new Error(`apply_patch verification failed: physical target changed for ${target}`)
          }
          await File.assertEditableTarget(target, undefined, { allowMissing: createTargets.has(key) })
        }
        for (const change of fileChanges) {
          if (change.oldBytes) {
            await Patch.assertFileContentsUnchanged(change.filePath, change.oldBytes, taskFileHost)
            if (change.type === "delete") {
              FileTime.assert(ctx.sessionID, change.filePath, change.oldBytes)
            }
          }
          if (change.type === "add") {
            await Patch.assertNewFileTargetDoesNotExist(change.filePath, "Add File", taskFileHost)
          } else if (change.type === "move" && change.movePath && !isWindowsCaseOnlyRename(change.filePath, change.movePath)) {
            await Patch.assertNewFileTargetDoesNotExist(change.movePath, "Move to", taskFileHost)
          }
        }

        const updates: CommittedFileChange[] = []
        try {
          for (const change of fileChanges) {
            ctx.abort.throwIfAborted()
            const beforeMode = change.oldBytes ? (await taskFileHost.stat(change.filePath)).mode : undefined
            const edited = change.type === "delete" ? undefined : (change.movePath ?? change.filePath)
            let submittedBytes: Buffer | undefined

            switch (change.type) {
              case "add":
                await mutations.ensureParentDir(change.filePath)
                submittedBytes = Buffer.from(change.newContent, "utf8")
                await mutations.create(change.filePath, submittedBytes)
                updates.push({ file: change.filePath, event: "add" })
                break

              case "update":
                submittedBytes = Buffer.from(change.newContent, "utf8")
                await mutations.update(change.filePath, change.oldBytes!, submittedBytes)
                updates.push({ file: change.filePath, event: "change" })
                break

              case "move":
                if (change.movePath) {
                  const destPath = change.movePath
                  await mutations.ensureParentDir(destPath)
                  submittedBytes = Buffer.from(change.newContent, "utf8")
                  if (isWindowsCaseOnlyRename(change.filePath, destPath)) {
                    await mutations.remove(change.filePath, change.oldBytes!)
                    await mutations.create(destPath, submittedBytes, beforeMode)
                  } else {
                    await mutations.create(destPath, submittedBytes, beforeMode)
                    await mutations.remove(change.filePath, change.oldBytes!)
                  }
                  updates.push({ file: change.filePath, event: "unlink" })
                  updates.push({ file: destPath, event: "add" })
                }
                break

              case "delete":
                await mutations.remove(change.filePath, change.oldBytes!)
                updates.push({ file: change.filePath, event: "unlink" })
                break
            }

            if (edited) {
              const { formatted, afterBytes } = await mutations.format(edited, candidate =>
                Format.file(candidate, processAuthority, { trigger: "tool_write", displayFile: edited }),
              )
              if (typeof formatted === "object") formatting.push(formatted.warning)
              const committed = afterBytes.toString("utf-8")
              formatting.push(formattingFeedback(edited, change.newContent, committed))
              change.newContent = committed
              FileTime.read(ctx.sessionID, edited, afterBytes, ctx.messageID)
              const afterMode = mutations.publicationMode(edited)
              if (change.type === "move" && change.movePath) {
                checkpointEntries.push({
                  filePath: change.filePath,
                  existedBefore: true,
                  beforeMode, beforeBytes: change.oldBytes,
                })
                checkpointEntries.push({
                  filePath: change.movePath,
                  existedBefore: false,
                  afterMode,
                  afterBytes,
                })
              } else {
                checkpointEntries.push({
                  filePath: edited,
                  existedBefore: change.type !== "add",
                  ...(change.oldBytes ? { beforeMode, beforeBytes: change.oldBytes } : {}),
                  afterMode,
                  afterBytes,
                })
              }
              lspTargets.push({ filePath: edited, content: committed })
            } else if (change.type === "delete") {
              checkpointEntries.push({
                filePath: change.filePath,
                existedBefore: true,
                beforeMode, beforeBytes: change.oldBytes,
              })
            }

            comparedFiles.push(comparison(change))
          }
        } catch (commitError) {
          return mutations.rollback(commitError)
        }

        metadata = {
          files: comparedFiles,
          diff: comparedFiles.map((file) => file.diff + "\n").join(""),
        }
        const warning = await FileCheckpoints.recordCommitted({
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          tool: "apply_patch",
          files: checkpointEntries,
        })
        ctx.metadata({ metadata })
        await publishFileChanges(processAuthority, updates)
        return warning
      }, ctx.abort)

    const lspFeedback = (
      await Promise.all(
        lspTargets.map((target) =>
          LspManager.postEditDiagnostics({
            workspaceRoot: Instance.directory,
            filePath: target.filePath,
            content: target.content,
            config: scope.config.lsp,
          }).catch(() => ""),
        ),
      )
    ).filter(Boolean)

    const summaryLines = fileChanges.map((change) => {
      if (change.type === "add") {
        return `A ${path.relative(Instance.worktree, change.filePath).replaceAll("\\", "/")}`
      }
      if (change.type === "delete") {
        return `D ${path.relative(Instance.worktree, change.filePath).replaceAll("\\", "/")}`
      }
      if (change.type === "move" && change.movePath) {
        const from = path.relative(Instance.worktree, change.filePath).replaceAll("\\", "/")
        const to = path.relative(Instance.worktree, change.movePath).replaceAll("\\", "/")
        return `R ${from} -> ${to}`
      }
      return `M ${path.relative(Instance.worktree, change.filePath).replaceAll("\\", "/")}`
    })
    const header = `Success. Updated the following files:\n${summaryLines.join("\n")}`
    const diffSnippet = boundedEditDiffSnippet(metadata.diff)

    return {
      title: header,
      metadata,
      output: [checkpointWarning, header, ...lspFeedback, diffSnippet, ...formatting].filter(Boolean).join("\n\n"),
    }
  },
})
