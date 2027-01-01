import { awaitWithAbort } from "@/util/abort"
import { withKeyedLock } from "@/util/lock"
import { isDeepStrictEqual } from "node:util"
import { realpathSync, statSync } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import { Bus } from "@/bus"
import * as File from "@/file/contracts"
import { FileWatcher } from "@/file/watcher"
import { ProjectInstanceContext } from "@/project/instance-context"
import { createInstanceState } from "@/project/instance-state"
import { Filesystem } from "@/util/filesystem"
import { which } from "@/util/which"
import { Log } from "@/util/log"
import {
  LspClient,
  LspPositionSchema,
  LspRangeSchema,
  filePathToUri,
  uriToFilePath,
  type LspDiagnostic,
  type LspPosition,
  type LspRange,
} from "./client"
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

export const EMBEDDED_TYPESCRIPT_SERVER_ID = "ts"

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

type ManagedClient = { client: LspClient; definition: LspServerSpec; idleTimeoutMs: number; retirement?: Promise<void> | "retry" }
const activeClients = new Map<string, ManagedClient>()
const workspaceLocks = new Map<string, Promise<unknown>>()

async function retireClient(key: string, entry: ManagedClient) {
  if (entry.retirement && entry.retirement !== "retry") return entry.retirement
  entry.retirement = Promise.resolve().then(() => entry.client.dispose()).then(() => {
    if (activeClients.get(key) === entry) activeClients.delete(key)
    if (activeClients.size === 0) stopIdleSweep()
  }).catch(error => {
    entry.retirement = "retry"
    ensureIdleSweep()
    throw error
  })
  return entry.retirement
}

async function settleWorkspaces(roots: Iterable<string>) {
  const outcomes = await Promise.allSettled([...roots].map(disposeWorkspace))
  const errors = outcomes.flatMap(result => result.status === "rejected" ? [result.reason] : [])
  if (errors.length) throw new AggregateError(errors, "LSP workspaces have pending process exits")
}

let sweepTimer: ReturnType<typeof setInterval> | undefined
let sweepIntervalMs: number | undefined

function canonicalWorkspaceKey(workspaceRoot: string): string {
  const absolute = path.resolve(workspaceRoot)
  try {
    return Filesystem.normalizeForCompare(realpathSync.native(absolute))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    return Filesystem.normalizeForCompare(absolute)
  }
}

const scriptProjectFiles = new Set(["tsconfig.json", "jsconfig.json", ".gitignore"])

const workspaceCleanupState = createInstanceState(
  () => {
    const workspaces = new Set<string>()
    const directory = ProjectInstanceContext.use().directory
    const invalidate = (base: string, file: string) => {
      const absolute = Filesystem.normalizeForCompare(path.resolve(base, file))
      if (!scripts.supportsScript(absolute) && !scriptProjectFiles.has(path.basename(absolute))) return
      for (const root of workspaces) {
        if (Filesystem.contains(root, absolute)) scripts.disposeWorkspace(root)
      }
    }
    const unsubscribeEdited = Bus.subscribe(File.Event.Edited, ({ properties }) => {
      invalidate(properties.processAuthority.cwd, properties.file)
    })
    const unsubscribeWatcher = Bus.subscribe(FileWatcher.Event.Updated, ({ properties }) => {
      invalidate(directory, properties.file)
    })
    return { workspaces, unsubscribeEdited, unsubscribeWatcher }
  },
  async (state) => {
    state.unsubscribeEdited()
    state.unsubscribeWatcher()
    await settleWorkspaces(state.workspaces)
    state.workspaces.clear()
  },
  "lsp-manager-workspace",
)

function registerWorkspaceForInstanceCleanup(workspaceRoot: string) {
  if (!ProjectInstanceContext.tryUse()) return
  // Embedded services use the logical workspace path, including directory aliases.
  workspaceCleanupState().workspaces.add(Filesystem.normalizeForCompare(workspaceRoot))
}

function clientKey(workspaceRoot: string, serverID: string): string {
  return `${canonicalWorkspaceKey(workspaceRoot)}\0${serverID}`
}

function existingExecutablePath(bin: string, root: string): string | undefined {
  const candidate = path.resolve(root, bin)
  const probes =
    process.platform === "win32" && !path.extname(candidate)
      ? [candidate, ...((process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean).map((ext) => candidate + ext))]
      : [candidate]
  for (const probe of probes) {
    try {
      if (statSync(probe).isFile()) return probe
    } catch {
      // Missing or inaccessible executable candidate
    }
  }
  return undefined
}

function resolveExecutable(command: readonly string[], root: string, whichFn: (bin: string) => string | null): string | undefined {
  const bin = command[0]
  if (!bin) return undefined
  if (path.isAbsolute(bin) || bin.includes("/") || bin.includes("\\")) return existingExecutablePath(bin, root)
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

function declaredLanguageServiceState(
  filePath: string,
  config?: LspConfigInput | false,
): "active" | "disabled" | "none" {
  const ext = path.extname(filePath).toLowerCase()
  const byID = new Map<string, LspServerSpec>()
  for (const spec of BUILTIN_LSP_SERVERS) {
    byID.set(spec.id, spec)
  }
  if (config && typeof config === "object") {
    for (const [id, custom] of Object.entries(config.servers ?? {})) {
      byID.set(id, {
        id,
        command: custom.command,
        extensions: custom.extensions,
        env: custom.env,
        disabled: custom.disabled,
        initializationOptions: custom.initialization_options,
      })
    }
  }
  const matching = ext
    ? [...byID.values()].filter((spec) => spec.extensions.some((candidate) => candidate.toLowerCase() === ext))
    : []
  const supportsEmbeddedTs = scripts.supportsScript(filePath)
  const embeddedTsDisabled = Boolean(config && typeof config === "object" && config.servers?.typescript?.disabled)
  if (!supportsEmbeddedTs && matching.length === 0) return "none"
  if (!enabled(config)) return "disabled"
  if ((supportsEmbeddedTs && !embeddedTsDisabled) || matching.some((spec) => spec.disabled !== true)) {
    return "active"
  }
  return "disabled"
}

function findServerForFile(
  filePath: string,
  config?: LspConfigInput | false,
  whichFn: (bin: string) => string | null = which,
  workspaceRoot = path.dirname(filePath),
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
    const resolvedBin = resolveExecutable(spec.command, canonicalWorkspaceKey(workspaceRoot), whichFn)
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
      if (entry.retirement === "retry" || entry.client.isClosed || (idleMs !== undefined && idleMs >= entry.idleTimeoutMs)) {
        if (!entry.retirement || entry.retirement === "retry") void retireClient(key, entry).catch(error => log.warn("LSP idle release pending", { error }))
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
  signal?: AbortSignal
}): Promise<LspClient | undefined> {
  if (input.config === false || input.config?.enabled === false) return undefined
  const spec = input.resolvedSpec ?? findServerForFile(input.filePath, input.config, input.whichFn, input.workspaceRoot)
  if (!spec || spec.disabled) return undefined
  const root = canonicalWorkspaceKey(input.workspaceRoot)
  const key = clientKey(root, spec.id)
  const idleTimeoutMs = input.config?.idle_timeout_ms ?? DEFAULT_IDLE_TIMEOUT_MS
  registerWorkspaceForInstanceCleanup(root)
  const definition = structuredClone(spec)
  input.signal?.throwIfAborted()
  const startup = withKeyedLock(workspaceLocks, root, async () => {
    const existing = activeClients.get(key)
    if (existing) {
      if (!existing.retirement && !existing.client.isClosed && isDeepStrictEqual(existing.definition, definition)) {
        existing.idleTimeoutMs = idleTimeoutMs
        ensureIdleSweep()
        return existing.client
      }
      await retireClient(key, existing)
    }
    const client = new LspClient({
      id: definition.id,
      command: definition.command,
      cwd: root,
      env: definition.env,
      initializationOptions: definition.initializationOptions,
    })
    const entry = { client, definition, idleTimeoutMs }
    activeClients.set(key, entry)
    try {
      await client.ready()
      if (client.isClosed) throw new Error("Server closed during initialization")
      ensureIdleSweep()
      return client
    } catch (error) {
      log.warn("failed to initialize LSP server", { serverID: spec.id, error })
      await retireClient(key, entry)
      throw new Error(`Failed to initialize Language Server ${spec.id}`, { cause: error })
    }
  })
  return awaitWithAbort(startup, input.signal)
}

async function workspaceClient(workspaceRoot: string, config?: LspConfigInput | false) {
  for (const spec of resolveServerCatalog(config)) {
    const entry = activeClients.get(clientKey(workspaceRoot, spec.id))
    if (!entry || entry.retirement) continue
    const executable = resolveExecutable(spec.command, canonicalWorkspaceKey(workspaceRoot), which)
    if (!executable) continue
    return getOrStartClient({ workspaceRoot, config, filePath: "", resolvedSpec: {
      ...spec, command: [executable, ...spec.command.slice(1)],
    } })
  }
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
    const client = await getOrStartClient({ ...input, resolvedSpec: spec, signal })
    signal?.throwIfAborted()
    if (!client) return
    const timeout = (input.config && input.config.diagnostics_timeout_ms) || (mode === "edit" ? DEFAULT_DIAGNOSTICS_TIMEOUT_MS : 800)
    return { client, ...await client.documentDiagnostics(input.filePath, input.content, true, timeout, signal) }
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
  const { diagnostics, server } = await documentDiagnostics(input, findServerForFile(input.filePath, input.config, which, input.workspaceRoot), "edit")
  const primary = formatDiagnosticsFeedback(input.filePath, diagnostics, input.workspaceRoot)
  const crossFile = server?.status === "received" && formatCrossFileDiagnosticsFeedback(
    server.client.getOtherFileErrorDiagnostics(server.uri, 5, 3),
    input.workspaceRoot,
  )
  const warning = server?.status === "unversioned"
    ? `Language server diagnostics for ${input.filePath} have no document version.`
    : server && server.status !== "received"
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
    const absPath = input.filePath
      ? path.isAbsolute(input.filePath)
        ? path.resolve(input.filePath)
        : path.resolve(input.workspaceRoot, input.filePath)
      : undefined
    const client = absPath
      ? await getOrStartClient({
          workspaceRoot: input.workspaceRoot, filePath: absPath, config: input.config, signal: input.signal,
        })
      : await awaitWithAbort(workspaceClient(input.workspaceRoot, input.config), input.signal)
    input.signal?.throwIfAborted()
    if (!client) {
      const embeddedTsEnabled =
        enabled(input.config) && !(input.config && input.config.servers?.typescript?.disabled)
      if (embeddedTsEnabled && (!absPath || scripts.supportsScript(absPath))) {
        registerWorkspaceForInstanceCleanup(input.workspaceRoot)
        const embeddedTsIdle = (input.config && input.config.idle_timeout_ms) || DEFAULT_IDLE_TIMEOUT_MS
        const result = scripts.workspaceSymbols(input.workspaceRoot, input.query ?? "", absPath, embeddedTsIdle)
        return { serverID: EMBEDDED_TYPESCRIPT_SERVER_ID, result }
      }
      throw new Error(
        "No active LSP server for workspace_symbols. Pass a representative filePath (e.g. a .ts/.py/.rs/.go file) or configure config.lsp.servers.",
      )
    }
    if (absPath) {
      await client.ensureDocumentOpen(
        absPath,
        () => readFile(absPath, { encoding: "utf8", signal: input.signal }),
        input.signal,
      )
      input.signal?.throwIfAborted()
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
  const embeddedTsIdle = (input.config && input.config.idle_timeout_ms) || DEFAULT_IDLE_TIMEOUT_MS
  const canUseEmbeddedTs = (file: string) =>
    enabled(input.config) &&
    scripts.supportsScript(file) &&
    !(input.config && input.config.servers?.typescript?.disabled)
  const toWireRange = (range: { line: number; character: number; endLine: number; endCharacter: number }): LspRange => ({
    start: { line: Math.max(0, range.line - 1), character: Math.max(0, range.character - 1) },
    end: { line: Math.max(0, range.endLine - 1), character: Math.max(0, range.endCharacter - 1) },
  })
  const toWireSeverity = (severity: scripts.Diagnostic["severity"]): number =>
    severity === "warning" ? 2 : severity === "info" ? 3 : severity === "hint" ? 4 : 1

  if (input.action === "diagnostics") {
    if (input.config === false || input.config?.enabled === false) throw unavailableServer(absPath)
    const spec = findServerForFile(absPath, input.config, which, input.workspaceRoot)
    if (!spec) {
      if (canUseEmbeddedTs(absPath)) {
        registerWorkspaceForInstanceCleanup(input.workspaceRoot)
        await stat(absPath)
        input.signal?.throwIfAborted()
        const canonicalAbsPath = (() => {
          try {
            return realpathSync.native(absPath)
          } catch {
            return absPath
          }
        })()
        const items = scripts.diagnostics(input.workspaceRoot, canonicalAbsPath, undefined, embeddedTsIdle)
        return {
          serverID: EMBEDDED_TYPESCRIPT_SERVER_ID,
          result: {
            uri: filePathToUri(canonicalAbsPath),
            file: canonicalAbsPath,
            diagnostics: items.map((item) => ({
              range: toWireRange(item),
              severity: toWireSeverity(item.severity),
              code: item.code,
              source: item.source ?? EMBEDDED_TYPESCRIPT_SERVER_ID,
              message: item.message,
            })),
          },
        }
      }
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
  if (!enabled(input.config)) throw unavailableServer(absPath)
  const spec = findServerForFile(absPath, input.config, which, input.workspaceRoot)
  const client = spec ? await getOrStartClient({ ...input, filePath: absPath, resolvedSpec: spec }) : undefined
  input.signal?.throwIfAborted()
  if (!client) {
    if (spec) throw unavailableServer(absPath)
    if (canUseEmbeddedTs(absPath)) {
      registerWorkspaceForInstanceCleanup(input.workspaceRoot)
      await stat(absPath)
      input.signal?.throwIfAborted()
      const canonicalAbsPath = (() => {
        try {
          return realpathSync.native(absPath)
        } catch {
          return absPath
        }
      })()
      const oneBasedLine = Math.max(1, input.line ?? 1)
      const oneBasedChar = Math.max(1, input.character ?? 1)
      if (input.action === "hover") {
        const hit = scripts.hover(
          input.workspaceRoot,
          canonicalAbsPath,
          oneBasedLine,
          oneBasedChar,
          undefined,
          embeddedTsIdle,
        )
        return {
          serverID: EMBEDDED_TYPESCRIPT_SERVER_ID,
          result: hit.found
            ? {
                contents: { kind: "markdown", value: hit.contents ?? "" },
                ...(hit.range ? { range: toWireRange(hit.range) } : {}),
              }
            : null,
        }
      }
      if (input.action === "definition") {
        const locations = scripts.definition(
          input.workspaceRoot,
          canonicalAbsPath,
          oneBasedLine,
          oneBasedChar,
          undefined,
          embeddedTsIdle,
        )
        return {
          serverID: EMBEDDED_TYPESCRIPT_SERVER_ID,
          result: locations.map((loc) => ({
            uri: filePathToUri(path.resolve(input.workspaceRoot, loc.path)),
            range: toWireRange(loc),
          })),
        }
      }
      if (input.action === "references") {
        const locations = scripts.references(
          input.workspaceRoot,
          canonicalAbsPath,
          oneBasedLine,
          oneBasedChar,
          undefined,
          embeddedTsIdle,
        )
        return {
          serverID: EMBEDDED_TYPESCRIPT_SERVER_ID,
          result: locations.map((loc) => ({
            uri: filePathToUri(path.resolve(input.workspaceRoot, loc.path)),
            range: toWireRange(loc),
          })),
        }
      }
      const symbols = scripts.documentSymbols(input.workspaceRoot, canonicalAbsPath, undefined, embeddedTsIdle)
      return {
        serverID: EMBEDDED_TYPESCRIPT_SERVER_ID,
        result: symbols,
      }
    }
    throw unavailableServer(absPath)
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

function normalizeEditorRelativePath(file: string): string {
  if (!file.trim() || file.includes("\0") || path.win32.parse(file).root || file.startsWith("/") || file.startsWith("\\")) {
    throw new EditorPathError("Expected a workspace-relative path")
  }
  const slashed = file.replace(/\\/g, "/")
  if (slashed.endsWith("/")) {
    throw new EditorPathError("Expected a workspace-relative path")
  }
  const rawSegments = slashed.split("/")
  let start = 0
  while (start < rawSegments.length && rawSegments[start] === ".") start += 1
  const segments = rawSegments.slice(start)
  if (
    segments.length === 0 ||
    segments.some((part) => !part || part === "." || part === ".." || /^\.git$/i.test(part))
  ) {
    throw new EditorPathError("Expected a workspace-relative path")
  }
  return segments.join("/")
}

function isMissingPathError(error: unknown): boolean {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : ""
  return code === "ENOENT" || code === "ENOTDIR"
}

function hasContainedCanonicalAncestor(root: string, absolute: string): boolean {
  let canonicalRoot: string
  try {
    canonicalRoot = realpathSync.native(root)
  } catch {
    return false
  }
  let current = path.dirname(absolute)
  while (Filesystem.contains(root, current)) {
    try {
      return Filesystem.contains(canonicalRoot, realpathSync.native(current))
    } catch (error) {
      if (!isMissingPathError(error)) return false
      const parent = path.dirname(current)
      if (parent === current) return false
      current = parent
    }
  }
  return false
}

async function resolveWorkspaceProblemFile(
  root: string,
  file: string,
): Promise<{ kind: "file" | "missing"; absolute: string; relative: string }> {
  const normalized = normalizeEditorRelativePath(file)
  const absolute = path.resolve(root, normalized)
  if (!Filesystem.contains(root, absolute)) {
    throw new EditorPathError("Expected a file inside the workspace")
  }
  let info: Awaited<ReturnType<typeof stat>>
  try {
    info = await stat(absolute)
  } catch (error) {
    if (isMissingPathError(error) && hasContainedCanonicalAncestor(root, absolute)) {
      return { kind: "missing", absolute, relative: normalized }
    }
    throw new EditorPathError("Expected a file inside the workspace")
  }
  const canonicalAbsolute = (() => {
    try {
      const real = realpathSync.native(absolute)
      return scripts.workspaceRelative(root, real) ? real : absolute
    } catch {
      return absolute
    }
  })()
  const relative = scripts.workspaceRelative(root, canonicalAbsolute)
  if (!relative || !info.isFile()) {
    throw new EditorPathError("Expected a file inside the workspace")
  }
  return { kind: "file", absolute: canonicalAbsolute, relative }
}

export class EditorFileNotFoundError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "EditorFileNotFoundError"
  }
}

async function editorFile(root: string, file: string): Promise<{ absolute: string; relative: string }> {
  const resolved = await resolveWorkspaceProblemFile(root, file)
  if (resolved.kind === "missing") {
    throw new EditorFileNotFoundError(`File not found in workspace: ${resolved.relative}`)
  }
  return { absolute: resolved.absolute, relative: resolved.relative }
}

const wirePosition = LspPositionSchema
const wireRange = LspRangeSchema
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
  const spec = resolved === undefined ? findServerForFile(file, config, which, workspaceRoot) : resolved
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
  if (!enabled(input.config)) {
    return {
      file: input.path,
      diagnostics: [] as scripts.Diagnostic[],
      status: "disabled" as const,
      totalErrors: 0,
      totalWarnings: 0,
    }
  }
  const service = await editorService(input, file, resolved)
  const diagnostics: scripts.Diagnostic[] = []
  if (!service) {
    return {
      file: input.path,
      diagnostics,
      status: "unavailable" as const,
      totalErrors: 0,
      totalWarnings: 0,
    }
  }
  if (service.kind === "typescript") {
    const items = scripts.documentDiagnostics(input.workspaceRoot, file, input.content, service.idle)
    return {
      file: input.path,
      server: EMBEDDED_TYPESCRIPT_SERVER_ID,
      status: "ok" as const,
      diagnostics: items,
      totalErrors: items.filter((item) => item.severity === "error").length,
      totalWarnings: items.filter((item) => item.severity === "warning").length,
    }
  }
  const { client, text } = service
  const timeout = (input.config && input.config.diagnostics_timeout_ms) || DEFAULT_EDITOR_DIAGNOSTICS_TIMEOUT_MS
  const result = await client.documentDiagnostics(file, text, false, timeout, input.signal)
  let totalErrors = 0
  let totalWarnings = 0
  for (const item of result.diagnostics) {
    const severity = item.severity === 2 ? "warning" : item.severity === 3 ? "info" : item.severity === 4 ? "hint" : "error"
    if (severity === "error") totalErrors += 1
    else if (severity === "warning") totalWarnings += 1
    diagnostics.push({
      ...editorRange(item.range),
      message: item.message,
      source: item.source ?? client.id,
      code: item.code,
      severity,
    })
  }
  return {
    file: input.path,
    server: client.id,
    status: "ok" as const,
    diagnostics,
    totalErrors,
    totalWarnings,
    diagnosticStatus: result.status,
    version: result.version,
  }
}

async function diagnosticsForEditor(input: EditorDocument) {
  const { absolute, relative } = await editorFile(input.workspaceRoot, input.path)
  const result = await inspectDocument({ ...input, path: relative }, absolute)
  const truncated = result.diagnostics.length > scripts.maxDiagnostics
  return {
    ...result,
    diagnostics: result.diagnostics.slice(0, scripts.maxDiagnostics),
    truncated,
  }
}

async function hoverForEditor(input: EditorPosition) {
  const { workspaceRoot, line, character, content, signal } = input
  const { absolute: file, relative } = await editorFile(workspaceRoot, input.path)
  if (!enabled(input.config)) return { status: "disabled" as const, found: false }
  const service = await editorService({ ...input, path: relative }, file)
  if (!service) return { status: "unavailable" as const, found: false }
  if (service.kind === "typescript") {
    return { status: "ok" as const, ...scripts.hover(workspaceRoot, file, line, character, content, service.idle) }
  }
  const raw = await service.client.hover(file, service.text, { line: line - 1, character: character - 1 }, signal, false)
  const hover = wireHover.safeParse(raw)
  if (!hover.success) return { status: "ok" as const, found: false }
  const { contents, range } = hover.data
  return {
    status: "ok" as const,
    found: true,
    contents: Array.isArray(contents) ? contents.join("\n\n") : contents,
    range: range && editorRange(range),
  }
}

async function definitionForEditor(input: EditorPosition) {
  const { workspaceRoot, line, character, content, signal } = input
  const { absolute: file, relative } = await editorFile(workspaceRoot, input.path)
  if (!enabled(input.config)) return { status: "disabled" as const, locations: [] }
  const service = await editorService({ ...input, path: relative }, file)
  if (!service) return { status: "unavailable" as const, locations: [] }
  if (service.kind === "typescript") {
    return { status: "ok" as const, locations: scripts.definition(workspaceRoot, file, line, character, content, service.idle) }
  }
  const raw = await service.client.definition(file, service.text, { line: line - 1, character: character - 1 }, signal, false)
  const locations = (Array.isArray(raw) ? raw : [raw]).flatMap(value => {
    const loc = wireLocation.safeParse(value)
    if (!loc.success || !loc.data.uri.startsWith("file:")) return []
    const relative = scripts.workspaceRelative(workspaceRoot, uriToFilePath(loc.data.uri))
    return relative ? [{ path: relative, ...editorRange(loc.data.range) }] : []
  })
  return { status: "ok" as const, locations }
}

async function workspaceProblems(input: EditorWorkspace & { paths?: string[]; includeWorkspace?: boolean; limit?: number }) {
  const { workspaceRoot, config } = input
  const requested = input.paths ?? []
  const targets = await Promise.all(requested.map((file) => resolveWorkspaceProblemFile(workspaceRoot, file)))
  const seen = new Set<string>()
  const resolved = targets.filter((item) => {
    const key = Filesystem.normalizeForCompare(item.absolute)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const existing = resolved.filter((item) => item.kind === "file")
  const missingSkipped = resolved
    .filter((item) => item.kind === "missing")
    .map((item) => ({ path: item.relative, reason: "unavailable" as const }))
  if (!enabled(config)) {
    const disabledSkipped = existing
      .filter((item) => declaredLanguageServiceState(item.absolute, config) !== "none")
      .map((item) => ({ path: item.relative, reason: "disabled" as const }))
    const skippedFiles = [...disabledSkipped, ...missingSkipped]
    return {
      files: [],
      totalErrors: 0,
      totalWarnings: 0,
      truncated: false,
      incomplete: Boolean(input.includeWorkspace) || requested.length === 0 || skippedFiles.length > 0,
      skippedFiles,
    }
  }
  if (!input.includeWorkspace && requested.length > 0 && existing.length === 0) {
    return {
      files: [],
      totalErrors: 0,
      totalWarnings: 0,
      truncated: false,
      incomplete: true,
      skippedFiles: missingSkipped,
    }
  }
  registerWorkspaceForInstanceCleanup(workspaceRoot)
  const servers = new Map<string, LspServerSpec | null>()
  const result = await scripts.workspaceProblems(workspaceRoot, {
    paths: existing.map((item) => item.absolute),
    includeWorkspace: input.includeWorkspace,
    limit: input.limit,
    signal: input.signal,
    idle: (config && config.idle_timeout_ms) || DEFAULT_IDLE_TIMEOUT_MS,
    async inspect(file) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      input.signal?.throwIfAborted()
      const declared = declaredLanguageServiceState(file, config)
      if (declared === "none") {
        return {
          diagnostics: [],
          totalErrors: 0,
          totalWarnings: 0,
          incomplete: false,
          status: "ok" as const,
        }
      }
      if (declared === "disabled") {
        return {
          diagnostics: [],
          totalErrors: 0,
          totalWarnings: 0,
          incomplete: true,
          status: "disabled" as const,
        }
      }
      const ext = path.extname(file)
      if (!servers.has(ext)) servers.set(ext, findServerForFile(file, config, which, workspaceRoot) ?? null)
      const relative = scripts.workspaceRelative(workspaceRoot, file) ?? path.relative(workspaceRoot, file).replace(/\\/g, "/")
      const inspected = await inspectDocument({ ...input, path: relative }, file, servers.get(ext))
      return {
        diagnostics: inspected.diagnostics,
        totalErrors: inspected.totalErrors,
        totalWarnings: inspected.totalWarnings,
        incomplete:
          inspected.status !== "ok" ||
          (inspected.diagnosticStatus !== undefined && inspected.diagnosticStatus !== "received"),
        status: inspected.status,
        ...(inspected.diagnosticStatus ? { diagnosticStatus: inspected.diagnosticStatus } : {}),
      }
    },
  })
  if (missingSkipped.length === 0) return result
  return {
    ...result,
    incomplete: true,
    skippedFiles: [...result.skippedFiles, ...missingSkipped],
  }
}

async function disposeWorkspace(workspaceRoot: string): Promise<void> {
  scripts.disposeWorkspace(workspaceRoot)
  const root = canonicalWorkspaceKey(workspaceRoot)
  await withKeyedLock(workspaceLocks, root, async () => {
    const matching = [...activeClients.entries()].filter(([key]) => key.startsWith(root + "\0"))
    const outcomes = await Promise.allSettled(matching.map(([key, entry]) => retireClient(key, entry)))
    const errors = outcomes.flatMap(result => result.status === "rejected" ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, "LSP workspace disposal failed")
  })
}

async function disposeAll(): Promise<void> {
  scripts.disposeAll()
  stopIdleSweep()
  await settleWorkspaces(new Set([...workspaceLocks.keys(), ...[...activeClients.keys()].map(key => key.split("\0")[0])]))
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
