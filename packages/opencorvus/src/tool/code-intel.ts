import path from "node:path"
import z from "zod"
import { EffectiveConfig } from "@/config/effective"
import { LspManager } from "@/lsp/manager"
import { Instance } from "@/project/instance"
import { Tool } from "./tool"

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

export const CodeIntelTool = Tool.define("code_intel", {
  description:
    "Query an on-demand Language Server Protocol (LSP) server for semantic go-to-definition, find-references, hover types, document/workspace symbols, and compiler/type diagnostics.",
  parameters: CodeIntelParams,
  async execute(params, ctx) {
    const cfg = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      .catch(() => EffectiveConfig.effective())
      .catch(() => undefined)
    const response = await LspManager.queryCodeIntelligence({
      workspaceRoot: Instance.directory,
      action: params.action,
      filePath: params.filePath,
      line: params.line,
      character: params.character,
      query: params.query,
      config: cfg?.lsp,
    })
    const formatted = JSON.stringify(response.result ?? null, null, 2)
    const label = params.filePath
      ? path.relative(Instance.worktree, path.resolve(Instance.directory, params.filePath)).replaceAll("\\", "/")
      : (params.query ?? "workspace")
    return {
      title: `LSP ${params.action} (${label})`,
      output: `LSP server: ${response.serverID}\nAction: ${params.action}\n\n${formatted}`,
      metadata: {
        serverID: response.serverID,
        action: params.action,
      },
    }
  },
})
