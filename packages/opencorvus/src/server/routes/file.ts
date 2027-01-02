import { Hono } from "hono"
import { createMiddleware } from "hono/factory"
import { Readable } from "node:stream"
import { describeRoute, resolver } from "hono-openapi"
import { validateEmptyOptionalJsonBody, validator } from "@/server/validator"
import z from "zod"
import { File } from "../../file"
import { ProjectIgnorePolicyError } from "../../file/project-index"
import { ReplacePlan, ReplaceRequest, planReplace, resolveScopedSearchPath } from "../../file/replace-plan"
import { Ripgrep } from "../../file/ripgrep"
import { Instance } from "../../project/instance"
import { BAD_REQUEST_SCHEMA, errors, namedErrorResponse } from "../error"
import { PersistedProjectContext } from "../persisted-project-context"
import { projectRouteAllowsRegistration } from "../project-route-context"
import { httpQueryLimit } from "../query-schema"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Plugin } from "../../plugin"
import { NamedError } from "@opencorvus-ai/util/error"
import { GitSourceEnumerationError } from "../../util/git-source-paths"

function fileResponse(description: string, schema: z.ZodType) {
  return { description, content: { "application/json": { schema: resolver(schema) } } }
}

const fileMutationErrors = {
  400: fileResponse("Invalid file request", z.union([BAD_REQUEST_SCHEMA, File.InvalidPathError.Schema])),
  404: namedErrorResponse(
    "File entry or registered project not found",
    File.EntryNotFoundError.Schema,
    "NotFoundError",
  ),
  409: fileResponse("File destination already exists", File.ConflictError.Schema),
  500: fileResponse("File operation failed", NamedError.Unknown.Schema),
}

const fileTransferErrors = {
  ...fileMutationErrors,
  409: fileResponse("Source changed or destination exists", z.union([File.EntryChangedError.Schema, File.ConflictError.Schema])),
}

async function ensureFileMutationProjectReady(routePath: string, method: string): Promise<void> {
  if (projectRouteAllowsRegistration(routePath, method)) {
    await Instance.ensureRegistered()
    return
  }
  PersistedProjectContext.requireRegistered(Instance.directory)
}

const searchQueryErrors = {
  400: fileResponse(
    "Invalid search query or path",
    z.union([BAD_REQUEST_SCHEMA, Ripgrep.InvalidQueryError.Schema, File.InvalidPathError.Schema]),
  ),
  404: fileResponse("Search folder path not found", File.EntryNotFoundError.Schema),
  500: fileMutationErrors[500],
}

// Escaped pairs and bracket classes stay intact in both splitting and compilation.
function* globAtoms(raw: string) {
  let bracketStart = -1
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!
    if (ch === "\\" && i + 1 < raw.length) {
      const next = raw[i + 1]!
      if (next === "," || next === "{" || next === "}" || next === "[" || next === "]" || next === "\\") {
        if (bracketStart === -1) yield ch + next
        i += 1
        continue
      }
    }
    if (bracketStart !== -1) {
      const rel = i - bracketStart
      const negated = raw[bracketStart + 1] === "!" || raw[bracketStart + 1] === "^"
      const canClose = rel > (negated ? 2 : 1)
      if (ch === "]" && canClose) {
        yield raw.slice(bracketStart, i + 1)
        bracketStart = -1
      }
      continue
    }
    if (ch === "[") bracketStart = i
    else yield ch
  }
  if (bracketStart !== -1) yield raw.slice(bracketStart)
}

export function splitGlobQuery(raw: string | undefined): string[] | undefined {
  if (!raw) return undefined
  const parts: string[] = []
  let current = ""
  let braceDepth = 0
  for (const atom of globAtoms(raw)) {
    if (atom === "{") braceDepth += 1
    if (atom === "}") braceDepth = Math.max(0, braceDepth - 1)
    if (atom === "," && braceDepth === 0) {
      const trimmed = current.trim()
      if (trimmed) parts.push(trimmed)
      current = ""
    } else {
      current += atom
    }
  }
  const tail = current.trim()
  if (tail) parts.push(tail)
  return parts.length > 0 ? parts : undefined
}

function compileGlobQuery(raw: string | undefined) {
  return splitGlobQuery(raw)?.map((token) => {
    if (!token.includes("\\,")) return token
    // Protect literal commas before search normalizes Windows separators.
    return Array.from(globAtoms(token), (atom) => atom === "\\," ? "[,]" : atom).join("")
  })
}

const initializeFileMutationPlugins = createMiddleware(async (_c, next) => {
  await Plugin.init()
  await next()
})

export const FileRoutes = lazy(() =>
  new Hono()
    .get(
      "/find",
      describeRoute({
        summary: "Find text",
        description: "Search for text patterns across files in the project using ripgrep.",
        operationId: "find.text",
        responses: {
          200: {
            description: "Matches",
            content: {
              "application/json": {
                schema: resolver(Ripgrep.Match.shape.data.array()),
              },
            },
          },
          ...searchQueryErrors,
        },
      }),
      validator(
        "query",
        z
          .object({
            pattern: z.string(),
            limit: httpQueryLimit(500).optional(),
            caseSensitive: z.enum(["true", "false"]).optional(),
            fixedStrings: z.enum(["true", "false"]).optional(),
            wholeWord: z.enum(["true", "false"]).optional(),
            path: z.string().min(1).optional(),
            glob: z.string().optional(),
          })
          .strict(),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const globs = compileGlobQuery(query.glob)
        const scopedPath = await resolveScopedSearchPath(query.path)
        const result = await Ripgrep.searchHost({
          cwd: Instance.directory,
          pattern: query.pattern,
          limit: query.limit ?? 10,
          caseSensitive: query.caseSensitive === undefined ? undefined : query.caseSensitive === "true",
          fixedStrings: query.fixedStrings === "true",
          wholeWord: query.wholeWord === "true",
          ...(scopedPath ? { path: scopedPath } : {}),
          ...(globs ? { glob: globs } : {}),
          signal: c.req.raw.signal,
        })
        return c.json(result)
      },
    )
    .get(
      "/find/file",
      describeRoute({
        summary: "Find files",
        description:
          "Fuzzy-search files or directories by filename or relative path (for example `query=.txt` or `query=note`), or look up an exact label/absolute path. Wildcard glob patterns like `*.txt` are not supported here; use `GET /find` with `glob` for glob-constrained content search.",
        operationId: "find.files",
        responses: {
          200: {
            description: "File paths",
            content: {
              "application/json": {
                schema: resolver(z.string().array()),
              },
            },
          },
          400: fileResponse(
            "Invalid file search query or project ignore policy",
            z.union([BAD_REQUEST_SCHEMA, ProjectIgnorePolicyError.Schema]),
          ),
          500: fileMutationErrors[500],
        },
      }),
      validator(
        "query",
        z
          .object({
            query: z.string().meta({
              description:
                "Fuzzy filename or path query (e.g. `.txt` or `note`), or exact path. Does not interpret wildcard globs such as `*.txt`.",
            }),
            dirs: z.enum(["true", "false"]).optional(),
            type: z.enum(["file", "directory"]).optional(),
            limit: httpQueryLimit(200).optional(),
          })
          .strict(),
      ),
      async (c) => {
        const query = c.req.valid("query").query
        const dirs = c.req.valid("query").dirs
        const type = c.req.valid("query").type
        const limit = c.req.valid("query").limit
        const results = await File.search({
          query,
          limit: limit ?? 10,
          dirs: dirs !== "false",
          type,
        })
        return c.json(results)
      },
    )
    .post(
      "/file/replace-plan",
      describeRoute({
        summary: "Plan line-local ripgrep replacements with byte ranges, counts, expectedRevision and expectedEntryIdentity",
        description: "Expand only the reviewed matches (line number, byte range and text) on revisioned text, excluding dismissed lines. Return line-local UTF-8 byte ranges, counts and exact write payloads. Pass both identities to file.write.",
        operationId: "file.replacePlan",
        responses: {
          ...fileMutationErrors,
          400: searchQueryErrors[400],
          200: fileResponse("Prepared replacements", ReplacePlan),
          409: fileResponse("File changed during planning", File.WriteConflictError.Schema),
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", ReplaceRequest),
      async (c) => {
        const input = c.req.valid("json")
        return c.json(await planReplace(input, Instance.directory, compileGlobQuery(input.glob), c.req.raw.signal))
      },
    )
    .post(
      "/file/stat",
      describeRoute({
        summary: "Stat file entries",
        description: "Read physical entry identities for project paths. Omit entries that disappeared since search.",
        operationId: "file.stat",
        responses: {
          200: fileResponse("File entries", File.Node.array()),
          400: fileMutationErrors[400],
          500: fileMutationErrors[500],
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", z.object({ paths: z.array(z.string()).min(1).max(200) }).strict()),
      async (c) => {
        const nodes: File.Node[] = []
        for (const file of c.req.valid("json").paths) {
          c.req.raw.signal.throwIfAborted()
          try {
            nodes.push(await File.stat(file))
          } catch (error) {
            if (!(error instanceof File.EntryNotFoundError)) throw error
          }
        }
        return c.json(nodes)
      },
    )
    .get(
      "/file",
      describeRoute({
        summary: "List files",
        description: "List files and directories in a specified path.",
        operationId: "file.list",
        responses: {
          200: {
            description: "Directory entries with current in-scope directory targets",
            content: {
              "application/json": {
                schema: resolver(File.ListingNode.array()),
              },
            },
          },
          400: fileMutationErrors[400],
          404: fileMutationErrors[404],
          500: fileMutationErrors[500],
        },
      }),
      validator(
        "query",
        z
          .object({
            path: z.string(),
          })
          .strict(),
      ),
      async (c) => {
        const path = c.req.valid("query").path
        const content = await File.list(path)
        return c.json(content)
      },
    )
    .get(
      "/file/content",
      describeRoute({
        summary: "Read file",
        description: "Read the content of a specified file.",
        operationId: "file.read",
        responses: {
          200: {
            description: "File content",
            content: {
              "application/json": {
                schema: resolver(File.Content),
              },
            },
          },
          400: fileMutationErrors[400],
          404: fileMutationErrors[404],
          500: fileMutationErrors[500],
        },
      }),
      validator(
        "query",
        z
          .object({
            path: z.string(),
            includeDiff: z.enum(["true", "false"]).optional().describe("Include Git changes for editable text. Defaults to true."),
          })
          .strict(),
      ),
      async (c) => {
        const { path, includeDiff } = c.req.valid("query")
        const content = await File.read(path, { includeDiff: includeDiff !== "false" })
        return c.json(content)
      },
    )
    .get(
      "/file/download",
      describeRoute({
        summary: "Download an original file",
        description:
          "Stream original file bytes as application/octet-stream, with the canonical filename in Content-Disposition, without preview conversion or execution model initialization. The default project scope requires a project-relative path; source scope uses the absolute source reader's path resolution.",
        operationId: "file.download",
        responses: {
          200: {
            description: "Original file bytes with the canonical filename in Content-Disposition",
            content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
          },
          400: fileMutationErrors[400],
          404: fileMutationErrors[404],
          500: fileMutationErrors[500],
        },
      }),
      validator("query", z.object({ path: z.string(), scope: z.enum(["project", "source"]).optional() }).strict()),
      async (c) => {
        const { path, scope } = c.req.valid("query")
        const download = await File.openDownload(path, c.req.raw.signal, scope)
        try {
          const filename = encodeURIComponent(download.filename).replace(
            /[!'()*]/g,
            (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
          )
          // Node and Bun declare separate ambient types for the same Web stream.
          const body = Readable.toWeb(download.stream) as unknown as ReadableStream<Uint8Array>
          return c.body(body, 200, {
            "Content-Type": "application/octet-stream",
            "Content-Disposition": `attachment; filename*=UTF-8''${filename}`,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
          })
        } catch (error) {
          download.stream.destroy()
          throw error
        }
      },
    )
    .get(
      "/file/source-content",
      describeRoute({
        summary: "Read an absolute source file",
        description: "Read the exact absolute file represented by a persisted source-file citation.",
        operationId: "file.readSource",
        responses: {
          200: {
            description: "Read-only source file content",
            content: {
              "application/json": {
                schema: resolver(File.Content),
              },
            },
          },
          400: fileMutationErrors[400],
          404: fileMutationErrors[404],
          500: fileMutationErrors[500],
        },
      }),
      validator(
        "query",
        z
          .object({
            path: z.string(),
          })
          .strict(),
      ),
      async (c) => {
        const path = c.req.valid("query").path
        const content = await File.readSource(path)
        return c.json(content)
      },
    )
    .patch(
      "/file/content",
      describeRoute({
        summary: "Write file",
        description:
          "Write text content to an existing editable file only when expectedRevision matches its loaded content and physical identity.",
        operationId: "file.write",
        responses: {
          200: {
            description: "Updated file content",
            content: {
              "application/json": {
                schema: resolver(File.Content),
              },
            },
          },
          400: fileMutationErrors[400],
          404: fileMutationErrors[404],
          409: fileResponse("File changed since it was loaded", File.WriteConflictError.Schema),
          500: fileMutationErrors[500],
        },
      }),
      validator("query", z.object({}).strict()),
      validator(
        "json",
        z
          .object({
            path: z.string(),
            content: z.string(),
            expectedRevision: File.ContentRevision,
            expectedEntryIdentity: File.Node.shape.entryIdentity.optional(),
          })
          .strict(),
      ),
      initializeFileMutationPlugins,
      async (c) => {
        const input = c.req.valid("json")
        await ensureFileMutationProjectReady(c.req.path, c.req.method)
        const content = await File.writeText(input.path, input.content, input.expectedRevision, input.expectedEntryIdentity)
        return c.json(content)
      },
    )
    .post(
      "/file/item",
      describeRoute({
        summary: "Create file item",
        description: "Create one file or directory under an existing project directory without overwriting.",
        operationId: "file.create",
        responses: {
          200: {
            description: "Created file node",
            content: {
              "application/json": {
                schema: resolver(File.Node),
              },
            },
          },
          ...fileMutationErrors,
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", File.CreateRequest),
      initializeFileMutationPlugins,
      async (c) => {
        const input = c.req.valid("json")
        await ensureFileMutationProjectReady(c.req.path, c.req.method)
        const node = await File.create(input)
        return c.json(node)
      },
    )
    .post(
      "/file/item/copy",
      describeRoute({
        summary: "Copy file item",
        description: "Copy the selected file or directory without overwriting. Supply the source entry kind and identity from its listing or stat.",
        operationId: "file.copy",
        responses: {
          200: {
            description: "Copied file node",
            content: {
              "application/json": {
                schema: resolver(File.CopyResult),
              },
            },
          },
          ...fileTransferErrors,
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", File.TransferRequest),
      initializeFileMutationPlugins,
      async (c) => {
        const input = c.req.valid("json")
        await ensureFileMutationProjectReady(c.req.path, c.req.method)
        const result = await File.copy(input)
        return c.json(result)
      },
    )
    .patch(
      "/file/item",
      describeRoute({
        summary: "Move file item",
        description: "Move or rename one file or directory within the project directory without overwriting.",
        operationId: "file.move",
        responses: {
          200: {
            description: "Moved file node",
            content: {
              "application/json": {
                schema: resolver(File.MoveResult),
              },
            },
          },
          ...fileTransferErrors,
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", File.TransferRequest),
      initializeFileMutationPlugins,
      async (c) => {
        const input = c.req.valid("json")
        await ensureFileMutationProjectReady(c.req.path, c.req.method)
        const result = await File.move(input)
        return c.json(result)
      },
    )
    .delete(
      "/file/item",
      describeRoute({
        summary: "Delete file item",
        description: "Delete one project file or directory recursively. The project root cannot be deleted.",
        operationId: "file.delete",
        responses: {
          200: {
            description: "Deleted file path",
            content: {
              "application/json": {
                schema: resolver(File.DeleteResult),
              },
            },
          },
          400: fileMutationErrors[400],
          404: fileMutationErrors[404],
          409: fileResponse("File entry changed", File.EntryChangedError.Schema),
          500: fileMutationErrors[500],
        },
      }),
      validator("query", File.DeleteRequest),
      validateEmptyOptionalJsonBody,
      initializeFileMutationPlugins,
      async (c) => {
        const input = c.req.valid("query")
        await ensureFileMutationProjectReady(c.req.path, c.req.method)
        const result = await File.remove(input)
        return c.json(result)
      },
    )
    .post(
      "/file/upload",
      describeRoute({
        summary: "Upload files",
        description: "Write dropped files into an existing project directory without overwriting existing files.",
        operationId: "file.upload",
        responses: {
          200: {
            description: "Uploaded files",
            content: {
              "application/json": {
                schema: resolver(File.UploadResult.array()),
              },
            },
          },
          400: fileResponse(
            "Invalid upload request",
            z.union([
              BAD_REQUEST_SCHEMA,
              File.UploadInvalidTargetError.Schema,
              File.UploadInvalidNameError.Schema,
              File.UploadInvalidContentError.Schema,
            ]),
          ),
          409: fileResponse("Upload destination already exists", File.UploadConflictError.Schema),
          500: fileMutationErrors[500],
        },
      }),
      validator("query", z.object({}).strict()),
      validator("json", File.UploadRequest),
      initializeFileMutationPlugins,
      async (c) => {
        const input = c.req.valid("json")
        await ensureFileMutationProjectReady(c.req.path, c.req.method)
        const result = await File.upload(input)
        return c.json(result)
      },
    )
    .get(
      "/file/status",
      describeRoute({
        summary: "Get file status",
        description: "Get the git status of all files in the project.",
        operationId: "file.status",
        responses: {
          200: {
            description: "File status",
            content: {
              "application/json": {
                schema: resolver(File.Info.array()),
              },
            },
          },
          400: fileMutationErrors[400],
          500: fileResponse(
            "File status failed",
            z.union([NamedError.Unknown.Schema, GitSourceEnumerationError.Schema]),
          ),
        },
      }),
      validator("query", z.object({}).strict()),
      async (c) => {
        const content = await File.status()
        return c.json(content)
      },
    ),
)
