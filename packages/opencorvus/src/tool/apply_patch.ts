import z from "zod"
import * as path from "path"
import { createTwoFilesPatch, diffLines } from "diff"
import { Tool } from "./tool"
import { Bus } from "../bus"
import { FileWatcher } from "../file/watcher"
import { Instance } from "../project/instance"
import { Patch } from "../patch"
import { assertBuildWriteDirectory, assertExternalDirectory } from "./external-directory"
import { boundedEditDiffSnippet, trimDiff } from "./edit"
import DESCRIPTION from "./apply_patch.txt"
import { File } from "../file"
import { executionFiles, executionProcessAuthority } from "./execution-files"
import { Format } from "../format"
import { formattingFeedback } from "./formatting-feedback"
import { FileTime } from "../file/time"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { LspManager } from "@/lsp/manager"
import { EffectiveConfig } from "@/config/effective"
import { Filesystem } from "../util/filesystem"

export const MAX_PATCH_INLINE_DIFF_CHARS = 256 * 1024

function resolvePatchTargetPath(rawPath: string): string {
  const normalized = process.platform === "win32" ? Filesystem.windowsPath(rawPath) : rawPath
  return path.resolve(Instance.directory, normalized)
}

const PatchParams = z.object({
  patchText: z.string().describe("V4A patch (`*** Begin Patch` ... `*** End Patch`)"),
})

export const ApplyPatchTool = Tool.define("apply_patch", {
  description: DESCRIPTION,
  parameters: PatchParams,
  async execute(params, ctx) {
    const processAuthority = executionProcessAuthority(ctx)
    if (!params.patchText) {
      throw new Error("patchText is required")
    }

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
    const seenSourcePaths = new Set<string>()
    const seenDestPaths = new Set<string>()

    // Phase 1: Complete pre-verification of all files, permissions, UTF-8 validity,
    // read-before-edit revision concurrency, and hunk replacements BEFORE any disk write.
    for (const hunk of hunks) {
      const filePath = resolvePatchTargetPath(hunk.path)
      if (seenSourcePaths.has(filePath)) {
        throw new Error(
          `apply_patch verification failed: duplicate section for ${filePath}; combine all hunks for one file into a single section`,
        )
      }
      seenSourcePaths.add(filePath)
      await assertExternalDirectory(ctx, filePath)
      await assertBuildWriteDirectory(ctx, filePath)

      switch (hunk.type) {
        case "add": {
          if (seenDestPaths.has(filePath)) {
            throw new Error(`apply_patch verification failed: duplicate target path ${filePath}`)
          }
          seenDestPaths.add(filePath)
          await Patch.assertNewFileTargetDoesNotExist(filePath, "Add File", taskFileHost)
          const newContent =
            hunk.contents.length === 0 || hunk.contents.endsWith("\n") ? hunk.contents : `${hunk.contents}\n`
          fileChanges.push({
            filePath,
            oldContent: "",
            newContent,
            type: "add",
          })
          break
        }

        case "update": {
          const stats = await taskFileHost.stat(filePath).catch(() => null)
          if (!stats || stats.isDirectory()) {
            throw new Error(`apply_patch verification failed: Failed to read file to update: ${filePath}`)
          }
          const oldBytes = await taskFileHost.readFile(filePath)
          if (FileTime.get(ctx.sessionID, filePath) !== undefined) {
            FileTime.assert(ctx.sessionID, filePath, oldBytes)
          }

          const oldContent = Patch.decodePatchSourceBytes(oldBytes)
          let newContent: string
          try {
            newContent = Patch.deriveNewContentsFromContent(filePath, oldContent, hunk.chunks).content
          } catch (error) {
            throw new Error(`apply_patch verification failed: ${error}`)
          }

          const movePath = hunk.move_path ? resolvePatchTargetPath(hunk.move_path) : undefined
          if (movePath) {
            if (seenDestPaths.has(movePath)) {
              throw new Error(`apply_patch verification failed: duplicate Move to target ${movePath}`)
            }
            seenDestPaths.add(movePath)
            await assertExternalDirectory(ctx, movePath)
            await assertBuildWriteDirectory(ctx, movePath)
            await Patch.assertNewFileTargetDoesNotExist(movePath, "Move to", taskFileHost)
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
          const oldBytes = await taskFileHost.readFile(filePath).catch((error) => {
            throw new Error(`apply_patch verification failed: ${error}`)
          })
          if (FileTime.get(ctx.sessionID, filePath) !== undefined) {
            FileTime.assert(ctx.sessionID, filePath, oldBytes)
          }
          fileChanges.push({
            filePath,
            oldContent: oldBytes.toString("utf-8"),
            oldBytes,
            newContent: "",
            type: "delete",
          })
          break
        }
      }
    }

    function comparison(change: (typeof fileChanges)[number]) {
      const computeInlineDiff = change.oldContent.length + change.newContent.length <= MAX_PATCH_INLINE_DIFF_CHARS
      let additions = 0
      let deletions = 0
      let diff = ""
      if (computeInlineDiff) {
        for (const part of diffLines(change.oldContent, change.newContent)) {
          if (part.added) additions += part.count || 0
          if (part.removed) deletions += part.count || 0
        }
        diff = trimDiff(createTwoFilesPatch(change.filePath, change.filePath, change.oldContent, change.newContent))
      } else {
        const oldLines = change.oldContent ? change.oldContent.split("\n").length : 0
        const newLines = change.newContent ? change.newContent.split("\n").length : 0
        additions = Math.max(0, newLines - oldLines)
        deletions = Math.max(0, oldLines - newLines)
        diff = `[Inline diff omitted for large file ${change.filePath} (${change.oldContent.length} -> ${change.newContent.length} chars)]`
      }
      return {
        filePath: change.filePath,
        relativePath: path.relative(Instance.worktree, change.movePath ?? change.filePath).replaceAll("\\", "/"),
        type: change.type,
        diff,
        before: computeInlineDiff ? change.oldContent : "",
        after: computeInlineDiff ? change.newContent : "",
        additions,
        deletions,
        movePath: change.movePath,
      }
    }

    let metadata = { files: [] as ReturnType<typeof comparison>[], diff: "" }
    const comparedFiles: ReturnType<typeof comparison>[] = []
    const formatting: string[] = []
    const checkpointEntries: Array<{
      filePath: string
      existedBefore: boolean
      beforeBytes?: Uint8Array
      afterBytes?: Uint8Array
    }> = []
    const lspTargets: Array<{ filePath: string; content: string }> = []
    const allLockPaths = [...new Set(fileChanges.flatMap((c) => (c.movePath ? [c.filePath, c.movePath] : [c.filePath])))]

    // Phase 2: Transactional commit under deterministic sorted multi-file locks.
    // If any file mutation or formatter fails mid-patch, roll back all prior
    // mutations in reverse order before rethrowing so the workspace never splits.
    const pendingEditedEvents: string[] = []
    const pendingWatcherEvents: Array<{ file: string; event: "add" | "change" | "unlink" }> = []
    await FileTime.withLocks(allLockPaths, async () => {
        ctx.abort.throwIfAborted()
        for (const change of fileChanges) {
          if (change.oldBytes) {
            await Patch.assertFileContentsUnchanged(change.filePath, change.oldBytes, taskFileHost)
          }
          if (change.type === "add") {
            await Patch.assertNewFileTargetDoesNotExist(change.filePath, "Add File", taskFileHost)
          } else if (change.type === "move" && change.movePath) {
            await Patch.assertNewFileTargetDoesNotExist(change.movePath, "Move to", taskFileHost)
          }
        }

        const rollbacks: Array<() => Promise<void>> = []
        try {
          for (const change of fileChanges) {
            ctx.abort.throwIfAborted()
            const updates: Array<{ file: string; event: "add" | "change" | "unlink" }> = []
            const edited = change.type === "delete" ? undefined : (change.movePath ?? change.filePath)
            let submittedBytes: Buffer | undefined

            switch (change.type) {
              case "add":
                await taskFileHost.mkdir(path.dirname(change.filePath), { recursive: true })
                submittedBytes = Buffer.from(change.newContent, "utf8")
                await taskFileHost.writeFile(change.filePath, submittedBytes, { flag: "wx" })
                rollbacks.push(async () => {
                  await taskFileHost.rm(change.filePath).catch(() => undefined)
                })
                updates.push({ file: change.filePath, event: "add" })
                break

              case "update":
                submittedBytes = Buffer.from(change.newContent, "utf8")
                await taskFileHost.writeFile(change.filePath, submittedBytes)
                if (change.oldBytes) {
                  const restoreBytes = change.oldBytes
                  rollbacks.push(async () => {
                    await taskFileHost.writeFile(change.filePath, restoreBytes)
                    FileTime.read(ctx.sessionID, change.filePath, restoreBytes)
                  })
                }
                updates.push({ file: change.filePath, event: "change" })
                break

              case "move":
                if (change.movePath) {
                  const destPath = change.movePath
                  await taskFileHost.mkdir(path.dirname(destPath), { recursive: true })
                  submittedBytes = Buffer.from(change.newContent, "utf8")
                  await taskFileHost.writeFile(destPath, submittedBytes, { flag: "wx" })
                  rollbacks.push(async () => {
                    await taskFileHost.rm(destPath).catch(() => undefined)
                  })
                  await taskFileHost.rm(change.filePath)
                  if (change.oldBytes) {
                    const restoreBytes = change.oldBytes
                    rollbacks.push(async () => {
                      await taskFileHost.mkdir(path.dirname(change.filePath), { recursive: true })
                      await taskFileHost.writeFile(change.filePath, restoreBytes)
                      FileTime.read(ctx.sessionID, change.filePath, restoreBytes)
                    })
                  }
                  updates.push({ file: change.filePath, event: "unlink" })
                  updates.push({ file: destPath, event: "add" })
                }
                break

              case "delete":
                await taskFileHost.rm(change.filePath)
                if (change.oldBytes) {
                  const restoreBytes = change.oldBytes
                  rollbacks.push(async () => {
                    await taskFileHost.mkdir(path.dirname(change.filePath), { recursive: true })
                    await taskFileHost.writeFile(change.filePath, restoreBytes)
                    FileTime.read(ctx.sessionID, change.filePath, restoreBytes)
                  })
                }
                updates.push({ file: change.filePath, event: "unlink" })
                break
            }

            if (edited) {
              const formatted = await Format.file(edited, processAuthority)
              const afterBytes = formatted || !submittedBytes ? await taskFileHost.readFile(edited) : submittedBytes
              const committed = afterBytes.toString("utf-8")
              formatting.push(formattingFeedback(edited, change.newContent, committed))
              change.newContent = committed
              FileTime.read(ctx.sessionID, edited, afterBytes)
              if (change.type === "move" && change.movePath) {
                checkpointEntries.push({
                  filePath: change.filePath,
                  existedBefore: true,
                  beforeBytes: change.oldBytes,
                })
                checkpointEntries.push({
                  filePath: change.movePath,
                  existedBefore: false,
                  afterBytes,
                })
              } else {
                checkpointEntries.push({
                  filePath: edited,
                  existedBefore: change.type !== "add",
                  ...(change.oldBytes ? { beforeBytes: change.oldBytes } : {}),
                  afterBytes,
                })
              }
              lspTargets.push({ filePath: edited, content: committed })
            } else if (change.type === "delete") {
              checkpointEntries.push({
                filePath: change.filePath,
                existedBefore: true,
                beforeBytes: change.oldBytes,
              })
            }

            comparedFiles.push(comparison(change))
            if (edited) pendingEditedEvents.push(edited)
            pendingWatcherEvents.push(...updates)
          }
        } catch (commitError) {
          for (let index = rollbacks.length - 1; index >= 0; index -= 1) {
            await rollbacks[index]!().catch(() => undefined)
          }
          comparedFiles.length = 0
          checkpointEntries.length = 0
          pendingEditedEvents.length = 0
          pendingWatcherEvents.length = 0
          throw commitError
        }

        metadata = {
          files: comparedFiles,
          diff: comparedFiles.map((file) => file.diff + "\n").join(""),
        }
        ctx.metadata({ metadata })
        for (const editedFile of pendingEditedEvents) {
          await Bus.publish(File.Event.Edited, {
            file: editedFile,
            processAuthority,
          })
        }
        for (const update of pendingWatcherEvents) {
          await Bus.publish(FileWatcher.Event.Updated, update)
        }
        if (checkpointEntries.length > 0) {
          await FileCheckpoints.record({
            sessionID: ctx.sessionID,
            messageID: ctx.messageID,
            tool: "apply_patch",
            files: checkpointEntries,
          }).catch(() => undefined)
        }
      })

    const cfg = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      .catch(() => EffectiveConfig.effective())
      .catch(() => undefined)
    const lspFeedback = (
      await Promise.all(
        lspTargets.map((target) =>
          LspManager.postEditDiagnostics({
            workspaceRoot: Instance.directory,
            filePath: target.filePath,
            content: target.content,
            config: cfg?.lsp,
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
      const target = change.movePath ?? change.filePath
      return `M ${path.relative(Instance.worktree, target).replaceAll("\\", "/")}`
    })
    const header = `Success. Updated the following files:\n${summaryLines.join("\n")}`
    const diffSnippet = boundedEditDiffSnippet(metadata.diff)

    return {
      title: header,
      metadata,
      output: [header, diffSnippet, ...formatting, ...lspFeedback].filter(Boolean).join("\n\n"),
    }
  },
})
