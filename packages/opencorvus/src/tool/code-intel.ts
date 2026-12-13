import path from "node:path"
import z from "zod"
import { EffectiveConfig } from "@/config/effective"
import { LspManager } from "@/lsp/manager"
import { Instance } from "@/project/instance"
import { Filesystem } from "@/util/filesystem"
import { redactInlinePayloads } from "@/util/inline-base64"
import { decodeUtf8Prefix } from "@/util/utf8"
import { assertExternalDirectory } from "./external-directory"
import { Tool } from "./tool"

const MAX_CODE_INTEL_OUTPUT_BYTES = 64 * 1024

const CodeIntelParams = z.object({
  action: z
    .enum(["definition", "references", "hover", "document_symbols", "workspace_symbols", "diagnostics"])
    .describe("LSP query action"),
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
    "Query an on-demand Language Server Protocol (LSP) server for go-to-definition, references, hover types, document/workspace symbols, and diagnostics.",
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
      signal: ctx.abort,
    })
    const serialized = redactInlinePayloads(JSON.stringify(response.result ?? null, null, 2))
    const bytes = Buffer.from(serialized, "utf8")
    const truncated = bytes.byteLength > MAX_CODE_INTEL_OUTPUT_BYTES
    const value = truncated ? decodeUtf8Prefix(bytes, MAX_CODE_INTEL_OUTPUT_BYTES) : serialized
    const formatted = truncated
      ? `${value}\n\n[Output truncated at ${MAX_CODE_INTEL_OUTPUT_BYTES} bytes; narrow the query or file range for complete results.]`
      : value
    const label = resolvedFilePath
      ? path.relative(Instance.worktree, resolvedFilePath).replaceAll("\\", "/")
      : (params.query ?? "workspace")
    return {
      title: `LSP ${params.action} (${label})`,
      output: `LSP server: ${response.serverID}\nAction: ${params.action}\n\n${formatted}`,
      metadata: {
        serverID: response.serverID,
        action: params.action,
        truncated,
      },
    }
  },
})
