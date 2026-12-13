import { readFile } from "node:fs/promises"
import path from "node:path"
import { createInstanceState } from "@/project/instance-state"
import { Filesystem } from "@/util/filesystem"
import { which } from "@/util/which"
import { Log } from "@/util/log"
import { LspClient, filePathToUri, uriToFilePath, type LspDiagnostic, type LspPosition } from "./client"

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
    extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"],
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

/**
 * Notify an active/available LSP server after a file edit and return formatted
 * Error-level diagnostics (both on the edited file and any cross-file errors
 * already pushed by the warm language server) within the bounded budget.
 * Auto-starts installed built-in or user-configured language servers unless
 * `config === false` or `config.enabled === false`. Always fails soft ("").
 */
async function postEditDiagnostics(input: {
  workspaceRoot: string
  filePath: string
  content: string
  config?: LspConfigInput | false
}): Promise<string> {
  if (input.config === false || (input.config && input.config.enabled === false)) return ""
  const spec = findServerForFile(input.filePath, input.config)
  if (!spec) return ""

  try {
    const client = await getOrStartClient({
      workspaceRoot: input.workspaceRoot,
      filePath: input.filePath,
      config: input.config,
      resolvedSpec: spec,
    })
    if (!client) return ""
    const uri = await client.syncDocument(input.filePath, input.content)
    const timeoutMs =
      input.config && typeof input.config === "object" && input.config.diagnostics_timeout_ms
        ? input.config.diagnostics_timeout_ms
        : DEFAULT_DIAGNOSTICS_TIMEOUT_MS
    const diagnostics = await client.waitForDiagnostics(uri, timeoutMs)
    const primary = formatDiagnosticsFeedback(input.filePath, diagnostics, input.workspaceRoot)
    const crossFile = formatCrossFileDiagnosticsFeedback(
      client.getOtherFileErrorDiagnostics(uri, 5, 3),
      input.workspaceRoot,
    )
    return [primary, crossFile].filter(Boolean).join("\n")
  } catch {
    return ""
  }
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
}): Promise<{ serverID: string; result: unknown }> {
  input.signal?.throwIfAborted()
  if (input.action === "workspace_symbols") {
    const prefix = `${canonicalWorkspaceKey(input.workspaceRoot)}\0`
    const existing = [...activeClients.entries()].find(
      ([key, entry]) => key.startsWith(prefix) && !entry.client.isClosed,
    )?.[1].client
    const client =
      existing ??
      (input.filePath
        ? await getOrStartClient({
            workspaceRoot: input.workspaceRoot,
            filePath: input.filePath,
            config: input.config,
          })
        : undefined)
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
  const client = await getOrStartClient({
    workspaceRoot: input.workspaceRoot,
    filePath: absPath,
    config: input.config,
  })
  input.signal?.throwIfAborted()
  if (!client) {
    throw new Error(
      `No Language Server available for ${path.basename(absPath)}. Install the language server (e.g. typescript-language-server, basedpyright-langserver, rust-analyzer, gopls) or configure config.lsp.servers.`,
    )
  }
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
    case "diagnostics": {
      const uri = await client.syncDocument(absPath, text)
      const timeoutMs =
        input.config && typeof input.config === "object" && input.config.diagnostics_timeout_ms
          ? input.config.diagnostics_timeout_ms
          : 800
      const diagnostics = await client.waitForDiagnostics(uri, timeoutMs, input.signal)
      return {
        serverID: client.id,
        result: {
          uri,
          file: uriToFilePath(uri),
          diagnostics,
        },
      }
    }
  }
}

async function disposeWorkspace(workspaceRoot: string): Promise<void> {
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
  stopIdleSweep()
  const all = [...activeClients.values()]
  activeClients.clear()
  pendingStarts.clear()
  await Promise.all(all.map((entry) => entry.client.dispose().catch(() => undefined)))
}

export const LspManager = {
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
