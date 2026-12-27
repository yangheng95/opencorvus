import { withKeyedLock } from "@/util/lock"
import { awaitWithAbort } from "@/util/abort"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import z from "zod"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { Log } from "@/util/log"
import { Process } from "@/util/process"

const log = Log.create({ service: "lsp-client" })

export const LspPositionSchema = z.object({
  line: z.number().int().nonnegative(),
  character: z.number().int().nonnegative(),
})

export const LspRangeSchema = z.object({
  start: LspPositionSchema,
  end: LspPositionSchema,
})

export const DiagnosticStatusSchema = z.enum(["received", "unversioned", "timeout", "superseded", "closed"])
export type DiagnosticStatus = z.infer<typeof DiagnosticStatusSchema>

const PublishDiagnosticSchema = z.object({
  range: LspRangeSchema,
  severity: z.number().int().min(1).max(4).optional(),
  code: z.union([z.string(), z.number()]).optional(),
  source: z.string().optional(),
  message: z.string(),
})

const PublishDiagnosticsParamsSchema = z.object({
  uri: z.string().min(1),
  version: z.number().int().optional(),
  diagnostics: PublishDiagnosticSchema.array(),
})

export interface LspPosition {
  line: number
  character: number
}

export interface LspRange {
  start: LspPosition
  end: LspPosition
}

type SyncedDocument = { uri: string; version: number }

export interface LspDiagnostic {
  range: LspRange
  severity?: number
  code?: string | number
  source?: string
  message: string
}

export interface LspClientOptions {
  id: string
  command: readonly string[]
  cwd: string
  env?: Record<string, string>
  initializationOptions?: Record<string, unknown>
  requestTimeoutMs?: number
}

interface PendingRequest {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
  cleanup?: () => void
}

function abortErrorFromSignal(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("LSP request aborted", "AbortError")
}

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000

export function filePathToUri(filePath: string): string {
  const resolved = path.resolve(filePath)
  return pathToFileURL(process.platform === "win32" ? resolved.replace(/^[a-z]:/, drive => drive.toUpperCase()) : resolved).href
}

export function uriToFilePath(uri: string): string {
  try {
    return fileURLToPath(uri)
  } catch {
    return uri
  }
}

/** Servers may percent-encode a Windows drive colon and lowercase the drive letter. */
export function canonicalDocumentUri(uri: string): string {
  const file = uriToFilePath(uri)
  return path.isAbsolute(file) ? filePathToUri(file) : uri
}

function languageIdForPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase()
  switch (ext) {
    case ".ts":
    case ".mts":
    case ".cts":
      return "typescript"
    case ".tsx":
      return "typescriptreact"
    case ".js":
    case ".mjs":
    case ".cjs":
      return "javascript"
    case ".jsx":
      return "javascriptreact"
    case ".py":
      return "python"
    case ".rs":
      return "rust"
    case ".go":
      return "go"
    case ".json":
    case ".jsonc":
      return "json"
    case ".css":
      return "css"
    case ".html":
      return "html"
    default:
      return "plaintext"
  }
}

export class LspClient {
  readonly id: string
  readonly cwd: string
  private proc?: Process.Child
  private readonly spawnPromise: Promise<Process.Child | undefined>
  private readonly requestTimeoutMs: number
  private nextID = 1
  private pending = new Map<number, PendingRequest>()
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0)
  private writeQueue: Promise<void> = Promise.resolve()
  private readonly documentQueue = new Map<string, Promise<unknown>>()
  private documentVersions = new Map<string, number>()
  private diagnosticsByUri = new Map<string, { version?: number; diagnostics: LspDiagnostic[] }>()
  private diagnosticWaiters = new Map<string, Set<() => void>>()
  private closed = false
  private exited = false
  private disposePromise?: Promise<void>
  private lastActivityAt = Date.now()
  private initialized = false
  private initializedPromise: Promise<void>

  constructor(options: LspClientOptions) {
    this.id = options.id
    this.cwd = path.resolve(options.cwd)
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    const [executable, ...args] = options.command
    if (!executable) {
      throw new Error(`LSP server ${options.id} requires a non-empty command`)
    }
    const env = sanitizeShellEnvironment(process.env, options.env ?? {})

    let resolveSpawn!: (child: Process.Child | undefined) => void
    this.spawnPromise = new Promise<Process.Child | undefined>((resolve) => {
      resolveSpawn = resolve
    })

    this.initializedPromise = this.startAndInitialize([executable, ...args], env, options.initializationOptions, resolveSpawn)
    // Prevent unhandled rejection if caller disposes before awaiting ready().
    this.initializedPromise.catch(() => {})
  }

  private async startAndInitialize(
    command: string[],
    env: NodeJS.ProcessEnv,
    initializationOptions: Record<string, unknown> | undefined,
    resolveSpawn: (child: Process.Child | undefined) => void,
  ): Promise<void> {
    let proc: Process.Child
    try {
      proc = await Process.spawnHost(command, {
        cwd: this.cwd,
        exactEnv: env,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      })
    } catch (error) {
      this.exited = true
      resolveSpawn(undefined)
      const wrapped = new Error(
        `LSP server ${this.id} spawn error: ${error instanceof Error ? error.message : String(error)}`,
      )
      this.handleShutdown(wrapped)
      throw wrapped
    }

    this.proc = proc
    resolveSpawn(proc)

    void proc.exited.then(
      (code) => {
        this.exited = true
        this.handleShutdown(new Error(`LSP server ${this.id} exited with code ${code}`))
      },
      (error) => {
        this.handleShutdown(
          new Error(`LSP server ${this.id} exit error: ${error instanceof Error ? error.message : String(error)}`),
        )
      },
    )

    if (this.closed) throw new Error("LSP server disposed before initialization")

    if (proc.stdout) {
      const stdout = proc.stdout
      void (async () => {
        try {
          for await (const chunk of stdout) {
            this.lastActivityAt = Date.now()
            this.onData(Buffer.from(chunk))
          }
        } catch (error) {
          if (!this.closed) {
            this.handleShutdown(
              new Error(`LSP server ${this.id} stdout error: ${error instanceof Error ? error.message : String(error)}`),
            )
          }
        }
      })()
    }

    if (proc.stderr) {
      const stderr = proc.stderr
      void (async () => {
        try {
          for await (const chunk of stderr) {
            const msg = Buffer.from(chunk).toString("utf8").trim()
            if (msg) log.debug("lsp stderr", { id: this.id, message: msg.slice(0, 400) })
          }
        } catch {}
      })()
    }

    await this.initialize(initializationOptions)
    this.initialized = true
  }

  get isClosed(): boolean {
    return this.closed
  }

  get idleMs(): number | undefined {
    if (!this.initialized || this.pending.size > 0 || this.diagnosticWaiters.size > 0) return undefined
    return Date.now() - this.lastActivityAt
  }

  async ready(signal?: AbortSignal): Promise<void> {
    await awaitWithAbort(this.initializedPromise, signal)
  }

  private async initialize(initializationOptions?: Record<string, unknown>): Promise<void> {
    const rootUri = filePathToUri(this.cwd)
    await this.sendRequest("initialize", {
      processId: process.pid,
      clientInfo: { name: "opencorvus", version: "1.0.0" },
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: path.basename(this.cwd) }],
      ...(initializationOptions ? { initializationOptions } : {}),
      capabilities: {
        textDocument: {
          synchronization: { didSave: true },
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: { linkSupport: true },
          references: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          publishDiagnostics: { versionSupport: true },
        },
        workspace: {
          symbol: {},
          workspaceFolders: true,
        },
      },
    })
    this.sendNotification("initialized", {})
  }

  private writeMessage(payload: Record<string, unknown>) {
    const sink = this.proc?.stdin
    if (this.closed || this.exited || !sink) {
      throw new Error(`LSP server ${this.id} is closed`)
    }
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...payload }), "utf8")
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii")
    const frame = Buffer.concat([header, body])
    this.writeQueue = this.writeQueue.then(async () => {
      if (this.closed || this.exited) return
      try {
        await sink.write(frame)
      } catch (error) {
        this.handleShutdown(
          new Error(`LSP server ${this.id} write error: ${error instanceof Error ? error.message : String(error)}`),
        )
      }
    })
  }

  private sendNotification(method: string, params: unknown) {
    this.lastActivityAt = Date.now()
    this.writeMessage({ method, params })
  }

  sendRequest<T = unknown>(
    method: string,
    params: unknown,
    timeoutMs = this.requestTimeoutMs,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) {
      return Promise.reject(abortErrorFromSignal(signal))
    }
    if (this.closed) {
      return Promise.reject(new Error(`LSP server ${this.id} is closed`))
    }
    this.lastActivityAt = Date.now()
    const id = this.nextID++
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const cancel = (reason: Error) => {
        if (settled) return
        cleanup()
        clearTimeout(timer)
        this.pending.delete(id)
        this.lastActivityAt = Date.now()
        if (!this.closed && !this.exited) {
          try {
            this.sendNotification("$/cancelRequest", { id })
          } catch {
            // Best-effort JSON-RPC cancellation notice.
          }
        }
        reject(reason)
      }
      const onAbort = () => cancel(abortErrorFromSignal(signal!))
      const cleanup = () => {
        settled = true
        signal?.removeEventListener("abort", onAbort)
      }
      const timer = setTimeout(() => {
        cancel(new Error(`LSP request '${method}' timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
        cleanup,
      })
      signal?.addEventListener("abort", onAbort, { once: true })
      try {
        this.writeMessage({ id, method, params })
      } catch (error) {
        cleanup()
        clearTimeout(timer)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n")
      if (headerEnd === -1) return
      const headerText = this.buffer.subarray(0, headerEnd).toString("ascii")
      const lengthMatch = /content-length\s*:\s*(\d+)/i.exec(headerText)
      if (!lengthMatch) {
        this.buffer = this.buffer.subarray(headerEnd + 4)
        continue
      }
      const contentLength = Number(lengthMatch[1])
      const messageEnd = headerEnd + 4 + contentLength
      if (this.buffer.length < messageEnd) return
      const bodyBytes = this.buffer.subarray(headerEnd + 4, messageEnd)
      this.buffer = this.buffer.subarray(messageEnd)
      try {
        const message = JSON.parse(bodyBytes.toString("utf8")) as Record<string, unknown>
        this.dispatchMessage(message)
      } catch (error) {
        log.warn("failed to parse LSP message", {
          id: this.id,
          error: error instanceof Error ? error.message : String(error),
        })
      }
    }
  }

  private dispatchMessage(message: Record<string, unknown>) {
    if (typeof message.id === "number" && !("method" in message)) {
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      pending.cleanup?.()
      clearTimeout(pending.timer)
      if ("error" in message && message.error) {
        const errObj = message.error as { message?: string; code?: number }
        pending.reject(new Error(errObj.message ?? `LSP error code ${errObj.code ?? "unknown"}`))
      } else {
        pending.resolve(message.result)
      }
      return
    }
    if (typeof message.method === "string") {
      if ("id" in message && message.id !== undefined) {
        // Respond cleanly to server-initiated requests (e.g. workspace/configuration, client/registerCapability).
        try {
          this.writeMessage({ id: message.id, result: null })
        } catch {}
        return
      }
      if (message.method === "textDocument/publishDiagnostics" && message.params && typeof message.params === "object") {
        const parsed = PublishDiagnosticsParamsSchema.safeParse(message.params)
        if (!parsed.success) {
          log.warn("rejected malformed LSP publishDiagnostics payload", {
            id: this.id,
            issues: parsed.error.issues.slice(0, 4).map((issue) => `${issue.path.join(".")}: ${issue.message}`),
          })
          return
        }
        const params = parsed.data
        const uri = canonicalDocumentUri(params.uri)
        const openVersion = this.documentVersions.get(uri) ?? 0
        const version = params.version
        const known = this.diagnosticsByUri.get(uri)?.version
        if (version !== undefined && (!Number.isSafeInteger(version) || version < openVersion)) return
        if (known !== undefined && (version === undefined || version < known)) return
        this.diagnosticsByUri.set(uri, { version, diagnostics: params.diagnostics })
        for (const notify of this.diagnosticWaiters.get(uri) ?? []) notify()
      }
    }
  }

  private handleShutdown(reason: Error) {
    if (this.closed) return
    this.closed = true
    for (const [, pending] of this.pending) {
      pending.cleanup?.()
      clearTimeout(pending.timer)
      pending.reject(reason)
    }
    this.pending.clear()
    for (const waiters of this.diagnosticWaiters.values()) {
      for (const notify of waiters) notify()
    }
  }

  private withDocument<T>(
    filePath: string, text: string, saved: boolean, signal: AbortSignal | undefined,
    query: (document: SyncedDocument) => Promise<T>,
  ) {
    return withKeyedLock(this.documentQueue, filePathToUri(filePath), async () => {
      const document = await this.synchronize(filePath, text, saved, signal)
      signal?.throwIfAborted()
      return query(document)
    }, this.requestTimeoutMs, signal)
  }

  syncDocument(filePath: string, text: string, saved = true, signal?: AbortSignal) {
    return this.withDocument(filePath, text, saved, signal, async document => document)
  }

  /**
   * Ensure a representative document has been opened on a cold server (e.g.
   * typescript-language-server before `workspace/symbol`) without clobbering
   * an authoritative in-memory version already synchronized for that URI.
   */
  ensureDocumentOpen(filePath: string, readText: () => Promise<string>, signal?: AbortSignal): Promise<void> {
    const uri = filePathToUri(filePath)
    return withKeyedLock(this.documentQueue, uri, async () => {
      signal?.throwIfAborted()
      await this.ready(signal)
      signal?.throwIfAborted()
      if (this.documentVersions.has(uri)) return
      const text = await readText()
      signal?.throwIfAborted()
      await this.synchronize(filePath, text, true, signal)
    }, this.requestTimeoutMs, signal)
  }

  documentDiagnostics(filePath: string, text: string, saved: boolean, timeout: number, signal?: AbortSignal) {
    return this.withDocument(filePath, text, saved, signal, async document => ({
      uri: document.uri, ...await this.waitForDiagnostics(document, timeout, signal),
    }))
  }

  private async synchronize(filePath: string, text: string, saved: boolean, signal?: AbortSignal): Promise<SyncedDocument> {
    await this.ready(signal)
    signal?.throwIfAborted()
    const uri = filePathToUri(filePath)
    const prev = this.documentVersions.get(uri)
    const version = (prev ?? 0) + 1
    this.documentVersions.set(uri, version)
    this.diagnosticsByUri.delete(uri)
    for (const notify of this.diagnosticWaiters.get(uri) ?? []) notify()
    if (prev === undefined) {
      this.sendNotification("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: languageIdForPath(filePath),
          version,
          text,
        },
      })
    } else {
      this.sendNotification("textDocument/didChange", {
        textDocument: { uri, version },
        contentChanges: [{ text }],
      })
    }
    if (saved) this.sendNotification("textDocument/didSave", {
      textDocument: { uri },
      text,
    })
    return { uri, version }
  }

  async waitForDiagnostics({ uri, version }: SyncedDocument, timeoutMs = 400, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const status = (): DiagnosticStatus | undefined => {
      if (this.closed) return "closed"
      if (this.documentVersions.get(uri) !== version) return "superseded"
      const report = this.diagnosticsByUri.get(uri)
      if (report) return report.version === undefined ? "unversioned" : "received"
    }
    const result = status() ?? await new Promise<DiagnosticStatus>((resolve, reject) => {
      const waiters = this.diagnosticWaiters.get(uri) ?? new Set<() => void>()
      this.diagnosticWaiters.set(uri, waiters)
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        waiters.delete(onDiagnostic)
        if (waiters.size === 0) this.diagnosticWaiters.delete(uri)
        signal?.removeEventListener("abort", onAbort)
      }
      const finish = (hit: DiagnosticStatus) => {
        if (settled) return
        settled = true
        cleanup()
        this.lastActivityAt = Date.now()
        resolve(hit)
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        cleanup()
        reject(abortErrorFromSignal(signal!))
      }
      const onDiagnostic = () => {
        const current = status()
        if (current) finish(current)
      }
      const timer = setTimeout(() => finish("timeout"), timeoutMs)
      waiters.add(onDiagnostic)
      signal?.addEventListener("abort", onAbort, { once: true })
    })
    // Allow trailing cross-file publishDiagnostics frames in the next stdio turn to arrive.
    if (result === "received" && !this.closed && timeoutMs >= 40) {
      signal?.throwIfAborted()
      await new Promise<void>((resolve) => setTimeout(resolve, 15))
    }
    signal?.throwIfAborted()
    const finalStatus = result === "received" ? status() ?? "superseded" : result
    const cached = finalStatus === "received" || finalStatus === "unversioned" ? this.diagnosticsByUri.get(uri) : undefined
    return { status: finalStatus, version: cached ? cached.version : version, diagnostics: cached?.diagnostics ?? [] }
  }

  getCachedDiagnostics(filePath: string): LspDiagnostic[] {
    return this.diagnosticsByUri.get(filePathToUri(filePath))?.diagnostics ?? []
  }

  getOtherFileErrorDiagnostics(
    excludeUri: string,
    maxFiles = 5,
    maxPerFile = 3,
  ): Array<{ filePath: string; totalErrors: number; diagnostics: LspDiagnostic[] }> {
    const out: Array<{ filePath: string; totalErrors: number; diagnostics: LspDiagnostic[] }> = []
    for (const [uri, { diagnostics: diags }] of this.diagnosticsByUri.entries()) {
      if (uri === excludeUri) continue
      const errors = diags.filter((item) => item.severity === undefined || item.severity === 1)
      if (errors.length === 0) continue
      out.push({
        filePath: uriToFilePath(uri),
        totalErrors: errors.length,
        diagnostics: errors.slice(0, maxPerFile),
      })
      if (out.length >= maxFiles) break
    }
    return out
  }

  async definition(filePath: string, text: string, position: LspPosition, signal?: AbortSignal, saved = true): Promise<unknown> {
    return this.withDocument(filePath, text, saved, signal, ({ uri }) => {
      return this.sendRequest("textDocument/definition", { textDocument: { uri }, position }, this.requestTimeoutMs, signal)
    })
  }

  async references(
    filePath: string,
    text: string,
    position: LspPosition,
    includeDeclaration = true,
    signal?: AbortSignal,
  ): Promise<unknown> {
    return this.withDocument(filePath, text, true, signal, ({ uri }) => {
      return this.sendRequest(
        "textDocument/references",
        {
          textDocument: { uri },
          position,
          context: { includeDeclaration },
        },
        this.requestTimeoutMs,
        signal,
      )
    })
  }

  async hover(filePath: string, text: string, position: LspPosition, signal?: AbortSignal, saved = true): Promise<unknown> {
    return this.withDocument(filePath, text, saved, signal, ({ uri }) => {
      return this.sendRequest("textDocument/hover", { textDocument: { uri }, position }, this.requestTimeoutMs, signal)
    })
  }

  async documentSymbols(filePath: string, text: string, signal?: AbortSignal): Promise<unknown> {
    return this.withDocument(filePath, text, true, signal, ({ uri }) => {
      return this.sendRequest("textDocument/documentSymbol", { textDocument: { uri } }, this.requestTimeoutMs, signal)
    })
  }

  async workspaceSymbols(query: string, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted()
    await this.ready(signal)
    signal?.throwIfAborted()
    return this.sendRequest("workspace/symbol", { query }, this.requestTimeoutMs, signal)
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposePromise = (async () => {
      if (!this.closed && !this.exited && this.proc?.stdin) {
        try {
          await raceWithTimeout(this.sendRequest("shutdown", null, 800).catch(() => undefined), 800)
          if (!this.closed && !this.exited && this.proc?.stdin) {
            this.sendNotification("exit", null)
            await raceWithTimeout(this.writeQueue, 200)
          }
        } catch {}
      }
      this.handleShutdown(new Error(`LSP server ${this.id} disposed`))
      const proc = await this.spawnPromise
      if (!proc) return
      await proc.stdin?.close().catch(() => undefined)
      if (!this.exited) {
        await raceWithTimeout(proc.exited.catch(() => undefined), 400)
      }
      if (!this.exited) {
        let terminationError: unknown
        try {
          await proc.terminate()
        } catch (error) {
          terminationError = error
        }
        await raceWithTimeout(proc.exited.catch(() => undefined), 1_500)
        if (!this.exited) throw new LspTerminationPendingError(this.id, terminationError)
      }
    })().catch(error => {
      this.disposePromise = undefined
      throw error
    })
    return this.disposePromise
  }
}

async function raceWithTimeout(promise: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms)
        timer.unref?.()
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

class LspTerminationPendingError extends Error {
  readonly code = "lsp_termination_pending"
  constructor(readonly serverID: string, cause?: unknown) {
    super("LSP process exit has not been confirmed for " + serverID, { cause })
  }
}
