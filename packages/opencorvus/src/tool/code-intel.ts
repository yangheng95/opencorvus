import path from "node:path"
import z from "zod"
import { EffectiveConfig } from "@/config/effective"
import { LspManager } from "@/lsp/manager"
import { Instance } from "@/project/instance"
import { assertExternalDirectory } from "./external-directory"
import { Tool } from "./tool"

const MAX_CODE_INTEL_OUTPUT_BYTES = 64 * 1024

const CodeIntelParams = z.object({
  action: z
    .enum(["definition", "references", "hover", "document_symbols", "workspace_symbols", "diagnostics"])
    .describe("Semantic LSP code-intelligence query to execute."),
  filePath: z
    .string()
    .min(1)
    .optional()
    .describe("Target source file path (required for all actions except workspace_symbols when a server is already active)."),
  line: z.number().int().positive().optional().describe("1-based line number for definition, references, or hover."),
  character: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("1-based column/character offset for definition, references, or hover."),
  query: z.string().optional().describe("Symbol name query for workspace_symbols."),
})

function truncateUtf8ByBytes(text: string, maxBytes: number): { value: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return { value: text, truncated: false }
  const buf = Buffer.from(text, "utf8")
  let end = maxBytes
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end -= 1
  return { value: buf.subarray(0, end).toString("utf8"), truncated: true }
}

export const CodeIntelTool = Tool.define("code_intel", {
  description:
    "Query an on-demand Language Server Protocol (LSP) server for semantic go-to-definition, find-references, hover types, document/workspace symbols, and compiler/type diagnostics.",
  parameters: CodeIntelParams,
  async execute(params, ctx) {
    const resolvedFilePath = params.filePath
      ? path.isAbsolute(params.filePath)
        ? path.resolve(params.filePath)
        : path.resolve(Instance.directory, params.filePath)
      : undefined
    if (resolvedFilePath) {
      await assertExternalDirectory(ctx, resolvedFilePath)
    }
    const cfg = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      .catch(() => EffectiveConfig.effective())
      .catch(() => undefined)
    const response = await LspManager.queryCodeIntelligence({
      workspaceRoot: Instance.directory,
      action: params.action,
      filePath: resolvedFilePath,
      line: params.line,
      character: params.character,
      query: params.query,
      config: cfg?.lsp,
    })
    const serialized = JSON.stringify(response.result ?? null, null, 2)
    const capped = truncateUtf8ByBytes(serialized, MAX_CODE_INTEL_OUTPUT_BYTES)
    const formatted = capped.truncated
      ? `${capped.value}\n\n[Output truncated at ${MAX_CODE_INTEL_OUTPUT_BYTES} bytes; narrow the query or file range for complete results.]`
      : capped.value
    const label = resolvedFilePath
      ? path.relative(Instance.worktree, resolvedFilePath).replaceAll("\\", "/")
      : (params.query ?? "workspace")
    return {
      title: `LSP ${params.action} (${label})`,
      output: `LSP server: ${response.serverID}\nAction: ${params.action}\n\n${formatted}`,
      metadata: {
        serverID: response.serverID,
        action: params.action,
        truncated: capped.truncated,
      },
    }
  },
})
