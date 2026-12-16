import path from "node:path"
import z from "zod"
import { LspManager } from "@/lsp/manager"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"
import { redactInlinePayloads } from "@/util/inline-base64"
import { assertExternalDirectory } from "./external-directory"
import { Tool } from "./tool"
import { Truncate } from "./truncation"

const MAX_CODE_INTEL_OUTPUT_BYTES = 64 * 1024

const DIAGNOSTIC_SEVERITY_LABELS: Record<number, "error" | "warning" | "information" | "hint"> = {
  1: "error",
  2: "warning",
  3: "information",
  4: "hint",
}

const ZERO_BASED_RANGE_KEYS = new Set(["range", "selectionRange", "targetRange", "targetSelectionRange"])

function isZeroBasedPosition(value: unknown): value is { line: number; character: number } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return (
    typeof rec.line === "number" &&
    Number.isInteger(rec.line) &&
    rec.line >= 0 &&
    typeof rec.character === "number" &&
    Number.isInteger(rec.character) &&
    rec.character >= 0
  )
}

function isZeroBasedRange(
  value: unknown,
): value is { start: { line: number; character: number }; end: { line: number; character: number } } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return isZeroBasedPosition(rec.start) && isZeroBasedPosition(rec.end)
}

function toOneBasedRange(range: {
  start: { line: number; character: number }
  end: { line: number; character: number }
}) {
  return {
    start: {
      line: range.start.line + 1,
      character: range.start.character + 1,
    },
    end: {
      line: range.end.line + 1,
      character: range.end.character + 1,
    },
  }
}

function formatModelFilePath(rawPath: string, workspaceRoot: string): string {
  const resolved = path.resolve(rawPath)
  const root = path.resolve(workspaceRoot)
  if (Filesystem.contains(root, resolved)) {
    const rel = path.relative(root, resolved).replaceAll("\\", "/")
    return rel || "."
  }
  return resolved.replaceAll("\\", "/")
}

function resolveUriToModelPath(uri: string, workspaceRoot: string): string | undefined {
  if (!uri.startsWith("file://")) return undefined
  try {
    return formatModelFilePath(LspManager.uriToFilePath(uri), workspaceRoot)
  } catch {
    return undefined
  }
}

/**
 * Normalize raw 0-based LSP wire payloads into 1-based line/character coordinates
 * and clean workspace-relative POSIX file paths matching `read` and `edit`.
 */
export function normalizeCodeIntelResult(raw: unknown, workspaceRoot: string): unknown {
  if (raw === null || raw === undefined || typeof raw !== "object") return raw
  if (Array.isArray(raw)) return raw.map((item) => normalizeCodeIntelResult(item, workspaceRoot))

  const record = raw as Record<string, unknown>
  const out: Record<string, unknown> = {}

  const resolvedUriFile = typeof record.uri === "string" ? resolveUriToModelPath(record.uri, workspaceRoot) : undefined
  const resolvedTargetUriFile =
    typeof record.targetUri === "string" ? resolveUriToModelPath(record.targetUri, workspaceRoot) : undefined

  if (typeof record.file === "string" && record.file.length > 0) {
    out.file = formatModelFilePath(record.file, workspaceRoot)
  } else if (resolvedUriFile) {
    out.file = resolvedUriFile
  }

  if (resolvedTargetUriFile) {
    out.targetFile = resolvedTargetUriFile
  }

  for (const [key, value] of Object.entries(record)) {
    if (key === "file" && out.file !== undefined) continue
    if (key === "uri" && out.file !== undefined) continue
    if (key === "targetUri" && out.targetFile !== undefined) continue
    if (ZERO_BASED_RANGE_KEYS.has(key) && isZeroBasedRange(value)) {
      out[key] = toOneBasedRange(value)
      continue
    }
    if (key === "severity" && typeof value === "number" && DIAGNOSTIC_SEVERITY_LABELS[value]) {
      out.severity = value
      out.severityLabel = DIAGNOSTIC_SEVERITY_LABELS[value]
      continue
    }
    out[key] = normalizeCodeIntelResult(value, workspaceRoot)
  }

  return out
}

const CodeIntelParams = z.object({
  action: z
    .enum(["definition", "references", "hover", "document_symbols", "workspace_symbols", "diagnostics"])
    .describe("Code intelligence query action"),
  filePath: z
    .string()
    .min(1)
    .optional()
    .describe("Target source file path (optional for workspace_symbols)"),
  line: z.coerce.number().int().positive().optional().describe("1-based line (definition/references/hover)"),
  character: z.coerce.number().int().positive().optional().describe("1-based column (definition/references/hover)"),
  query: z.string().optional().describe("Symbol query for workspace_symbols"),
})

export const CodeIntelTool = Tool.define("code_intel", {
  description:
    "Query an on-demand Language Server Protocol (LSP) server for go-to-definition, references, hover types, document/workspace symbols, and diagnostics. Diagnostics also check small JavaScript files locally for lexical initialization errors. Local-only results cover just that check. All inputs and returned ranges are 1-based.",
  parameters: CodeIntelParams,
  async execute(params, ctx) {
    ctx.abort.throwIfAborted()
    const normalizedPath =
      params.filePath && process.platform === "win32" ? Filesystem.windowsPath(params.filePath) : params.filePath
    const resolvedFilePath = normalizedPath
      ? path.isAbsolute(normalizedPath)
        ? path.resolve(normalizedPath)
        : path.resolve(Instance.directory, normalizedPath)
      : undefined
    if (resolvedFilePath) {
      await assertExternalDirectory(ctx, resolvedFilePath)
    }
    const { config } = await Tool.sessionOptions(ctx)
    const response = await LspManager.queryCodeIntelligence({
      workspaceRoot: Instance.directory,
      action: params.action,
      filePath: resolvedFilePath,
      line: params.line,
      character: params.character,
      query: params.query,
      config: config.lsp,
      signal: ctx.abort,
    })
    const normalizedResult = normalizeCodeIntelResult(response.result ?? null, Instance.worktree)
    const serialized = redactInlinePayloads(JSON.stringify(normalizedResult, null, 2))
    const source = response.serverID ? `LSP server: ${response.serverID}` : "Local JavaScript check only: lexical initialization"
    const header = `${source}\nAction: ${params.action} (1-based coordinates)`
    const fullText = `${header}\n\n${serialized}`
    const truncatedResult = ctx.executionAuthority
      ? await Truncate.output(
          fullText,
          {
            maxBytes: MAX_CODE_INTEL_OUTPUT_BYTES,
            maxLines: Truncate.MAX_LINES,
            sessionID: ctx.sessionID,
            executionAuthority: ctx.executionAuthority,
          },
          ctx.executionSurface,
        )
      : await Truncate.output(fullText, { maxBytes: MAX_CODE_INTEL_OUTPUT_BYTES, maxLines: Truncate.MAX_LINES })
    const label = resolvedFilePath
      ? path.relative(Instance.worktree, resolvedFilePath).replaceAll("\\", "/")
      : (params.query ?? "workspace")
    return {
      title: `${response.serverID ? "LSP" : "JavaScript"} ${params.action} (${label})`,
      output: truncatedResult.content,
      metadata: {
        ...(response.serverID ? { serverID: response.serverID } : {}),
        ...(response.localChecks ? { localChecks: response.localChecks } : {}),
        action: params.action,
        coordinateBase: 1,
        truncated: truncatedResult.truncated,
        ...(truncatedResult.truncated && truncatedResult.outputPath
          ? { outputPath: truncatedResult.outputPath }
          : {}),
      },
    }
  },
})
