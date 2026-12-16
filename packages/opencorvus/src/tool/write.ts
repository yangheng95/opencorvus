import z from "zod"
import { ATTACHMENT_WRITE_URL_PATTERN } from "@opencorvus-ai/transport-protocol"
import { randomUUID } from "node:crypto"
import * as path from "path"
import { Tool } from "./tool"
import DESCRIPTION from "./write.txt"
import { Bus } from "../bus"
import { File } from "../file"
import { FileWatcher } from "../file/watcher"
import { FileTime } from "../file/time"
import { Instance } from "../project/instance"
import { formattingFeedback, toolFileDiff } from "./text-change"
import { assertExternalDirectory, writeScope } from "./external-directory"
import { executionFiles, executionProcessAuthority } from "./execution-files"
import { AttachmentStore } from "../storage/attachment-store"
import { ConversationHistory } from "../memory/conversation-history"
import { attachmentLocatorPattern } from "../session/attachment-index"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { LspManager } from "@/lsp/manager"
import { Format } from "../format"
import { decodeUtf8Text } from "@opencorvus-ai/util/text-decoding"
import { Filesystem } from "../util/filesystem"

const originalReference = z.string().regex(
  new RegExp(ATTACHMENT_WRITE_URL_PATTERN.source + "|" + attachmentLocatorPattern.source),
  "Use the attachmentRefs locator or the original attachment URL with its complete 64-character content ID and extension.",
)
const saveAttachment = z.strictObject({
  attachmentUrl: originalReference.describe("Upload read/write locator, history_context attachmentRefs locator or exact project attachment URL from source.url"),
  filePath: z.string().describe("New destination file path (FileConflictError if existing)"),
})

// The caller owns the destination's FileTime lock. Stage through the same
// execution authority, then compare the actual destination just before publish.
async function replaceAttachment(
  files: ReturnType<typeof executionFiles>, filepath: string, mode: number,
  before: Buffer, after: Buffer, signal: AbortSignal,
) {
  const staged = path.join(path.dirname(filepath), `.oc-write-${randomUUID()}.tmp`)
  try {
    await files.writeFile(staged, after, { flag: "wx", mode: mode & 0o777 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") await files.rm(staged, { force: true }).catch(() => undefined)
    throw error
  }
  try {
    signal.throwIfAborted()
    const current = await files.readFile(filepath)
    if (!before.equals(current)) throw replacementConflict(filepath)
    signal.throwIfAborted()
    await files.rename(staged, filepath)
  } catch (error) {
    await files.rm(staged, { force: true }).catch(() => undefined)
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") throw replacementConflict(filepath)
    throw error
  }
}

async function verifiedOriginal(projectID: string, locator: string, signal: AbortSignal) {
  const { url, filename } = ConversationHistory.resolveAttachmentLocator(locator, projectID)
  const { bytes, reference } = await AttachmentStore.readVerifiedReference({ projectID, url, signal })
  return { bytes, reference: filename ? { ...reference, filename } : reference }
}

function replacementConflict(filepath: string) {
  return new File.WriteConflictError({
    path: filepath,
    message: `File ${filepath} no longer matches the expected original. Read the current destination again before replacing it.`,
  })
}

export const WriteTool = Tool.define("write", {
  description: DESCRIPTION,
  parameters: z.union([
    z
      .object({
        content: z.string().describe("Text content to write"),
        filePath: z.string().describe("Target file path"),
      })
      .strict(),
    saveAttachment,
    saveAttachment.extend({
      filePath: z.string().describe("Existing destination file to replace"),
      expectedAttachmentUrl: originalReference.describe("Locator or URL of the current destination's original. Must match its bytes before replacement."),
    }),
  ]),
  async execute(params, ctx) {
    const processAuthority = executionProcessAuthority(ctx)
    const normalizedFilePath = process.platform === "win32" ? Filesystem.windowsPath(params.filePath) : params.filePath
    const filepath = path.isAbsolute(normalizedFilePath)
      ? normalizedFilePath
      : path.join(Instance.directory, normalizedFilePath)
    await assertExternalDirectory(ctx, filepath)
    const scope = await writeScope(ctx)
    await scope.checkWrite(filepath)

    const written = await FileTime.withLock(filepath, async () => {
      await File.assertEditableTarget(filepath)
      const files = executionFiles(ctx)
      const expected = "expectedAttachmentUrl" in params ? params.expectedAttachmentUrl : undefined
      const stat = await (expected ? files.lstat(filepath) : files.stat(filepath)).catch(error => {
        if (error?.code === "ENOENT") return undefined
        throw error
      })
      const exists = Boolean(stat)
      let attachment: AttachmentStore.Reference | undefined
      let previousSource: AttachmentStore.Reference | undefined
      let textChange: ReturnType<typeof toolFileDiff> | undefined
      let formatting = ""
      let committedBytes: Uint8Array
      let priorBytesForCheckpoint: Uint8Array | undefined
      let finalContentForLsp: string | undefined
      if ("attachmentUrl" in params) {
        const conflict = () => new File.ConflictError({ path: filepath, message: `File already exists: ${filepath}` })
        const projectID = Tool.requireExecutionAuthority(ctx).projectID
        if (!expected && exists) throw conflict()
        const snapshot = await verifiedOriginal(projectID, params.attachmentUrl, ctx.abort)
        ctx.abort.throwIfAborted()
        if (expected) {
          if (!stat?.isFile()) throw replacementConflict(filepath)
          const original = await verifiedOriginal(projectID, expected, ctx.abort)
          ctx.abort.throwIfAborted()
          if (stat.size !== original.bytes.length) throw replacementConflict(filepath)
          await replaceAttachment(files, filepath, stat.mode, original.bytes, snapshot.bytes, ctx.abort)
          previousSource = original.reference
          priorBytesForCheckpoint = original.bytes
        } else {
          await files.mkdir(path.dirname(filepath), { recursive: true })
          ctx.abort.throwIfAborted()
          try {
            await files.writeFile(filepath, snapshot.bytes, { flag: "wx" })
          } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === "EEXIST") throw conflict()
            throw error
          }
        }
        attachment = snapshot.reference
        committedBytes = snapshot.bytes
      } else {
        const beforeBytes = exists ? await files.readFile(filepath) : Buffer.alloc(0)
        if (exists) priorBytesForCheckpoint = beforeBytes
        if (exists) FileTime.assert(ctx.sessionID, filepath, beforeBytes)
        const contentOld = exists ? decodeUtf8Text(beforeBytes) : ""

        ctx.abort.throwIfAborted()
        await files.mkdir(path.dirname(filepath), { recursive: true })
        ctx.abort.throwIfAborted()
        const submittedBytes = Buffer.from(params.content, "utf8")
        await files.writeFile(filepath, submittedBytes)
        let afterBytes: Uint8Array
        let contentNew: string
        try {
          const formatted = await Format.file(filepath, processAuthority, { trigger: "tool_write" })
          if (formatted) {
            afterBytes = await files.readFile(filepath)
            contentNew = Buffer.from(afterBytes).toString("utf8")
          } else {
            afterBytes = submittedBytes
            contentNew = submittedBytes.toString("utf8")
          }
        } catch (writeError) {
          if (exists) {
            await files.writeFile(filepath, beforeBytes).catch(() => undefined)
            FileTime.read(ctx.sessionID, filepath, beforeBytes, ctx.messageID)
          } else {
            await files.rm(filepath).catch(() => undefined)
          }
          throw writeError
        }
        committedBytes = afterBytes
        finalContentForLsp = contentNew
        formatting = formattingFeedback(filepath, params.content, contentNew)
        textChange = toolFileDiff(filepath, contentOld, contentNew, exists ? "modified" : "added")
      }
      await Bus.publish(File.Event.Edited, {
        file: filepath,
        processAuthority,
      })
      await Bus.publish(FileWatcher.Event.Updated, {
        file: filepath,
        event: exists ? "change" : "add",
      })
      FileTime.read(ctx.sessionID, filepath, committedBytes, ctx.messageID)
      const checkpointWarning = await FileCheckpoints.recordCommitted({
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
      })
      return { exists, attachment, previousSource, textChange, formatting, finalContentForLsp, checkpointWarning }
    }, ctx.abort)

    const lspDiagnostics =
      written.finalContentForLsp !== undefined
        ? await LspManager.postEditDiagnostics({
            workspaceRoot: Instance.directory,
            filePath: filepath,
            content: written.finalContentForLsp,
            config: scope.config.lsp,
          }).catch(() => "")
        : ""

    return {
      title: path.relative(Instance.worktree, filepath),
      metadata: {
        filepath,
        exists: written.exists,
        ...(written.attachment ? { source: written.attachment, bytes: written.attachment.size } : {}),
        ...(written.previousSource ? { previousSource: written.previousSource } : {}),
        ...written.textChange,
      },
      output: [
        written.attachment ? "Wrote attachment file successfully." : "Wrote file successfully.",
        written.checkpointWarning,
        written.formatting,
        lspDiagnostics,
      ]
        .filter(Boolean)
        .join("\n\n"),
    }
  },
})
