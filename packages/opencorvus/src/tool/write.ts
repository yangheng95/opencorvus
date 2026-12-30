import z from "zod"
import { ATTACHMENT_WRITE_URL_PATTERN } from "@opencorvus-ai/transport-protocol"
import { fileMutations } from "./file-mutations"
import * as path from "path"
import { Tool } from "./tool"
import DESCRIPTION from "./write.txt"
import { File } from "../file"
import { publishFileChanges } from "./publish-file-changes"
import { FileTime } from "../file/time"
import { Instance } from "../project/instance"
import { formattingFeedback, toolFileDiff } from "./text-change"
import { assertExternalDirectory, assertValidToolFilePath, writeScope } from "./external-directory"
import { executionFiles, executionProcessAuthority } from "./execution-files"
import { AttachmentStore } from "../storage/attachment-store"
import { ConversationHistory } from "../memory/conversation-history"
import { attachmentLocatorPattern } from "../session/attachment-index"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { LspManager } from "@/lsp/manager"
import { Format } from "../format"
import { assertWellFormedUnicode, decodeUtf8Text } from "@opencorvus-ai/util/text-decoding"
import { assertTextBytesNotBinary, BinaryTextFileError } from "./text-file"
import { Filesystem } from "../util/filesystem"

const originalReference = z.string().regex(
  new RegExp(ATTACHMENT_WRITE_URL_PATTERN.source + "|" + attachmentLocatorPattern.source),
  "Use the attachmentRefs locator or the original attachment URL with its complete 64-character content ID and extension.",
)
const saveAttachment = z.strictObject({
  attachmentUrl: originalReference.describe("Upload read/write locator, history_context attachmentRefs locator or exact project attachment URL from source.url"),
  filePath: z.string().min(1).describe("New destination file path (FileConflictError if existing)"),
})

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
        filePath: z.string().min(1).describe("Target file path"),
      })
      .strict(),
    saveAttachment,
    saveAttachment.extend({
      filePath: z.string().min(1).describe("Existing destination file to replace"),
      expectedAttachmentUrl: originalReference.describe("Locator or URL of the current destination's original. Must match its bytes before replacement."),
    }),
  ]),
  async execute(params, ctx) {
    const processAuthority = executionProcessAuthority(ctx)
    assertValidToolFilePath(params.filePath)
    const normalizedFilePath = process.platform === "win32" ? Filesystem.windowsPath(params.filePath) : params.filePath
    const filepath = path.isAbsolute(normalizedFilePath)
      ? normalizedFilePath
      : path.join(Instance.directory, normalizedFilePath)
    assertValidToolFilePath(params.filePath, filepath)
    await assertExternalDirectory(ctx, filepath)
    const scope = await writeScope(ctx)
    await scope.checkWrite(filepath)

    const written = await FileTime.withLock(filepath, async () => {
      const expected = "expectedAttachmentUrl" in params ? params.expectedAttachmentUrl : undefined
      await File.assertEditableTarget(filepath, undefined, { allowMissing: expected === undefined })
      const files = executionFiles(ctx)
      const mutations = fileMutations(files, ctx)
      const stat = await (expected ? files.lstat(filepath) : files.stat(filepath)).catch(error => {
        if (error?.code === "ENOENT") return undefined
        throw error
      })
      if (stat?.isDirectory()) {
        throw new Error(`Path is a directory, not a file: ${filepath}`)
      }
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
          await mutations.observe(filepath, false)
          const original = await verifiedOriginal(projectID, expected, ctx.abort)
          ctx.abort.throwIfAborted()
          if (stat.size !== original.bytes.length) throw replacementConflict(filepath)
          await mutations.update(filepath, original.bytes, snapshot.bytes)
          previousSource = original.reference
          priorBytesForCheckpoint = original.bytes
        } else {
          await files.mkdir(path.dirname(filepath), { recursive: true })
          ctx.abort.throwIfAborted()
          try {
            await mutations.create(filepath, snapshot.bytes)
          } catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === "EEXIST") throw conflict()
            throw error
          }
        }
        attachment = snapshot.reference
        committedBytes = snapshot.bytes
      } else {
        assertWellFormedUnicode(params.content, "write content")
        const beforeBytes = exists ? await mutations.observe(filepath) : Buffer.alloc(0)
        if (exists) priorBytesForCheckpoint = beforeBytes
        if (exists) {
          try {
            assertTextBytesNotBinary(beforeBytes, filepath)
          } catch (error) {
            if (error instanceof BinaryTextFileError) {
              throw new BinaryTextFileError(
                error.reason,
                filepath,
                error.byteOffset,
                `Cannot overwrite binary file ${filepath} with text content (${error.detail}). To replace an existing binary file, call write with attachmentUrl and expectedAttachmentUrl (from Read's source.url).`,
              )
            }
            throw error
          }
          FileTime.assert(ctx.sessionID, filepath, beforeBytes)
        }
        const contentOld = exists ? decodeUtf8Text(beforeBytes) : ""

        ctx.abort.throwIfAborted()
        await mutations.ensureParentDir(filepath)
        ctx.abort.throwIfAborted()
        const submittedBytes = Buffer.from(params.content, "utf8")
        assertTextBytesNotBinary(submittedBytes, filepath)
        if (exists) await mutations.update(filepath, beforeBytes, submittedBytes)
        else await mutations.create(filepath, submittedBytes)
        let afterBytes: Uint8Array
        let contentNew: string
        try {
          const result = await mutations.format(filepath, candidate =>
            Format.file(candidate, processAuthority, { trigger: "tool_write", displayFile: filepath }),
          )
          if (typeof result.formatted === "object") formatting = result.formatted.warning
          afterBytes = result.afterBytes
          contentNew = result.afterBytes.toString("utf8")
        } catch (writeError) {
          return mutations.rollback(writeError)
        }
        committedBytes = afterBytes
        finalContentForLsp = contentNew
        formatting = [formatting, formattingFeedback(filepath, params.content, contentNew)].filter(Boolean).join("\n")
        textChange = toolFileDiff(filepath, contentOld, contentNew, exists ? "modified" : "added")
      }
      // The bytes have committed. Preserve their comparison even if a later
      // notification, diagnostic or post-tool hook fails.
      const metadata = {
        filepath,
        exists,
        ...(attachment ? { source: attachment, bytes: attachment.size } : {}),
        ...(previousSource ? { previousSource } : {}),
        ...textChange,
      }
      FileTime.read(ctx.sessionID, filepath, committedBytes, ctx.messageID)
      const afterMode = mutations.publicationMode(filepath)
      const checkpointWarning = await FileCheckpoints.recordCommitted({
        sessionID: ctx.sessionID,
        messageID: ctx.messageID,
        tool: "write",
        files: [
          {
            filePath: filepath,
            existedBefore: exists,
            beforeMode: stat?.mode,
            afterMode,
            ...(priorBytesForCheckpoint ? { beforeBytes: priorBytesForCheckpoint } : {}),
            afterBytes: committedBytes,
          },
        ],
      })
      ctx.metadata({ metadata })
      await publishFileChanges(processAuthority, [{ file: filepath, event: exists ? "change" : "add" }])
      return { metadata, formatting, finalContentForLsp, checkpointWarning }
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
      metadata: written.metadata,
      output: [
        written.metadata.source ? "Wrote attachment file successfully." : "Wrote file successfully.",
        written.checkpointWarning,
        lspDiagnostics,
        written.formatting,
      ]
        .filter(Boolean)
        .join("\n\n"),
    }
  },
})
