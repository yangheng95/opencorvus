import z from "zod"
import * as path from "path"
import { Tool } from "./tool"
import { createTwoFilesPatch, diffLines } from "diff"
import DESCRIPTION from "./write.txt"
import { Bus } from "../bus"
import { File } from "../file"
import { FileWatcher } from "../file/watcher"
import { FileTime } from "../file/time"
import { Instance } from "../project/instance"
import { trimDiff } from "./edit"
import { assertBuildWriteDirectory, assertExternalDirectory } from "./external-directory"
import { executionFiles, executionProcessAuthority } from "./execution-files"
import { AttachmentStore } from "../storage/attachment-store"
import type { FileDiff } from "../snapshot/types"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { LspManager } from "@/lsp/manager"
import { EffectiveConfig } from "@/config/effective"
import { Format } from "../format"
import { formattingFeedback } from "./formatting-feedback"
import { decodeUtf8Text } from "@opencorvus-ai/util/text-decoding"
import { Filesystem } from "../util/filesystem"

export const MAX_WRITE_INLINE_DIFF_CHARS = 256 * 1024

export const WriteTool = Tool.define("write", {
  description: DESCRIPTION,
  parameters: z.union([
    z
      .object({
        content: z.string().describe("The text content to write to the file"),
        filePath: z.string().describe("The absolute destination file path"),
      })
      .strict(),
    z
      .object({
        attachmentUrl: z
          .string()
          .regex(/^\/attachment\/[^/\\?#]+\/[^/\\?#]+$/)
          .describe("The exact canonical attachment URL to save as a new local file, preserving its bytes"),
        filePath: z
          .string()
          .describe("The absolute destination path for a new file; an existing entry returns FileConflictError"),
      })
      .strict(),
  ]),
  async execute(params, ctx) {
    const processAuthority = executionProcessAuthority(ctx)
    const normalizedFilePath = process.platform === "win32" ? Filesystem.windowsPath(params.filePath) : params.filePath
    const filepath = path.isAbsolute(normalizedFilePath)
      ? normalizedFilePath
      : path.join(Instance.directory, normalizedFilePath)
    await assertExternalDirectory(ctx, filepath)
    await assertBuildWriteDirectory(ctx, filepath)

    const written = await FileTime.withLock(filepath, async () => {
      ctx.abort.throwIfAborted()
      const files = executionFiles(ctx)
      const stat = await files.stat(filepath).catch(() => undefined)
      const exists = Boolean(stat)
      let attachment: AttachmentStore.Reference | undefined
      let textChange: { diff: string; filediff: FileDiff } | undefined
      let formatting = ""
      let committedBytes: Uint8Array
      let priorBytesForCheckpoint: Uint8Array | undefined
      let finalContentForLsp: string | undefined
      if ("attachmentUrl" in params) {
        const conflict = () => new File.ConflictError({ path: filepath, message: `File already exists: ${filepath}` })
        if (exists) throw conflict()
        const snapshot = await AttachmentStore.readVerifiedReference({
          projectID: Tool.requireExecutionAuthority(ctx).projectID,
          url: params.attachmentUrl,
        })
        ctx.abort.throwIfAborted()
        await files.mkdir(path.dirname(filepath), { recursive: true })
        try {
          await files.writeFile(filepath, snapshot.bytes, { flag: "wx" })
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === "EEXIST") throw conflict()
          throw error
        }
        attachment = snapshot.reference
        committedBytes = snapshot.bytes
      } else {
        const beforeBytes = exists ? await files.readFile(filepath) : Buffer.alloc(0)
        if (exists) priorBytesForCheckpoint = beforeBytes
        if (exists) FileTime.assert(ctx.sessionID, filepath, beforeBytes)
        let oldUtf8Valid = true
        let contentOld = ""
        if (exists) {
          try {
            contentOld = decodeUtf8Text(beforeBytes)
          } catch {
            oldUtf8Valid = false
          }
        }

        await files.mkdir(path.dirname(filepath), { recursive: true })
        await files.writeFile(filepath, params.content)
        let afterBytes: Uint8Array
        try {
          await Format.file(filepath, processAuthority)
          afterBytes = await files.readFile(filepath)
        } catch (writeError) {
          if (exists) {
            await files.writeFile(filepath, beforeBytes).catch(() => undefined)
            FileTime.read(ctx.sessionID, filepath, beforeBytes)
          } else {
            await files.rm(filepath).catch(() => undefined)
          }
          throw writeError
        }
        committedBytes = afterBytes
        const contentNew = Buffer.from(afterBytes).toString("utf8")
        finalContentForLsp = contentNew
        formatting = formattingFeedback(filepath, params.content, contentNew)
        const computeInlineDiff = oldUtf8Valid && contentOld.length + contentNew.length <= MAX_WRITE_INLINE_DIFF_CHARS
        const filediff: FileDiff = {
          file: filepath,
          before: computeInlineDiff ? contentOld : "",
          after: computeInlineDiff ? contentNew : "",
          status: exists ? "modified" : "added",
          additions: 0,
          deletions: 0,
        }
        let diff = ""
        if (computeInlineDiff) {
          for (const change of diffLines(contentOld, contentNew)) {
            if (change.added) filediff.additions += change.count || 0
            if (change.removed) filediff.deletions += change.count || 0
          }
          diff = trimDiff(createTwoFilesPatch(filepath, filepath, contentOld, contentNew))
        } else {
          const newLines = contentNew ? contentNew.split("\n").length : 0
          filediff.additions = newLines
          diff = `[Inline diff omitted for ${oldUtf8Valid ? "large" : "non-UTF-8 prior"} file (${beforeBytes.byteLength} -> ${afterBytes.byteLength} bytes)]`
        }
        textChange = { diff, filediff }
      }
      await Bus.publish(File.Event.Edited, {
        file: filepath,
        processAuthority,
      })
      await Bus.publish(FileWatcher.Event.Updated, {
        file: filepath,
        event: exists ? "change" : "add",
      })
      FileTime.read(ctx.sessionID, filepath, committedBytes)
      await FileCheckpoints.record({
        sessionID: ctx.sessionID,
        messageID: ctx.messageID,
        tool: "write",
        files: [
          {
            filePath: filepath,
            existedBefore: exists,
            ...(priorBytesForCheckpoint ? { beforeBytes: priorBytesForCheckpoint } : {}),
            afterBytes: committedBytes,
          },
        ],
      }).catch(() => undefined)
      return { exists, attachment, textChange, formatting, finalContentForLsp }
    })

    const cfg = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      .catch(() => EffectiveConfig.effective())
      .catch(() => undefined)
    const lspDiagnostics =
      written.finalContentForLsp !== undefined
        ? await LspManager.postEditDiagnostics({
            workspaceRoot: Instance.directory,
            filePath: filepath,
            content: written.finalContentForLsp,
            config: cfg?.lsp,
          }).catch(() => "")
        : ""

    return {
      title: path.relative(Instance.worktree, filepath),
      metadata: {
        filepath,
        exists: written.exists,
        ...(written.attachment ? { source: written.attachment, bytes: written.attachment.size } : {}),
        ...written.textChange,
      },
      output: [
        written.attachment ? "Wrote attachment file successfully." : "Wrote file successfully.",
        written.formatting,
        lspDiagnostics,
      ]
        .filter(Boolean)
        .join("\n\n"),
    }
  },
})
