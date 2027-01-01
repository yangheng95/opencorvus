import { Hono } from "hono"
import { HTTPException } from "hono/http-exception"
import { describeRoute, resolver } from "hono-openapi"
import z from "zod"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { DiagnosticStatusSchema } from "@/lsp/client"
import { EditorFileNotFoundError, EditorPathError, LspManager } from "@/lsp/manager"
import { NotFoundError } from "@/storage/db"
import { maxDiagnostics, maxFiles } from "@/lsp/typescript-service"
import { validator } from "../validator"
import { errors } from "../error"
import { HttpEmptyQuery } from "../query-schema"

const Coordinate = z.number().int().positive()
const Range = z.strictObject({ line: Coordinate, character: Coordinate, endLine: Coordinate, endCharacter: Coordinate })
const FilePath = z
  .string()
  .min(1)
  .describe("Workspace-relative file path (canonical forward-slash form; ordinary Windows backslash and leading ./ spellings are normalized).")
const Document = z.strictObject({ path: FilePath, content: z.string().optional() })
const Position = Document.extend({ line: Coordinate, character: Coordinate })
const Scan = z.strictObject({
  paths: z.array(FilePath).max(maxFiles).optional(),
  includeWorkspace: z.boolean().optional().describe("Check the supplied paths first, then discover workspace files within the same scan budget."),
  limit: z.number().int().min(1).max(maxDiagnostics).optional(),
})
const Count = z.number().int().nonnegative()
const Diagnostic = Range.extend({
  severity: z.enum(["error", "warning", "info", "hint"]),
  message: z.string(),
  code: z.union([z.string(), z.number()]).optional(),
  source: z.string().optional(),
}).meta({ ref: "EditorDiagnostic" })
const DiagnosticStatus = DiagnosticStatusSchema
const LspAvailabilityStatus = z.enum(["ok", "unavailable", "disabled"])
const Diagnostics = z.strictObject({
  file: FilePath,
  server: z.string().optional(),
  status: LspAvailabilityStatus.optional(),
  diagnostics: Diagnostic.array(),
  totalErrors: Count.optional(),
  totalWarnings: Count.optional(),
  truncated: z.boolean().optional(),
  diagnosticStatus: DiagnosticStatus.optional(),
  version: Count.optional(),
})
const Hover = z.strictObject({
  status: LspAvailabilityStatus,
  found: z.boolean(),
  contents: z.string().optional(),
  range: Range.optional(),
})
const Definitions = z.strictObject({
  status: LspAvailabilityStatus,
  locations: Range.extend({ path: FilePath }).array(),
})
const SkippedFile = z.strictObject({
  path: FilePath,
  reason: z.enum(["unavailable", "disabled"]),
})
const Problems = z
  .strictObject({
    totalErrors: Count,
    totalWarnings: Count,
    truncated: z.boolean().optional(),
    incomplete: z.boolean().optional(),
    skippedFiles: SkippedFile.array().optional(),
    files: z
      .strictObject({
        path: FilePath,
        errors: Count,
        warnings: Count,
        diagnostics: Diagnostic.array(),
        truncated: z.boolean().optional(),
        diagnosticStatus: DiagnosticStatus.optional(),
      })
      .array(),
  })
  .meta({ ref: "WorkspaceProblems" })

async function context(signal: AbortSignal) {
  return { workspaceRoot: Instance.directory, config: (await Config.get()).lsp, signal }
}

function editorError(error: unknown): never {
  if (error instanceof EditorFileNotFoundError) throw new NotFoundError({ message: error.message })
  if (error instanceof EditorPathError) throw new HTTPException(400, { message: error.message })
  throw error
}

export function LspRoutes() {
  return new Hono()
    .post(
      "/diagnostics",
      describeRoute({
        operationId: "lsp.diagnostics",
        summary: "Check a file or unsaved editor buffer",
        description:
          "Paths are workspace-relative. Lines and UTF-16 columns start at one. End positions are exclusive.",
        responses: {
          200: {
            description: "Check a file or unsaved editor buffer",
            content: { "application/json": { schema: resolver(Diagnostics) } },
          },
          ...errors(400, 404, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", Document),
      async (c) =>
        c.json(
          await LspManager.diagnosticsForEditor({ ...(await context(c.req.raw.signal)), ...c.req.valid("json") }).catch(
            editorError,
          ),
        ),
    )
    .post(
      "/hover",
      describeRoute({
        operationId: "lsp.hover",
        summary: "Read type information and documentation at a one-based position",
        description:
          "Paths are workspace-relative. Lines and UTF-16 columns start at one. End positions are exclusive.",
        responses: {
          200: {
            description: "Read type information and documentation at a one-based position",
            content: { "application/json": { schema: resolver(Hover) } },
          },
          ...errors(400, 404, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", Position),
      async (c) =>
        c.json(
          await LspManager.hoverForEditor({ ...(await context(c.req.raw.signal)), ...c.req.valid("json") }).catch(
            editorError,
          ),
        ),
    )
    .post(
      "/definition",
      describeRoute({
        operationId: "lsp.definition",
        summary: "Find workspace definitions at a one-based position",
        description:
          "Paths are workspace-relative. Lines and UTF-16 columns start at one. End positions are exclusive.",
        responses: {
          200: {
            description: "Find workspace definitions at a one-based position",
            content: { "application/json": { schema: resolver(Definitions) } },
          },
          ...errors(400, 404, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", Position),
      async (c) =>
        c.json(
          await LspManager.definitionForEditor({ ...(await context(c.req.raw.signal)), ...c.req.valid("json") }).catch(
            editorError,
          ),
        ),
    )
    .post(
      "/problems",
      describeRoute({
        operationId: "lsp.problems",
        summary: "Inspect up to 200 workspace files for errors and warnings",
        description:
          "Paths are workspace-relative. Lines and UTF-16 columns start at one. End positions are exclusive.",
        responses: {
          200: {
            description: "Inspect up to 200 workspace files for errors and warnings",
            content: { "application/json": { schema: resolver(Problems) } },
          },
          ...errors(400, 500),
        },
      }),
      validator("query", HttpEmptyQuery),
      validator("json", Scan.optional()),
      async (c) =>
        c.json(
          await LspManager.workspaceProblems({ ...(await context(c.req.raw.signal)), ...(c.req.valid("json") ?? {}) }).catch(
            editorError,
          ),
        ),
    )
}
