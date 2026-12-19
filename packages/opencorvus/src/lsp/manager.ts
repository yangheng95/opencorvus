import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { createInstanceState } from "@/project/instance-state"
import { Filesystem } from "@/util/filesystem"
import { which } from "@/util/which"
import { Log } from "@/util/log"
import { LspClient, filePathToUri, uriToFilePath, type LspDiagnostic, type LspPosition, type LspRange } from "./client"
import z from "zod"
import * as scripts from "./typescript-service"
import { javascriptBindingDiagnostics, MAX_BINDING_SOURCE_CHARS, supportsBindingDiagnostics } from "./javascript-bindings"

const log = Log.create({ service: "lsp-manager" })

interface LspServerSpec {
  id: string
  command: readonly string[]
  extensions: readonly string[]
  env?: Record<string, string>
  disabled?: boolean
  initializationOptions?: Record<string, unknown>
}

interface LspConfigInput {
  enabled?: boolean
  diagnostics_timeout_ms?: number
  idle_timeout_ms?: number
  servers?: Record<
    string,
    {
      command: string[]
      extensions: string[]
      env?: Record<string, string>
      disabled?: boolean
      initialization_options?: Record<string, unknown>
    }
  >
}

const BUILTIN_LSP_SERVERS: readonly LspServerSpec[] = [
  {
    id: "typescript",
    command: ["typescript-language-server", "--stdio"],
    extensions: scripts.scriptExtensions,
  },
  {
    id: "pyright",
    command: ["basedpyright-langserver", "--stdio"],
    extensions: [".py"],
  },
  {
    id: "pyright-fallback",
    command: ["pyright-langserver", "--stdio"],
    extensions: [".py"],
  },
  {
    id: "rust",
    command: ["rust-analyzer"],
    extensions: [".rs"],
  },
  {
    id: "go",
    command: ["gopls"],
    extensions: [".go"],
  },
]

const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60_000
const DEFAULT_DIAGNOSTICS_TIMEOUT_MS = 400
// A cold project load can take seconds before the first editor diagnostic is published.
const DEFAULT_EDITOR_DIAGNOSTICS_TIMEOUT_MS = 5_000

const activeClients = new Map<string, { client: LspClient; idleTimeoutMs: number }>()
const pendingStarts = new Map<string, Promise<LspClient | undefined>>()
let sweepTimer: ReturnType<typeof setInterval> | undefined
let sweepIntervalMs: number | undefined

function canonicalWorkspaceKey(workspaceRoot: string): string {
  return Filesystem.normalizeForCompare(path.resolve(workspaceRoot))
}

const workspaceCleanupState = createInstanceState(
  () => ({ workspaces: new Set<string>() }),
  async (state) => {
    for (const workspaceRoot of state.workspaces) {
      await disposeWorkspace(workspaceRoot)
    }
    state.workspaces.clear()
  },
  "lsp-manager-workspace",
)

function registerWorkspaceForInstanceCleanup(workspaceRoot: string) {
  try {
    workspaceCleanupState().workspaces.add(canonicalWorkspaceKey(workspaceRoot))
  } catch {
    // Called outside an active Instance context; idle sweep and disposeAll handle cleanup.
  }
}

function clientKey(workspaceRoot: string, serverID: string): string {
  return `${canonicalWorkspaceKey(workspaceRoot)}\0${serverID}`
}

function resolveExecutable(command: readonly string[], whichFn: (bin: string) => string | null): string | undefined {
  const bin = command[0]
  if (!bin) return undefined
  if (path.isAbsolute(bin) || bin.includes("/") || bin.includes("\\")) return bin
  return whichFn(bin) ?? undefined
}

function resolveServerCatalog(config?: LspConfigInput | false): LspServerSpec[] {
  if (config === false || config?.enabled === false) return []
  const byID = new Map<string, LspServerSpec>()
  for (const spec of BUILTIN_LSP_SERVERS) {
    byID.set(spec.id, spec)
  }
  for (const [id, custom] of Object.entries(config?.servers ?? {})) {
    byID.set(id, {
      id,
      command: custom.command,
      extensions: custom.extensions,
      env: custom.env,
      disabled: custom.disabled,
      initializationOptions: custom.initialization_options,
    })
  }
  return [...byID.values()].filter((spec) => spec.disabled !== true)
}

function findServerForFile(
  filePath: string,
  config?: LspConfigInput | false,
  whichFn: (bin: string) => string | null = which,
): LspServerSpec | undefined {
  const ext = path.extname(filePath).toLowerCase()
  if (!ext) return undefined
  const catalog = resolveServerCatalog(config)
  // Prefer user-configured servers over built-ins when extensions overlap.
  const customIDs = new Set(Object.keys((config && typeof config === "object" ? config.servers : undefined) ?? {}))
  const ordered = [
    ...catalog.filter((s) => customIDs.has(s.id)),
    ...catalog.filter((s) => !customIDs.has(s.id)),
  ]
  for (const spec of ordered) {
    if (!spec.extensions.some((candidate) => candidate.toLowerCase() === ext)) continue
    const resolvedBin = resolveExecutable(spec.command, whichFn)
    if (!resolvedBin) continue
    return { ...spec, command: [resolvedBin, ...spec.command.slice(1)] }
  }
  return undefined
}

function stopIdleSweep() {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = undefined
  }
  sweepIntervalMs = undefined
}

function desiredSweepIntervalMs(): number {
  let minIdle = DEFAULT_IDLE_TIMEOUT_MS
  for (const entry of activeClients.values()) {
    if (entry.idleTimeoutMs > 0 && entry.idleTimeoutMs < minIdle) {
      minIdle = entry.idleTimeoutMs
    }
  }
  return Math.max(50, Math.min(60_000, Math.floor(minIdle / 2)))
}

function ensureIdleSweep() {
  if (activeClients.size === 0) {
    stopIdleSweep()
    return
  }
  const targetInterval = desiredSweepIntervalMs()
  if (sweepTimer && sweepIntervalMs !== undefined && sweepIntervalMs <= targetInterval) return
  stopIdleSweep()
  sweepIntervalMs = targetInterval
  sweepTimer = setInterval(() => {
    for (const [key, entry] of activeClients.entries()) {
      const idleMs = entry.client.idleMs
      if (entry.client.isClosed || (idleMs !== undefined && idleMs >= entry.idleTimeoutMs)) {
        activeClients.delete(key)
        void entry.client.dispose().catch(() => undefined)
      }
    }
    if (activeClients.size === 0) {
      stopIdleSweep()
    }
  }, targetInterval)
  sweepTimer.unref?.()
}

async function getOrStartClient(input: {
  workspaceRoot: string
  filePath: string
  config?: LspConfigInput | false
  whichFn?: (bin: string) => string | null
  resolvedSpec?: LspServerSpec
}): Promise<LspClient | undefined> {
  const spec = input.resolvedSpec ?? findServerForFile(input.filePath, input.config, input.whichFn)
  if (!spec) return undefined
  const key = clientKey(input.workspaceRoot, spec.id)
  const idleTimeoutMs =
    input.config && typeof input.config === "object" && input.config.idle_timeout_ms
      ? input.config.idle_timeout_ms
      : DEFAULT_IDLE_TIMEOUT_MS
  const existing = activeClients.get(key)
  if (existing && !existing.client.isClosed) {
    existing.idleTimeoutMs = idleTimeoutMs
    ensureIdleSweep()
    try {
      await existing.client.ready()
      if (activeClients.get(key) === existing && !existing.client.isClosed) return existing.client
      return undefined
    } catch {
      return undefined
    }
  }
  const inflight = pendingStarts.get(key)
  if (inflight) {
    return inflight
  }
  let startPromise!: Promise<LspClient | undefined>
  startPromise = (async (): Promise<LspClient | undefined> => {
    const client = new LspClient({
      id: spec.id,
      command: spec.command,
      cwd: input.workspaceRoot,
      env: spec.env,
      initializationOptions: spec.initializationOptions,
    })
    const entry = { client, idleTimeoutMs }
    activeClients.set(key, entry)
    registerWorkspaceForInstanceCleanup(input.workspaceRoot)
    ensureIdleSweep()
    try {
      await client.ready()
      if (activeClients.get(key) === entry && !client.isClosed) return client
      await client.dispose().catch(() => undefined)
      return undefined
    } catch (error) {
      if (activeClients.get(key) === entry) activeClients.delete(key)
      if (activeClients.size === 0) stopIdleSweep()
      await client.dispose().catch(() => undefined)
      log.warn("failed to initialize LSP server", {
        serverID: spec.id,
        error: error instanceof Error ? error.message : String(error),
      })
      return undefined
    } finally {
      if (pendingStarts.get(key) === startPromise) {
        pendingStarts.delete(key)
      }
    }
  })()
  pendingStarts.set(key, startPromise)
  return startPromise
}

function formatDiagnosticsFeedback(
  filePath: string,
  diagnostics: readonly LspDiagnostic[],
  workspaceRoot?: string,
): string {
  const errors = diagnostics.filter((item) => item.severity === undefined || item.severity === 1)
  if (errors.length === 0) return ""
  const label = workspaceRoot ? path.relative(workspaceRoot, filePath).replaceAll("\\", "/") : filePath
  const lines = errors.slice(0, 12).map((diag) => {
    const line = diag.range.start.line + 1
    const col = diag.range.start.character + 1
    const code = diag.code !== undefined ? ` [${diag.code}]` : ""
    const source = diag.source ? `${diag.source}: ` : ""
    return `  - ${label}:${line}:${col}: ${source}${diag.message}${code}`
  })
  const extra = errors.length > 12 ? `\n  ... and ${errors.length - 12} more errors` : ""
  return `<lsp-diagnostics file="${label}" errors="${errors.length}">\n${lines.join("\n")}${extra}\n</lsp-diagnostics>`
}

function formatCrossFileDiagnosticsFeedback(
  otherFiles: ReadonlyArray<{ filePath: string; totalErrors: number; diagnostics: readonly LspDiagnostic[] }>,
  workspaceRoot?: string,
): string {
  if (otherFiles.length === 0) return ""
  const lines: string[] = []
  let totalErrors = 0
  for (const entry of otherFiles) {
    totalErrors += entry.totalErrors
    const label = workspaceRoot ? path.relative(workspaceRoot, entry.filePath).replaceAll("\\", "/") : entry.filePath
    for (const diag of entry.diagnostics) {
      const line = diag.range.start.line + 1
      const col = diag.range.start.character + 1
      const code = diag.code !== undefined ? ` [${diag.code}]` : ""
      const source = diag.source ? `${diag.source}: ` : ""
      lines.push(`  - ${label}:${line}:${col}: ${source}${diag.message}${code}`)
    }
    if (entry.totalErrors > entry.diagnostics.length) {
      lines.push(`  ... and ${entry.totalErrors - entry.diagnostics.length} more errors in ${label}`)
    }
  }
  if (lines.length === 0) return ""
  return `<cross_file_diagnostics files="${otherFiles.length}" errors="${totalErrors}">\n${lines.join("\n")}\n</cross_file_diagnostics>`
}

type DiagnosticDocument = {
  workspaceRoot: string
  filePath: string
  content: string
  config?: LspConfigInput | false
}

async function documentDiagnostics(
  input: DiagnosticDocument,
  spec: LspServerSpec | undefined,
  mode: "edit" | "query",
  signal?: AbortSignal,
) {
  async function fromServer() {
    if (!spec) return
    const client = await getOrStartClient({ ...input, resolvedSpec: spec })
    signal?.throwIfAborted()
    if (!client) return
    const document = await client.syncDocument(input.filePath, input.content)
    const timeout = (input.config && input.config.diagnostics_timeout_ms) || (mode === "edit" ? DEFAULT_DIAGNOSTICS_TIMEOUT_MS : 800)
    return { client, uri: document.uri, ...await client.waitForDiagnostics(document, timeout, signal) }
  }
  const [local, server] = await Promise.all([
    javascriptBindingDiagnostics(path.extname(input.filePath).toLowerCase(), input.content).catch(() => undefined),
    mode === "edit" ? fromServer().catch(() => undefined) : fromServer(),
  ])
  signal?.throwIfAborted()
  if (mode === "query" && !server && (spec || !local)) throw unavailableServer(input.filePath)
  const diagnostics = [...(server?.diagnostics ?? [])]
  if (local?.length) {
    const position = (d: LspDiagnostic) => `${d.range.start.line}:${d.range.start.character}`
    const reported = new Set(diagnostics.filter(d => d.severity === undefined || d.severity === 1).map(position))
    diagnostics.push(...local.filter(d => !reported.has(position(d))))
  }
  return { diagnostics, server, bindingsChecked: local !== undefined }
}

/** Report the committed text before the tool's diff. Diagnostics never
 * turn an already committed write into a failed tool call. */
async function postEditDiagnostics(input: DiagnosticDocument): Promise<string> {
  if (input.config === false || input.config?.enabled === false) return ""
  const { diagnostics, server } = await documentDiagnostics(input, findServerForFile(input.filePath, input.config), "edit")
  const primary = formatDiagnosticsFeedback(input.filePath, diagnostics, input.workspaceRoot)
  const crossFile = server?.status === "received" && formatCrossFileDiagnosticsFeedback(
    server.client.getOtherFileErrorDiagnostics(server.uri, 5, 3),
    input.workspaceRoot,
  )
  const warning = server && server.status !== "received"
    ? `Language server diagnostics for ${input.filePath} version ${server.version}: ${server.status}.` : ""
  return [primary, crossFile, warning].filter(Boolean).join("\n")
}

function unavailableServer(filePath: string) {
  return new Error(
    `No Language Server available for ${path.basename(filePath)}. Install the language server (e.g. typescript-language-server, basedpyright-langserver, rust-analyzer, gopls) or configure config.lsp.servers.`,
  )
}

async function queryCodeIntelligence(input: {
  workspaceRoot: string
  action: "definition" | "references" | "hover" | "document_symbols" | "workspace_symbols" | "diagnostics"
  filePath?: string
  line?: number
  character?: number
  query?: string
  config?: LspConfigInput | false
  signal?: AbortSignal
}): Promise<{ serverID?: string; localChecks?: string[]; result: unknown }> {
  input.signal?.throwIfAborted()
  if (input.action === "workspace_symbols") {
    const prefix = `${canonicalWorkspaceKey(input.workspaceRoot)}\0`
    const client = input.filePath
      ? await getOrStartClient({
          workspaceRoot: input.workspaceRoot, filePath: input.filePath, config: input.config,
        })
      : [...activeClients.entries()].find(
          ([key, entry]) => key.startsWith(prefix) && !entry.client.isClosed,
        )?.[1].client
    input.signal?.throwIfAborted()
    if (!client) {
      throw new Error(
        "No active LSP server for workspace_symbols. Pass a representative filePath (e.g. a .ts/.py/.rs/.go file) or configure config.lsp.servers.",
      )
    }
    const raw = await client.workspaceSymbols(input.query ?? "", input.signal)
    return { serverID: client.id, result: raw }
  }

  if (!input.filePath) {
    throw new Error(`LSP action '${input.action}' requires filePath`)
  }
  const absPath = path.isAbsolute(input.filePath)
    ? path.resolve(input.filePath)
    : path.resolve(input.workspaceRoot, input.filePath)
  if (input.action === "diagnostics") {
    if (input.config === false || input.config?.enabled === false) throw unavailableServer(absPath)
    const spec = findServerForFile(absPath, input.config)
    if (!spec) {
      // UTF-8 uses at most three bytes per UTF-16 code unit. Avoid loading
      // an arbitrarily large bundle for a bounded single-file check.
      if (!supportsBindingDiagnostics(path.extname(absPath).toLowerCase())) throw unavailableServer(absPath)
      const file = await stat(absPath)
      if (!file.isFile() || file.size > 3 * MAX_BINDING_SOURCE_CHARS) throw unavailableServer(absPath)
    }
    const content = await readFile(absPath, { encoding: "utf8", signal: input.signal })
    input.signal?.throwIfAborted()
    const { diagnostics, server, bindingsChecked } = await documentDiagnostics(
      { ...input, filePath: absPath, content }, spec, "query", input.signal,
    )
    const checks = bindingsChecked ? { localChecks: ["javascript-lexical-initialization"] } : {}
    return {
      serverID: server?.client.id,
      ...checks,
      result: {
        uri: server?.uri ?? filePathToUri(absPath),
        ...(server ? { diagnosticStatus: server.status, version: server.version } : {}),
        file: absPath,
        ...checks,
        diagnostics,
      },
    }
  }
  const client = await getOrStartClient({
    workspaceRoot: input.workspaceRoot,
    filePath: absPath,
    config: input.config,
  })
  input.signal?.throwIfAborted()
  if (!client) throw unavailableServer(absPath)
  const text = await readFile(absPath, { encoding: "utf8", signal: input.signal })
  input.signal?.throwIfAborted()
  const pos: LspPosition = {
    line: Math.max(0, (input.line ?? 1) - 1),
    character: Math.max(0, (input.character ?? 1) - 1),
  }

  switch (input.action) {
    case "definition":
      return { serverID: client.id, result: await client.definition(absPath, text, pos, input.signal) }
    case "references":
      return { serverID: client.id, result: await client.references(absPath, text, pos, true, input.signal) }
    case "hover":
      return { serverID: client.id, result: await client.hover(absPath, text, pos, input.signal) }
    case "document_symbols":
      return { serverID: client.id, result: await client.documentSymbols(absPath, text, input.signal) }
  }
}

export class EditorPathError extends Error {}

type EditorWorkspace = {
  workspaceRoot: string
  config?: LspConfigInput | false
  signal?: AbortSignal
}
type EditorDocument = EditorWorkspace & { path: string; content?: string }
type EditorPosition = EditorDocument & { line: number; character: number }

async function editorFile(root: string, file: string) {
  if (!file.trim() || path.win32.parse(file).root || /[\\\0]/.test(file) ||
    file.split("/").some(part => !part || part === "." || part === ".." || /^\.git$/i.test(part))) {
    throw new EditorPathError("Expected a workspace-relative path")
  }
  const absolute = path.resolve(root, file)
  if (!scripts.workspaceRelative(root, absolute) || !(await stat(absolute)).isFile()) {
    throw new EditorPathError("Expected a file inside the workspace")
  }
  return absolute
}

const wirePosition = z.object({ line: z.number().int().nonnegative(), character: z.number().int().nonnegative() })
const wireRange = z.object({ start: wirePosition, end: wirePosition })
const wireContent = z.union([z.string(), z.object({ value: z.string() }).transform(item => item.value)])
const wireHover = z.object({ contents: z.union([wireContent, wireContent.array()]), range: wireRange.optional() })
const wireLocation = z.union([
  z.object({ uri: z.string(), range: wireRange }),
  z.object({ targetUri: z.string(), targetSelectionRange: wireRange }).transform(link => ({
    uri: link.targetUri, range: link.targetSelectionRange,
  })),
])

function editorRange({ start, end }: LspRange) {
  return { line: start.line + 1, character: start.character + 1, endLine: end.line + 1, endCharacter: end.character + 1 }
}

function enabled(config: EditorWorkspace["config"]) {
  return config !== false && config?.enabled !== false
}

async function editorService(input: EditorDocument, file: string, resolved?: LspServerSpec | null) {
  input.signal?.throwIfAborted()
  const { config, workspaceRoot } = input
  if (!enabled(config)) return
  const spec = resolved === undefined ? findServerForFile(file, config) : resolved
  if (spec) {
    const client = await getOrStartClient({ ...input, filePath: file, resolvedSpec: spec })
    if (!client) throw unavailableServer(file)
    const text = input.content ?? await readFile(file, { encoding: "utf8", signal: input.signal })
    input.signal?.throwIfAborted()
    return { kind: "external" as const, client, text }
  }
  if (!scripts.supportsScript(file) || (config && config.servers?.typescript?.disabled)) return
  registerWorkspaceForInstanceCleanup(workspaceRoot)
  return { kind: "typescript" as const, idle: (config && config.idle_timeout_ms) || DEFAULT_IDLE_TIMEOUT_MS }
}

async function inspectDocument(input: EditorDocument, file: string, resolved?: LspServerSpec | null) {
  const service = await editorService(input, file, resolved)
  const diagnostics: scripts.Diagnostic[] = []
  if (!service) return { file: input.path, diagnostics }
  if (service.kind === "typescript") return {
    file: input.path, server: "ts", diagnostics: scripts.diagnostics(input.workspaceRoot, file, input.content, service.idle),
  }
  const { client, text } = service
  const document = await client.syncDocument(file, text, false)
  const timeout = (input.config && input.config.diagnostics_timeout_ms) || DEFAULT_EDITOR_DIAGNOSTICS_TIMEOUT_MS
  const result = await client.waitForDiagnostics(document, timeout, input.signal)
  for (const item of result.diagnostics.slice(0, scripts.maxDiagnostics)) {
    diagnostics.push({
      ...editorRange(item.range), message: item.message, source: item.source ?? client.id, code: item.code,
      severity: item.severity === 2 ? "warning" : item.severity === 3 ? "info" : item.severity === 4 ? "hint" : "error",
    })
  }
  return { file: input.path, server: client.id, diagnostics, diagnosticStatus: result.status, version: result.version }
}

async function diagnosticsForEditor(input: EditorDocument) {
  return inspectDocument(input, await editorFile(input.workspaceRoot, input.path))
}

async function hoverForEditor(input: EditorPosition) {
  const { workspaceRoot, line, character, content, signal } = input
  const file = await editorFile(workspaceRoot, input.path)
  const service = await editorService(input, file)
  if (!service) return { found: false }
  if (service.kind === "typescript") return scripts.hover(workspaceRoot, file, line, character, content, service.idle)
  const raw = await service.client.hover(file, service.text, { line: line - 1, character: character - 1 }, signal, false)
  const hover = wireHover.safeParse(raw)
  if (!hover.success) return { found: false }
  const { contents, range } = hover.data
  return { found: true, contents: Array.isArray(contents) ? contents.join("\n\n") : contents, range: range && editorRange(range) }
}

async function definitionForEditor(input: EditorPosition) {
  const { workspaceRoot, line, character, content, signal } = input
  const file = await editorFile(workspaceRoot, input.path)
  const service = await editorService(input, file)
  if (!service) return { locations: [] }
  if (service.kind === "typescript") return { locations: scripts.definition(workspaceRoot, file, line, character, content, service.idle) }
  const raw = await service.client.definition(file, service.text, { line: line - 1, character: character - 1 }, signal, false)
  const locations = (Array.isArray(raw) ? raw : [raw]).flatMap(value => {
    const loc = wireLocation.safeParse(value)
    if (!loc.success || !loc.data.uri.startsWith("file:")) return []
    const relative = scripts.workspaceRelative(workspaceRoot, uriToFilePath(loc.data.uri))
    return relative ? [{ path: relative, ...editorRange(loc.data.range) }] : []
  })
  return { locations }
}

async function workspaceProblems(input: EditorWorkspace & { paths?: string[]; limit?: number }) {
  const { workspaceRoot, config } = input
  const paths = await Promise.all((input.paths ?? []).map(file => editorFile(workspaceRoot, file)))
  if (!enabled(config)) return { files: [], totalErrors: 0, totalWarnings: 0 }
  registerWorkspaceForInstanceCleanup(workspaceRoot)
  const servers = new Map<string, LspServerSpec | null>()
  return scripts.workspaceProblems(workspaceRoot, {
    paths, limit: input.limit, signal: input.signal, idle: (config && config.idle_timeout_ms) || DEFAULT_IDLE_TIMEOUT_MS,
    async inspect(file) {
      const ext = path.extname(file)
      if (!servers.has(ext)) servers.set(ext, findServerForFile(file, config) ?? null)
      const result = await inspectDocument({ ...input, path: path.relative(workspaceRoot, file) }, file, servers.get(ext))
      return result.diagnostics
    },
  })
}

async function disposeWorkspace(workspaceRoot: string): Promise<void> {
  scripts.disposeWorkspace(workspaceRoot)
  const prefix = `${canonicalWorkspaceKey(workspaceRoot)}\0`
  const matching = [...activeClients.entries()].filter(([key]) => key.startsWith(prefix))
  for (const [key, entry] of matching) {
    activeClients.delete(key)
    pendingStarts.delete(key)
    await entry.client.dispose().catch(() => undefined)
  }
  if (activeClients.size === 0) stopIdleSweep()
}

async function disposeAll(): Promise<void> {
  scripts.disposeAll()
  stopIdleSweep()
  const all = [...activeClients.values()]
  activeClients.clear()
  pendingStarts.clear()
  await Promise.all(all.map((entry) => entry.client.dispose().catch(() => undefined)))
}

export const LspManager = {
  diagnosticsForEditor,
  hoverForEditor,
  definitionForEditor,
  workspaceProblems,
  BUILTIN_LSP_SERVERS,
  filePathToUri,
  uriToFilePath,
  resolveServerCatalog,
  findServerForFile,
  getOrStartClient,
  formatDiagnosticsFeedback,
  formatCrossFileDiagnosticsFeedback,
  postEditDiagnostics,
  queryCodeIntelligence,
  disposeWorkspace,
  disposeAll,
}
