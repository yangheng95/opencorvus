import z from "zod"
import * as path from "path"
import { Tool } from "./tool"
import { createTwoFilesPatch, diffLines } from "diff"
import DESCRIPTION from "./edit.txt"
import { File } from "../file"
import { FileWatcher } from "../file/watcher"
import { Bus } from "../bus"
import { FileTime } from "../file/time"
import { Instance } from "../project/instance"
import { Snapshot } from "@/snapshot"
import { replaceExact } from "@/util/replace-exact"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { LspManager } from "@/lsp/manager"
import { EffectiveConfig } from "@/config/effective"
import { assertBuildWriteDirectory, assertExternalDirectory } from "./external-directory"
import { executionFiles, executionProcessAuthority } from "./execution-files"
import { Format } from "../format"
import { formattingFeedback } from "./formatting-feedback"
import { decodeUtf8Text } from "@opencorvus-ai/util/text-decoding"
import { Filesystem } from "../util/filesystem"

export const MAX_EDIT_INLINE_DIFF_CHARS = 256 * 1024

function normalizeLineEndings(text: string): string {
  return text.replaceAll("\r\n", "\n")
}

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

function convertToLineEnding(text: string, ending: "\n" | "\r\n") {
  if (ending === "\n") return text
  return text.replaceAll("\n", "\r\n")
}

const EditHunkSchema = z
  .object({
    oldString: z.string().describe("Exact text to replace"),
    newString: z.string().describe("Replacement text (must differ)"),
    replaceAll: z.boolean().optional().describe("Replace all matches"),
  })
  .strict()

export const EditTool = Tool.define("edit", {
  description: DESCRIPTION,
  parameters: z.object({
    filePath: z.string().describe("Target file path"),
    oldString: z.string().optional().describe("Exact text to replace (or use `edits`)"),
    newString: z.string().optional().describe("Replacement text (must differ)"),
    replaceAll: z.boolean().optional().describe("Replace all matches"),
    edits: z
      .array(EditHunkSchema)
      .min(1)
      .max(100)
      .optional()
      .describe("Atomic ordered replacements in one pass"),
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
    if (!hasBatchEdits && (typeof params.oldString !== "string" || typeof params.newString !== "string")) {
      throw new Error("oldString and newString are required when edits is not provided.")
    }
    const hunks: ReadonlyArray<{ oldString: string; newString: string; replaceAll?: boolean }> = hasBatchEdits
      ? params.edits!
      : [{ oldString: params.oldString!, newString: params.newString!, replaceAll: params.replaceAll }]

    for (let index = 0; index < hunks.length; index += 1) {
      const hunk = hunks[index]!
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
    await assertBuildWriteDirectory(ctx, filePath)

    let diff = ""
    let contentOld = ""
    let contentNew = ""
    let formatting = ""
    let status: "added" | "modified" = "modified"
    await FileTime.withLock(filePath, async () => {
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
        await files.mkdir(path.dirname(filePath), { recursive: true })
        const submittedBytes = Buffer.from(creationContent, "utf8")
        await files.writeFile(filePath, submittedBytes, { flag: "wx" })
        let afterBytes: Uint8Array
        try {
          const formatted = await Format.file(filePath, processAuthority, { trigger: "tool_write" })
          if (formatted) {
            afterBytes = await files.readFile(filePath)
            contentNew = Buffer.from(afterBytes).toString("utf8")
          } else {
            afterBytes = submittedBytes
            contentNew = submittedBytes.toString("utf8")
          }
        } catch (createError) {
          await files.rm(filePath).catch(() => undefined)
          throw createError
        }
        formatting = formattingFeedback(filePath, creationContent, contentNew)
        await Bus.publish(File.Event.Edited, {
          file: filePath,
          processAuthority,
        })
        await Bus.publish(FileWatcher.Event.Updated, {
          file: filePath,
          event: "add",
        })
        FileTime.read(ctx.sessionID, filePath, afterBytes)
        await FileCheckpoints.record({
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          tool: "edit",
          files: [{ filePath, existedBefore: false, afterBytes }],
        }).catch(() => undefined)
        return
      }

      const stats = await files.stat(filePath).catch(() => undefined)
      if (!stats) throw new Error(`File ${filePath} not found`)
      if (stats.isDirectory()) throw new Error(`Path is a directory, not a file: ${filePath}`)
      const beforeBytes = await files.readFile(filePath)
      FileTime.assert(ctx.sessionID, filePath, beforeBytes)
      contentOld = decodeUtf8Text(beforeBytes)
      const ending = detectLineEnding(contentOld)
      let working = contentOld
      for (let index = 0; index < hunks.length; index += 1) {
        const hunk = hunks[index]!
        const old = convertToLineEnding(normalizeLineEndings(hunk.oldString), ending)
        const next = convertToLineEnding(normalizeLineEndings(hunk.newString), ending)
        try {
          working = replaceExact(working, old, next, hunk.replaceAll)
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
      await files.writeFile(filePath, submittedBytes)
      let afterBytes: Uint8Array
      try {
        const formatted = await Format.file(filePath, processAuthority, { trigger: "tool_write" })
        if (formatted) {
          afterBytes = await files.readFile(filePath)
          contentNew = Buffer.from(afterBytes).toString("utf8")
        } else {
          afterBytes = submittedBytes
          contentNew = submittedBytes.toString("utf8")
        }
      } catch (editError) {
        await files.writeFile(filePath, beforeBytes).catch(() => undefined)
        FileTime.read(ctx.sessionID, filePath, beforeBytes)
        throw editError
      }
      formatting = formattingFeedback(filePath, submitted, contentNew)
      await Bus.publish(File.Event.Edited, {
        file: filePath,
        processAuthority,
      })
      await Bus.publish(FileWatcher.Event.Updated, {
        file: filePath,
        event: "change",
      })
      FileTime.read(ctx.sessionID, filePath, afterBytes)
      await FileCheckpoints.record({
        sessionID: ctx.sessionID,
        messageID: ctx.messageID,
        tool: "edit",
        files: [{ filePath, existedBefore: true, beforeBytes, afterBytes }],
      }).catch(() => undefined)
    })

    const cfg = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      .catch(() => EffectiveConfig.effective())
      .catch(() => undefined)
    const lspDiagnostics = await LspManager.postEditDiagnostics({
      workspaceRoot: Instance.directory,
      filePath,
      content: contentNew,
      config: cfg?.lsp,
    }).catch(() => "")

    const computeInlineDiff = contentOld.length + contentNew.length <= MAX_EDIT_INLINE_DIFF_CHARS
    const filediff: Snapshot.FileDiff = {
      file: filePath,
      before: computeInlineDiff ? contentOld : "",
      after: computeInlineDiff ? contentNew : "",
      status,
      additions: 0,
      deletions: 0,
    }
    if (computeInlineDiff) {
      const normalizedOld = normalizeLineEndings(contentOld)
      const normalizedNew = normalizeLineEndings(contentNew)
      diff = trimDiff(createTwoFilesPatch(filePath, filePath, normalizedOld, normalizedNew))
      for (const change of diffLines(normalizedOld, normalizedNew)) {
        if (change.added) filediff.additions += change.count || 0
        if (change.removed) filediff.deletions += change.count || 0
      }
    } else {
      const oldLines = contentOld ? contentOld.split("\n").length : 0
      const newLines = contentNew ? contentNew.split("\n").length : 0
      filediff.additions = Math.max(0, newLines - oldLines)
      filediff.deletions = Math.max(0, oldLines - newLines)
      diff = `[Inline diff omitted for large file (${contentOld.length} -> ${contentNew.length} chars)]`
    }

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
      output: ["Edit applied successfully.", formatting || diffSnippet, lspDiagnostics].filter(Boolean).join("\n\n"),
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

export function trimDiff(diff: string): string {
  const lines = diff.split("\n")
  const contentLines = lines.filter(
    (line) =>
      (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) &&
      !line.startsWith("---") &&
      !line.startsWith("+++"),
  )

  if (contentLines.length === 0) return diff

  let min = Infinity
  for (const line of contentLines) {
    const content = line.slice(1)
    if (content.trim().length > 0) {
      const match = content.match(/^(\s*)/)
      if (match) min = Math.min(min, match[1].length)
    }
  }
  if (min === Infinity || min === 0) return diff
  const trimmedLines = lines.map((line) => {
    if (
      (line.startsWith("+") || line.startsWith("-") || line.startsWith(" ")) &&
      !line.startsWith("---") &&
      !line.startsWith("+++")
    ) {
      const prefix = line[0]
      const content = line.slice(1)
      return prefix + content.slice(min)
    }
    return line
  })

  return trimmedLines.join("\n")
}
