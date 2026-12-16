/**
 * Read-only codebase exploration tools for Orchestrator projections.
 *
 * These are Vercel AI SDK `tool()` definitions that allow agents to read files,
 * search code, and list directories within the project boundary.
 */
import { tool } from "ai"
import z from "zod"
import path from "path"
import { Instance } from "@/project/instance"
import { FileTime } from "@/file/time"
import { PhysicalOperationScope } from "@/util/physical-operation-scope"
import { Ripgrep } from "@/file/ripgrep"
import { redactInlinePayloads } from "@/util/inline-base64"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { createPluginToolFilesHost } from "@/tool/plugin-tool-files-host"
import { projectSearchPage, searchCodeLines, type SearchCodeEntry } from "@/tool/search-code-lines"
import { materializeExactTool } from "@/agent/exact-tool-factory"
import { readTextFilePageContent, renderTextFilePage } from "@/tool/text-file"

function detectBinaryKind(buf: Buffer): string | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "a PNG image"
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "a JPEG image"
  if (buf.length >= 4 && buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return "a GIF image"
  if (
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  )
    return "a WebP image"
  if (buf.length >= 4 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46)
    return "a PDF document"
  if (buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b) return "a ZIP/Office archive"
  return null
}

export function createCodebaseToolFactory(projectDir?: string, onMaterialize?: (toolID: string) => void) {
  const readInputSchema = z.object({
    filePath: z.string().describe("File path relative to the scoped project root"),
    offset: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("1-based line number to start reading from (default 1). Use to page through large files."),
    column: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()
      .describe("1-based UTF-16 column within the offset line (default 1). Follow returned offset and column to continue long lines; columns beyond 1 return only that line."),
    limit: z.number().int().positive().optional().describe("Maximum lines to read (default 300)."),
  })
  const globInputSchema = z.object({
    pattern: z.string().describe("Glob pattern (e.g., 'src/**/*.ts', '*.json', 'test/**/*.test.ts')"),
    path: z.string().optional().describe("Directory path relative to the scoped project root"),
  })
  const codeSearchInputSchema = z.object({
    pattern: z.string().describe('Required regex pattern to search for. Field name is "pattern", not "query".'),
    path: z.string().optional().describe("Subdirectory or file to search in (default: project root)"),
    max_results: z.number().optional().describe("Maximum matching lines (default 30)"),
  })
  const listInputSchema = z.object({
    path: z.string().optional().describe("Directory path relative to project root (default: project root)"),
    ignore: z.array(z.string()).optional().describe("Directory entry names to omit from the listing"),
  })

  const dir = projectDir ?? Instance.directory

  function sessionIDFromOptions(options: unknown): string | undefined {
    if (!options || typeof options !== "object") return undefined
    const opencorvus = (options as { opencorvus?: unknown }).opencorvus
    if (!opencorvus || typeof opencorvus !== "object") return undefined
    const sessionID = (opencorvus as { sessionID?: unknown }).sessionID
    return typeof sessionID === "string" && sessionID.length > 0 ? sessionID : undefined
  }

  function safePath(relPath: string): string | null {
    const root = path.resolve(dir)
    const normalized = path.resolve(root, relPath)
    const relative = path.relative(root, normalized)
    if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) return normalized
    return null
  }

  function execution(options: unknown) {
    const sessionID = sessionIDFromOptions(options)
    const taskID = sessionID ? taskIDForSession(sessionID) : undefined
    if (!sessionID || !taskID) throw new Error("Codebase tool execution requires a Task Session identity")
    return {
      sessionID,
      taskID,
      files: createPluginToolFilesHost((operation) => operation(), { taskID }),
    }
  }

  const toolFactories = {
    read: () => tool({
      description:
        "Read the contents of a file. Returns the file contents with line numbers. " +
        "Use this to understand code structure, conventions, and existing patterns. " +
        "Follow the returned offset and column to continue bounded text pages. Line numbers refer to original physical lines. " +
        "Text reads use an explicit UTF-8 or UTF-16LE/BE byte-order mark; unmarked sources require strict UTF-8. Complete original bytes are validated, including outside the requested page. An actual U+0000 character returns its original byte offset; UTF-16 padding and literal backslash escapes remain original text. Binary content and invalid encoding return explicit errors. Text modification tools retain their UTF-8 source requirement.",
      inputSchema: readInputSchema,
      execute: async ({ filePath, offset, limit, column }: z.infer<typeof readInputSchema>, options) => {
        const abs = safePath(filePath)
        if (!abs) return "Error: path is outside the project boundary."
        try {
          const scope = execution(options)
          const buf = await scope.files.readFile(abs)
          // Refuse known binary signatures — decoding
          // a PNG/JPG/zip as UTF-8 produces garbage that wastes LLM context
          // and sends agents chasing nonsense. Image-like inputs must flow
          // via a vision channel, not read.
          const kind = detectBinaryKind(buf)
          if (kind) {
            return `Error: ${filePath} is ${kind}. read returns text only; use a vision/multimodal channel or a dedicated binary tool.`
          }
          const page = readTextFilePageContent(buf, { offset, column, limit: limit ?? 300 }, abs)
          FileTime.read(scope.sessionID, abs, buf)
          return redactInlinePayloads(renderTextFilePage(page))
        } catch (e) {
          return `Error reading file: ${e instanceof Error ? e.message : String(e)}`
        }
      },
    }),

    glob: () => tool({
      description:
        "Find files matching a glob pattern. Returns file paths relative to project root. " +
        "Use this to discover project structure and find relevant source files.",
      inputSchema: globInputSchema,
      execute: async ({ pattern, path: searchPath }: z.infer<typeof globInputSchema>, options) => {
        const limit = 80
        const root = path.resolve(dir)
        const cwd = searchPath ? safePath(searchPath) : root
        if (!cwd) return "Error: path is outside the project boundary."
        try {
          const scope = execution(options)
          const files: string[] = []
          const matches = Ripgrep.filesForTask({ cwd, glob: [pattern, "!node_modules"], taskID: scope.taskID, signal: options.abortSignal })
          for await (const file of matches) {
            if (files.length === limit) {
              files.push(`(limited to ${limit} results)`)
              break
            }
            files.push(path.relative(root, path.resolve(cwd, file)).replace(/\\/g, "/"))
          }
          options.abortSignal?.throwIfAborted()
          return files.join("\n") || "No files found matching the pattern."
        } catch (e) {
          options.abortSignal?.throwIfAborted()
          PhysicalOperationScope.current()?.signal.throwIfAborted()
          return `Error finding files: ${e instanceof Error ? e.message : String(e)}`
        }
      },
    }),

    search_code: () => tool({
      description:
        "Search file contents using a regex pattern (powered by ripgrep). " +
        'Required input shape: {"pattern":"<regex>"}. The search string field is named "pattern"; do not use "query". ' +
        "Returns matching lines with file paths and line numbers. " +
        "Use this to find specific code patterns, function definitions, imports, etc.",
      inputSchema: codeSearchInputSchema,
      execute: async ({ pattern, path: searchPath, max_results }: z.infer<typeof codeSearchInputSchema>, options) => {
        const limit = Math.max(1, Math.floor(max_results ?? 30))
        const target = searchPath ? safePath(searchPath) : dir
        if (!target) return "Error: search path is outside the project boundary."
        try {
          const scope = execution(options)
          const { matches, readPrefixes } = await Ripgrep.searchForTask({
            taskID: scope.taskID, cwd: dir, target, pattern, signal: options.abortSignal,
          })
          const page: SearchCodeEntry[] = []
          search: for await (const record of matches) {
            for (const line of searchCodeLines(record)) {
              page.push({ record, line })
              if (page.length > limit) break search
            }
          }
          const limited = page.length > limit
          if (limited) page.pop()
          const result = await projectSearchPage(page, [], readPrefixes, 200)
          options.abortSignal?.throwIfAborted()
          const lines = result.matches.map(hit => `${redactInlinePayloads(hit.path)}:${hit.lineNum}:${hit.snippet}`)
          if (limited) lines.push(`(limited to ${limit} results)`)
          return lines.join("\n") || "No matches found."
        } catch (e) {
          options.abortSignal?.throwIfAborted()
          PhysicalOperationScope.current()?.signal.throwIfAborted()
          return `Error searching code: ${redactInlinePayloads(e instanceof Error ? e.message : String(e))}`
        }
      },
    }),

    list: () => tool({
      description:
        "List files and directories at a given path. " +
        "Use this to understand project layout and find relevant directories.",
      inputSchema: listInputSchema,
      execute: async ({ path: dirPath, ignore }: z.infer<typeof listInputSchema>, options) => {
        const abs = dirPath ? safePath(dirPath) : dir
        if (!abs) return "Error: path is outside the project boundary."
        try {
          const ignored = new Set(ignore ?? [])
          const entries = await execution(options).files.readdir(abs, { withFileTypes: true })
          const sorted = entries
            .filter((e) => e.name !== "node_modules" && e.name !== ".git" && !ignored.has(e.name))
            .sort((a, b) => {
              if (a.isDirectory() && !b.isDirectory()) return -1
              if (!a.isDirectory() && b.isDirectory()) return 1
              return a.name.localeCompare(b.name)
            })
          return sorted.map((e) => `${e.isDirectory() ? "[dir] " : "      "}${e.name}`).join("\n")
        } catch (e) {
          return `Error listing directory: ${e instanceof Error ? e.message : String(e)}`
        }
      },
    }),
  }
  return {
    materializeExact: (toolID: string) => materializeExactTool(toolFactories, toolID, onMaterialize),
  }
}
