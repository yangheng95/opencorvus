import { fileMutations } from "./file-mutations"
import z from "zod"
import * as path from "path"
import { Tool } from "./tool"
import { formattingFeedback, toolFileDiff } from "./text-change"
import DESCRIPTION from "./edit.txt"
import { File } from "../file"
import { publishFileChanges } from "./publish-file-changes"
import { FileTime } from "../file/time"
import { Instance } from "../project/instance"
import { replaceEditSpan } from "@/util/replace-exact"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { LspManager } from "@/lsp/manager"
import { assertExternalDirectory, writeScope } from "./external-directory"
import { executionFiles, executionProcessAuthority } from "./execution-files"
import { Format } from "../format"
import { assertWellFormedUnicode, decodeUtf8Text } from "@opencorvus-ai/util/text-decoding"
import { assertTextBytesNotBinary } from "./text-file"
import { Filesystem } from "../util/filesystem"

export function detectLineEnding(text: string): "\n" | "\r\n" {
  let crlfCount = 0
  let lfOnlyCount = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      if (i > 0 && text.charCodeAt(i - 1) === 13) crlfCount += 1
      else lfOnlyCount += 1
    }
  }
  return crlfCount > lfOnlyCount ? "\r\n" : "\n"
}

const EditHunkSchema = z
  .object({
    oldString: z.string().describe("Exact text to replace"),
    newString: z.string().describe("Replacement text (must differ)"),
    replaceAll: z.boolean().optional().describe("Replace all non-overlapping matches. Otherwise the match must be unique, including overlaps."),
  })
  .strict()

export const EditTool = Tool.define("edit", {
  description: DESCRIPTION,
  parameters: z
    .object({
      filePath: z.string().min(1, "filePath is required").describe("Target file path"),
      oldString: z.string().optional().describe("Exact text to replace (or use `edits`)"),
      newString: z.string().optional().describe("Replacement text (must differ)"),
      replaceAll: z
        .boolean()
        .optional()
        .describe("Replace all non-overlapping matches. Otherwise the match must be unique, including overlaps."),
      edits: z
        .array(EditHunkSchema)
        .min(1)
        .max(100)
        .optional()
        .describe("Atomic ordered replacements in one pass"),
    })
    .superRefine((params, ctx) => {
      const hasBatchEdits = Array.isArray(params.edits) && params.edits.length > 0
      if (hasBatchEdits && (params.oldString !== undefined || params.newString !== undefined)) {
        ctx.addIssue({
          code: "custom",
          path: ["edits"],
          message: "Ambiguous edit input: provide either oldString/newString or edits, not both.",
        })
      }
      if (hasBatchEdits && params.replaceAll !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["replaceAll"],
          message: "Ambiguous edit input: top-level replaceAll cannot be combined with edits; set replaceAll on each edit hunk.",
        })
      }
      if (!hasBatchEdits && (typeof params.oldString !== "string" || typeof params.newString !== "string")) {
        ctx.addIssue({
          code: "custom",
          path: typeof params.oldString !== "string" ? ["oldString"] : ["newString"],
          message: "oldString and newString are required when edits is not provided.",
        })
      }
    }),
  async execute(params, ctx) {
    const processAuthority = executionProcessAuthority(ctx)
    if (!params.filePath) {
      throw new Error("filePath is required")
    }

    const hasBatchEdits = Array.isArray(params.edits) && params.edits.length > 0
    if (hasBatchEdits && (params.oldString !== undefined || params.newString !== undefined)) {
      throw new Error("Ambiguous edit input: provide either oldString/newString or edits, not both.")
    }
    if (hasBatchEdits && params.replaceAll !== undefined) {
      throw new Error("Ambiguous edit input: top-level replaceAll cannot be combined with edits; set replaceAll on each edit hunk.")
    }
    if (!hasBatchEdits && (typeof params.oldString !== "string" || typeof params.newString !== "string")) {
      throw new Error("oldString and newString are required when edits is not provided.")
    }
    const hunks: ReadonlyArray<{ oldString: string; newString: string; replaceAll?: boolean }> = hasBatchEdits
      ? params.edits!
      : [{ oldString: params.oldString!, newString: params.newString!, replaceAll: params.replaceAll }]

    for (let index = 0; index < hunks.length; index += 1) {
      const hunk = hunks[index]!
      assertWellFormedUnicode(hunk.oldString, hasBatchEdits ? `edit hunk ${index + 1} oldString` : "edit oldString")
      assertWellFormedUnicode(hunk.newString, hasBatchEdits ? `edit hunk ${index + 1} newString` : "edit newString")
      if (hunk.oldString === hunk.newString) {
        throw new Error(
          hasBatchEdits
            ? `No changes to apply in edit hunk ${index + 1}/${hunks.length}: oldString and newString are identical.`
            : "No changes to apply: oldString and newString are identical.",
        )
      }
      if (hasBatchEdits && hunks.length > 1 && hunk.oldString === "") {
        throw new Error(
          `Edit hunk ${index + 1}/${hunks.length} has an empty oldString; empty oldString is only valid as a single new-file creation edit.`,
        )
      }
    }

    const normalizedFilePath = process.platform === "win32" ? Filesystem.windowsPath(params.filePath) : params.filePath
    const filePath = path.isAbsolute(normalizedFilePath)
      ? normalizedFilePath
      : path.join(Instance.directory, normalizedFilePath)
    const files = executionFiles(ctx)
    await assertExternalDirectory(ctx, filePath)
    const scope = await writeScope(ctx)
    await scope.checkWrite(filePath)

    let contentOld = ""
    let contentNew = ""
    let formatting = ""
    let status: "added" | "modified" = "modified"
    const checkpointWarning = await FileTime.withLock(filePath, async () => {
      await File.assertEditableTarget(filePath)
      const mutations = fileMutations(files, ctx)
      if (hunks.length === 1 && hunks[0]!.oldString === "") {
        const creationContent = hunks[0]!.newString
        status = "added"
        const existing = await files.lstat(filePath).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined
          throw error
        })
        if (existing) {
          throw new Error(
            `Edit failed: cannot create file with empty oldString because ${filePath} already exists. Read the file and provide a non-empty oldString to edit it.`,
          )
        }
        ctx.abort.throwIfAborted()
        await mutations.ensureParentDir(filePath)
        ctx.abort.throwIfAborted()
        const submittedBytes = Buffer.from(creationContent, "utf8")
        assertTextBytesNotBinary(submittedBytes, filePath)
        await mutations.create(filePath, submittedBytes)
        let afterBytes: Uint8Array
        try {
          const result = await mutations.format(filePath, candidate =>
            Format.file(candidate, processAuthority, { trigger: "tool_write", displayFile: filePath }),
          )
          if (typeof result.formatted === "object") formatting = result.formatted.warning
          afterBytes = result.afterBytes
          contentNew = result.afterBytes.toString("utf8")
        } catch (createError) {
          return mutations.rollback(createError)
        }
        formatting = [formatting, formattingFeedback(filePath, creationContent, contentNew)].filter(Boolean).join("\n")
        FileTime.read(ctx.sessionID, filePath, afterBytes, ctx.messageID)
        const afterMode = mutations.publicationMode(filePath)
        const warning = await FileCheckpoints.recordCommitted({
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          tool: "edit",
          files: [{ filePath, existedBefore: false, afterMode, afterBytes }],
        })
        await publishFileChanges(processAuthority, [{ file: filePath, event: "add" }])
        return warning
      }

      const stats = await files.stat(filePath).catch(() => undefined)
      if (!stats) throw new Error(`File ${filePath} not found`)
      if (stats.isDirectory()) throw new Error(`Path is a directory, not a file: ${filePath}`)
      const beforeBytes = await mutations.observe(filePath)
      FileTime.assertUnmodifiedIfObserved(ctx.sessionID, filePath, beforeBytes)
      assertTextBytesNotBinary(beforeBytes, filePath)
      contentOld = decodeUtf8Text(beforeBytes)
      const ending = detectLineEnding(contentOld)
      let working = contentOld
      for (let index = 0; index < hunks.length; index += 1) {
        const hunk = hunks[index]!
        try {
          working = replaceEditSpan(working, hunk.oldString, hunk.newString, ending, hunk.replaceAll)
        } catch (error) {
          if (hasBatchEdits) {
            const detail = error instanceof Error ? error.message : String(error)
            throw new Error(`Edit hunk ${index + 1}/${hunks.length} failed (no changes written): ${detail}`)
          }
          throw error
        }
      }
      contentNew = working
      const submitted = contentNew

      const submittedBytes = Buffer.from(submitted, "utf8")
      assertTextBytesNotBinary(submittedBytes, filePath)
      ctx.abort.throwIfAborted()
      await mutations.update(filePath, beforeBytes, submittedBytes)
      let afterBytes: Uint8Array
      try {
        const result = await mutations.format(filePath, candidate =>
          Format.file(candidate, processAuthority, { trigger: "tool_write", displayFile: filePath }),
        )
        if (typeof result.formatted === "object") formatting = result.formatted.warning
        afterBytes = result.afterBytes
        contentNew = result.afterBytes.toString("utf8")
      } catch (editError) {
        return mutations.rollback(editError)
      }
      formatting = [formatting, formattingFeedback(filePath, submitted, contentNew)].filter(Boolean).join("\n")
      FileTime.read(ctx.sessionID, filePath, afterBytes, ctx.messageID)
      const afterMode = mutations.publicationMode(filePath)
      const warning = await FileCheckpoints.recordCommitted({
        sessionID: ctx.sessionID,
        messageID: ctx.messageID,
        tool: "edit",
        files: [{ filePath, existedBefore: true, beforeMode: stats?.mode, afterMode, beforeBytes, afterBytes }],
      })
      await publishFileChanges(processAuthority, [{ file: filePath, event: "change" }])
      return warning
    }, ctx.abort)

    const lspDiagnostics = await LspManager.postEditDiagnostics({
      workspaceRoot: Instance.directory,
      filePath,
      content: contentNew,
      config: scope.config.lsp,
    }).catch(() => "")

    const { diff, filediff } = toolFileDiff(filePath, contentOld, contentNew, status)

    ctx.metadata({
      metadata: {
        diff,
        filediff,
      },
    })

    const diffSnippet = boundedEditDiffSnippet(diff)
    return {
      metadata: {
        diff,
        filediff,
      },
      title: `${path.relative(Instance.worktree, filePath)}`,
      // When a configured formatter rewrote the file, `formatting` already provides the authoritative
      // unified diff from submitted -> committed text; avoid emitting two overlapping unified patches.
      output: ["Edit applied successfully.", checkpointWarning, lspDiagnostics, formatting || diffSnippet].filter(Boolean).join("\n\n"),
    }
  },
})

export function boundedEditDiffSnippet(diff: string, maxLines = 40, maxChars = 4000): string {
  if (!diff.trim()) return ""
  const rawLines = diff.split("\n")
  // Drop noisy `Index:` and `===...` headers emitted by `createTwoFilesPatch`, keeping unified hunk context.
  const filtered = rawLines.filter((line) => !line.startsWith("Index:") && !/^={10,}$/.test(line))
  const lines = filtered.length > 0 ? filtered : rawLines
  const selected: string[] = []
  let chars = 0
  let clipped = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    const nextChars = chars + line.length + (selected.length > 0 ? 1 : 0)
    if (selected.length >= maxLines || nextChars > maxChars) {
      clipped = true
      break
    }
    selected.push(line)
    chars = nextChars
  }
  if (selected.length === 0) {
    return `${lines[0]!.slice(0, maxChars)}\n... (diff truncated)`
  }
  if (clipped) {
    const remaining = lines.length - selected.length
    selected.push(`... (${remaining} more diff line${remaining === 1 ? "" : "s"} truncated)`)
  }
  return selected.join("\n")
}
