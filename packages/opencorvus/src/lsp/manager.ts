import { readFile } from "node:fs/promises"
import path from "node:path"
import { createInstanceState } from "@/project/instance-state"
import { which } from "@/util/which"
import { Log } from "@/util/log"
import { LspClient, filePathToUri, uriToFilePath, type LspDiagnostic, type LspPosition } from "./client"

const log = Log.create({ service: "lsp-manager" })

export interface LspServerSpec {
  id: string
  command: readonly string[]
  extensions: readonly string[]
  env?: Record<string, string>
  disabled?: boolean
  initializationOptions?: Record<string, unknown>
}

export interface LspConfigInput {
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

export const BUILTIN_LSP_SERVERS: readonly LspServerSpec[] = [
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

const activeClients = new Map<string, LspClient>()
let sweepTimer: ReturnType<typeof setInterval> | undefined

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
    workspaceCleanupState().workspaces.add(path.resolve(workspaceRoot))
  } catch {
    // Called outside an active Instance context; idle sweep and disposeAll handle cleanup.
  }
}

function clientKey(workspaceRoot: string, serverID: string): string {
  return `${path.resolve(workspaceRoot)}\0${serverID}`
}

function resolveExecutable(command: readonly string[], whichFn: (bin: string) => string | null): string | undefined {
  const bin = command[0]
  if (!bin) return undefined
  if (path.isAbsolute(bin) || bin.includes("/") || bin.includes("\\")) return bin
  return whichFn(bin) ?? undefined
}

export function resolveServerCatalog(config?: LspConfigInput | false): LspServerSpec[] {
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

export function findServerForFile(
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

function ensureIdleSweep(idleTimeoutMs: number) {
  if (sweepTimer) return
  sweepTimer = setInterval(() => {
    for (const [key, client] of activeClients.entries()) {
      if (client.isClosed || client.idleMs >= idleTimeoutMs) {
        activeClients.delete(key)
        void client.dispose()
      }
    }
    if (activeClients.size === 0 && sweepTimer) {
      clearInterval(sweepTimer)
      sweepTimer = undefined
    }
  }, 60_000)
  sweepTimer.unref?.()
}

export async function getOrStartClient(input: {
  workspaceRoot: string
  filePath: string
  config?: LspConfigInput | false
  whichFn?: (bin: string) => string | null
}): Promise<LspClient | undefined> {
  const spec = findServerForFile(input.filePath, input.config, input.whichFn)
  if (!spec) return undefined
  const key = clientKey(input.workspaceRoot, spec.id)
  const existing = activeClients.get(key)
  if (existing && !existing.isClosed) {
    try {
      await existing.ready()
      return existing
    } catch {
      return undefined
    }
  }
  const idleTimeoutMs =
    input.config && typeof input.config === "object" && input.config.idle_timeout_ms
      ? input.config.idle_timeout_ms
      : DEFAULT_IDLE_TIMEOUT_MS
  const client = new LspClient({
    id: spec.id,
    command: spec.command,
    cwd: input.workspaceRoot,
    env: spec.env,
    initializationOptions: spec.initializationOptions,
  })
  activeClients.set(key, client)
  registerWorkspaceForInstanceCleanup(input.workspaceRoot)
  ensureIdleSweep(idleTimeoutMs)
  try {
    await client.ready()
    return client
  } catch (error) {
    activeClients.delete(key)
    await client.dispose().catch(() => undefined)
    log.warn("failed to initialize LSP server", {
      serverID: spec.id,
      error: error instanceof Error ? error.message : String(error),
    })
    return undefined
  }
}

export function formatDiagnosticsFeedback(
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

/**
 * Notify an active/available LSP server after a file edit and return formatted
 * Error-level diagnostics if reported within the bounded budget. Always fails
 * soft (returns "") when no server is configured or installed.
 */
export async function postEditDiagnostics(input: {
  workspaceRoot: string
  filePath: string
  content: string
  config?: LspConfigInput | false
}): Promise<string> {
  if (input.config === false || (input.config && input.config.enabled === false)) return ""
  // Only run post-edit diagnostics automatically if a server is already running for this
  // workspace OR explicitly configured in `config.lsp.servers`, avoiding surprise cold starts
  // on every edit unless opted in.
  const ext = path.extname(input.filePath).toLowerCase()
  const hasExplicitServer =
    Boolean(
      input.config &&
        typeof input.config === "object" &&
        Object.values(input.config.servers ?? {}).some(
          (server) => server.disabled !== true && server.extensions.some((e) => e.toLowerCase() === ext),
        ),
    ) || Boolean(input.config && typeof input.config === "object" && input.config.enabled === true)
  const spec = findServerForFile(input.filePath, input.config)
  if (!spec) return ""
  const key = clientKey(input.workspaceRoot, spec.id)
  if (!activeClients.has(key) && !hasExplicitServer) return ""

  try {
    const client = await getOrStartClient({
      workspaceRoot: input.workspaceRoot,
      filePath: input.filePath,
      config: input.config,
    })
    if (!client) return ""
    const uri = await client.syncDocument(input.filePath, input.content)
    const timeoutMs =
      input.config && typeof input.config === "object" && input.config.diagnostics_timeout_ms
        ? input.config.diagnostics_timeout_ms
        : DEFAULT_DIAGNOSTICS_TIMEOUT_MS
    const diagnostics = await client.waitForDiagnostics(uri, timeoutMs)
    return formatDiagnosticsFeedback(input.filePath, diagnostics, input.workspaceRoot)
  } catch {
    return ""
  }
}

export async function queryCodeIntelligence(input: {
  workspaceRoot: string
  action: "definition" | "references" | "hover" | "document_symbols" | "workspace_symbols" | "diagnostics"
  filePath?: string
  line?: number
  character?: number
  query?: string
  config?: LspConfigInput | false
}): Promise<{ serverID: string; result: unknown }> {
  if (input.action === "workspace_symbols") {
    const existing = [...activeClients.entries()].find(
      ([key, client]) => key.startsWith(`${path.resolve(input.workspaceRoot)}\0`) && !client.isClosed,
    )?.[1]
    const client =
      existing ??
      (input.filePath
        ? await getOrStartClient({
            workspaceRoot: input.workspaceRoot,
            filePath: input.filePath,
            config: input.config,
          })
        : undefined)
    if (!client) {
      throw new Error(
        "No active LSP server for workspace_symbols. Pass a representative filePath (e.g. a .ts/.py/.rs/.go file) or configure config.lsp.servers.",
      )
    }
    const raw = await client.workspaceSymbols(input.query ?? "")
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
  if (!client) {
    throw new Error(
      `No Language Server available for ${path.basename(absPath)}. Install the language server (e.g. typescript-language-server, basedpyright-langserver, rust-analyzer, gopls) or configure config.lsp.servers.`,
    )
  }
  const text = await readFile(absPath, "utf8")
  const pos: LspPosition = {
    line: Math.max(0, (input.line ?? 1) - 1),
    character: Math.max(0, (input.character ?? 1) - 1),
  }

  switch (input.action) {
    case "definition":
      return { serverID: client.id, result: await client.definition(absPath, text, pos) }
    case "references":
      return { serverID: client.id, result: await client.references(absPath, text, pos, true) }
    case "hover":
      return { serverID: client.id, result: await client.hover(absPath, text, pos) }
    case "document_symbols":
      return { serverID: client.id, result: await client.documentSymbols(absPath, text) }
    case "diagnostics": {
      const uri = await client.syncDocument(absPath, text)
      const timeoutMs =
        input.config && typeof input.config === "object" && input.config.diagnostics_timeout_ms
          ? input.config.diagnostics_timeout_ms
          : 800
      const diagnostics = await client.waitForDiagnostics(uri, timeoutMs)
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

export async function disposeWorkspace(workspaceRoot: string): Promise<void> {
  const prefix = `${path.resolve(workspaceRoot)}\0`
  const matching = [...activeClients.entries()].filter(([key]) => key.startsWith(prefix))
  for (const [key, client] of matching) {
    activeClients.delete(key)
    await client.dispose().catch(() => undefined)
  }
}

export async function disposeAll(): Promise<void> {
  if (sweepTimer) {
    clearInterval(sweepTimer)
    sweepTimer = undefined
  }
  const all = [...activeClients.values()]
  activeClients.clear()
  await Promise.all(all.map((client) => client.dispose().catch(() => undefined)))
}

export const LspManager = {
  BUILTIN_LSP_SERVERS,
  filePathToUri,
  uriToFilePath,
  resolveServerCatalog,
  findServerForFile,
  getOrStartClient,
  formatDiagnosticsFeedback,
  postEditDiagnostics,
  queryCodeIntelligence,
  disposeWorkspace,
  disposeAll,
}
