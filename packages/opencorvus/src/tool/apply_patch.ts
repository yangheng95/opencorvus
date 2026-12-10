import z from "zod"
import * as path from "path"
import { Tool } from "./tool"
import { Bus } from "../bus"
import { FileWatcher } from "../file/watcher"
import { Instance } from "../project/instance"
import { Patch } from "../patch"
import { createTwoFilesPatch, diffLines } from "diff"
import { assertBuildWriteDirectory, assertExternalDirectory } from "./external-directory"
import { trimDiff } from "./edit"
import DESCRIPTION from "./apply_patch.txt"
import { File } from "../file"
import { executionFiles, executionProcessAuthority } from "./execution-files"
import { Format } from "../format"
import { formattingFeedback } from "./formatting-feedback"
import { FileTime } from "../file/time"
import { decodeUtf8Text } from "@opencorvus-ai/util/text-decoding"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { LspManager } from "@/lsp/manager"
import { EffectiveConfig } from "@/config/effective"

const PatchParams = z.object({
  patchText: z.string().describe("The full patch text that describes all changes to be made"),
})

export const ApplyPatchTool = Tool.define("apply_patch", {
  description: DESCRIPTION,
  parameters: PatchParams,
  async execute(params, ctx) {
    const processAuthority = executionProcessAuthority(ctx)
    if (!params.patchText) {
      throw new Error("patchText is required")
    }

    // Parse the patch to get hunks
    let hunks: Patch.Hunk[]
    try {
      const parseResult = Patch.parsePatch(params.patchText)
      hunks = parseResult.hunks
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

    // Validate file paths and check permissions
    const fileChanges: Array<{
      filePath: string
      oldContent: string
      oldBytes?: Buffer
      newContent: string
      type: "add" | "update" | "delete" | "move"
      movePath?: string
    }> = []

    const taskFileHost = executionFiles(ctx)

    for (const hunk of hunks) {
      const filePath = path.resolve(Instance.directory, hunk.path)
      await assertBuildWriteDirectory(ctx, filePath)
      await assertExternalDirectory(ctx, filePath)

      switch (hunk.type) {
        case "add": {
          await Patch.assertNewFileTargetDoesNotExist(filePath, "Add File", taskFileHost)

          const oldContent = ""
          const newContent =
            hunk.contents.length === 0 || hunk.contents.endsWith("\n") ? hunk.contents : `${hunk.contents}\n`
          fileChanges.push({
            filePath,
            oldContent,
            newContent,
            type: "add",
          })
          break
        }

        case "update": {
          // Check if file exists for update
          const stats = await taskFileHost.stat(filePath).catch(() => null)
          if (!stats || stats.isDirectory()) {
            throw new Error(`apply_patch verification failed: Failed to read file to update: ${filePath}`)
          }

          const oldBytes = await taskFileHost.readFile(filePath)
          const oldContent = decodeUtf8Text(oldBytes)
          let newContent = oldContent

          // Apply the update chunks to get new content
          try {
            const fileUpdate = Patch.deriveNewContentsFromContent(filePath, oldContent, hunk.chunks)
            newContent = fileUpdate.content
          } catch (error) {
            throw new Error(`apply_patch verification failed: ${error}`)
          }

          const movePath = hunk.move_path ? path.resolve(Instance.directory, hunk.move_path) : undefined
          await assertBuildWriteDirectory(ctx, movePath)
          await assertExternalDirectory(ctx, movePath)
          if (movePath) await Patch.assertNewFileTargetDoesNotExist(movePath, "Move to", taskFileHost)

          fileChanges.push({
            filePath,
            oldContent,
            oldBytes,
            newContent,
            type: hunk.move_path ? "move" : "update",
            movePath,
          })
          break
        }

        case "delete": {
          const oldBytes = await taskFileHost.readFile(filePath).catch((error) => {
            throw new Error(`apply_patch verification failed: ${error}`)
          })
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
      let additions = 0
      let deletions = 0
      for (const part of diffLines(change.oldContent, change.newContent)) {
        if (part.added) additions += part.count || 0
        if (part.removed) deletions += part.count || 0
      }
      return {
        filePath: change.filePath,
        relativePath: path.relative(Instance.worktree, change.movePath ?? change.filePath).replaceAll("\\", "/"),
        type: change.type,
        diff: trimDiff(createTwoFilesPatch(change.filePath, change.filePath, change.oldContent, change.newContent)),
        before: change.oldContent,
        after: change.newContent,
        additions,
        deletions,
        movePath: change.movePath,
      }
    }
    let metadata = { files: [] as ReturnType<typeof comparison>[], diff: "" }
    const formatting: string[] = []
    const checkpointEntries: Array<{
      filePath: string
      existedBefore: boolean
      beforeBytes?: Uint8Array
      afterBytes?: Uint8Array
    }> = []
    const lspTargets: Array<{ filePath: string; content: string }> = []

    // Publish only sections whose mutation, formatting and readback completed.
    // Always record rollback checkpoints for already-mutated files even if a later section fails or aborts.
    try {
      for (const change of fileChanges) {
        const updates: Array<{ file: string; event: "add" | "change" | "unlink" }> = []
        const edited = change.type === "delete" ? undefined : (change.movePath ?? change.filePath)
        await FileTime.withLocks([change.filePath, ...(change.movePath ? [change.movePath] : [])], async () => {
          ctx.abort.throwIfAborted()
          if (change.oldBytes) {
            await Patch.assertFileContentsUnchanged(change.filePath, change.oldBytes, taskFileHost)
          }
          ctx.abort.throwIfAborted()
          switch (change.type) {
            case "add":
              // Create parent directories (recursive: true is safe on existing/root dirs)
              await taskFileHost.mkdir(path.dirname(change.filePath), { recursive: true })
              await taskFileHost.writeFile(change.filePath, change.newContent, { encoding: "utf-8", flag: "wx" })
              updates.push({ file: change.filePath, event: "add" })
              break

            case "update":
              await taskFileHost.writeFile(change.filePath, change.newContent, "utf-8")
              updates.push({ file: change.filePath, event: "change" })
              break

            case "move":
              if (change.movePath) {
                // Create parent directories (recursive: true is safe on existing/root dirs)
                await taskFileHost.mkdir(path.dirname(change.movePath), { recursive: true })
                await taskFileHost.writeFile(change.movePath, change.newContent, { encoding: "utf-8", flag: "wx" })
                await Patch.assertFileContentsUnchanged(change.filePath, change.oldBytes!, taskFileHost)
                await taskFileHost.rm(change.filePath)
                updates.push({ file: change.filePath, event: "unlink" })
                updates.push({ file: change.movePath, event: "add" })
              }
              break

            case "delete":
              await taskFileHost.rm(change.filePath)
              updates.push({ file: change.filePath, event: "unlink" })
              break
          }

          if (edited) {
            await Format.file(edited, processAuthority)
            const afterBytes = await taskFileHost.readFile(edited)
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
        })

        const files = [...metadata.files, comparison(change)]
        metadata = { files, diff: files.map((file) => file.diff + "\n").join("") }
        ctx.metadata({ metadata })
        if (edited) {
          await Bus.publish(File.Event.Edited, {
            file: edited,
            processAuthority,
          })
        }
        for (const update of updates) {
          await Bus.publish(FileWatcher.Event.Updated, update)
        }
      }
    } finally {
      if (checkpointEntries.length > 0) {
        await FileCheckpoints.record({
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          tool: "apply_patch",
          files: checkpointEntries,
        }).catch(() => undefined)
      }
    }

    const cfg = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      .catch(() => EffectiveConfig.effective())
      .catch(() => undefined)
    const lspFeedback: string[] = []
    for (const target of lspTargets) {
      const diag = await LspManager.postEditDiagnostics({
        workspaceRoot: Instance.directory,
        filePath: target.filePath,
        content: target.content,
        config: cfg?.lsp,
      }).catch(() => "")
      if (diag) lspFeedback.push(diag)
    }

    // Generate output summary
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
    const output = `Success. Updated the following files:\n${summaryLines.join("\n")}`

    return {
      title: output,
      metadata,
      output: [output, ...formatting, ...lspFeedback].filter(Boolean).join("\n\n"),
    }
  },
})
