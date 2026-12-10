import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import path from "node:path"
import { pathToFileURL, fileURLToPath } from "node:url"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { Log } from "@/util/log"

const log = Log.create({ service: "lsp-client" })

export interface LspPosition {
  line: number
  character: number
}

export interface LspRange {
  start: LspPosition
  end: LspPosition
}

export interface LspLocation {
  uri: string
  range: LspRange
}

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
}

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000

export function filePathToUri(filePath: string): string {
  return pathToFileURL(path.resolve(filePath)).href
}

export function uriToFilePath(uri: string): string {
  try {
    return fileURLToPath(uri)
  } catch {
    return uri
  }
}

export function languageIdForPath(filePath: string): string {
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
  private readonly proc: ChildProcessWithoutNullStreams
  private readonly requestTimeoutMs: number
  private nextID = 1
  private pending = new Map<number, PendingRequest>()
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0)
  private documentVersions = new Map<string, number>()
  private diagnosticsByUri = new Map<string, LspDiagnostic[]>()
  private diagnosticWaiters = new Map<string, Set<() => void>>()
  private closed = false
  private exited = false
  private disposePromise?: Promise<void>
  private readonly exitPromise: Promise<void>
  private lastActivityAt = Date.now()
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
    this.proc = spawn(executable, args, {
      cwd: this.cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })

    let resolveExit!: () => void
    this.exitPromise = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    const markExited = () => {
      if (this.exited) return
      this.exited = true
      resolveExit()
    }

    this.proc.stdin.on("error", (err) => {
      this.handleShutdown(new Error(`LSP server ${this.id} stdin error: ${err.message}`))
    })
    this.proc.stdout.on("error", () => {})
    this.proc.stderr.on("error", () => {})
    this.proc.stdout.on("data", (chunk: Buffer) => {
      this.lastActivityAt = Date.now()
      this.onData(chunk)
    })
    this.proc.stderr.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8").trim()
      if (msg) log.debug("lsp stderr", { id: this.id, message: msg.slice(0, 400) })
    })
    this.proc.on("error", (err) => {
      markExited()
      this.handleShutdown(new Error(`LSP server ${this.id} spawn error: ${err.message}`))
    })
    this.proc.on("close", (code) => {
      markExited()
      this.handleShutdown(new Error(`LSP server ${this.id} exited with code ${code ?? "null"}`))
    })

    this.initializedPromise = this.initialize(options.initializationOptions)
  }

  get isClosed(): boolean {
    return this.closed
  }

  get idleMs(): number {
    return Date.now() - this.lastActivityAt
  }

  async ready(): Promise<void> {
    await this.initializedPromise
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
          publishDiagnostics: {},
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
    if (this.closed || this.exited || this.proc.stdin.destroyed || !this.proc.stdin.writable) {
      throw new Error(`LSP server ${this.id} is closed`)
    }
    const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...payload }), "utf8")
    const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii")
    this.proc.stdin.write(Buffer.concat([header, body]), (err) => {
      if (err) {
        this.handleShutdown(new Error(`LSP server ${this.id} write error: ${err.message}`))
      }
    })
  }

  private sendNotification(method: string, params: unknown) {
    this.lastActivityAt = Date.now()
    this.writeMessage({ method, params })
  }

  sendRequest<T = unknown>(method: string, params: unknown, timeoutMs = this.requestTimeoutMs): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`LSP server ${this.id} is closed`))
    }
    this.lastActivityAt = Date.now()
    const id = this.nextID++
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`LSP request '${method}' timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, {
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      })
      try {
        this.writeMessage({ id, method, params })
      } catch (error) {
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
        const params = message.params as { uri?: string; diagnostics?: LspDiagnostic[] }
        if (typeof params.uri === "string" && Array.isArray(params.diagnostics)) {
          this.diagnosticsByUri.set(params.uri, params.diagnostics)
          const waiters = this.diagnosticWaiters.get(params.uri)
          if (waiters) {
            for (const notify of waiters) notify()
            waiters.clear()
          }
        }
      }
    }
  }

  private handleShutdown(reason: Error) {
    if (this.closed) return
    this.closed = true
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(reason)
    }
    this.pending.clear()
    for (const [, waiters] of this.diagnosticWaiters) {
      for (const notify of waiters) notify()
      waiters.clear()
    }
  }

  async syncDocument(filePath: string, text: string): Promise<string> {
    await this.ready()
    const uri = filePathToUri(filePath)
    const prev = this.documentVersions.get(uri)
    if (prev === undefined) {
      this.documentVersions.set(uri, 1)
      this.sendNotification("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: languageIdForPath(filePath),
          version: 1,
          text,
        },
      })
    } else {
      const next = prev + 1
      this.documentVersions.set(uri, next)
      this.sendNotification("textDocument/didChange", {
        textDocument: { uri, version: next },
        contentChanges: [{ text }],
      })
    }
    this.sendNotification("textDocument/didSave", {
      textDocument: { uri },
      text,
    })
    return uri
  }

  async waitForDiagnostics(uri: string, timeoutMs = 400): Promise<LspDiagnostic[]> {
    if (this.closed) return []
    await new Promise<void>((resolve) => {
      let waiters = this.diagnosticWaiters.get(uri)
      if (!waiters) {
        waiters = new Set()
        this.diagnosticWaiters.set(uri, waiters)
      }
      const done = () => {
        clearTimeout(timer)
        waiters?.delete(done)
        resolve()
      }
      const timer = setTimeout(done, timeoutMs)
      waiters.add(done)
    })
    return this.diagnosticsByUri.get(uri) ?? []
  }

  getCachedDiagnostics(filePath: string): LspDiagnostic[] {
    return this.diagnosticsByUri.get(filePathToUri(filePath)) ?? []
  }

  async definition(filePath: string, text: string, position: LspPosition): Promise<unknown> {
    const uri = await this.syncDocument(filePath, text)
    return this.sendRequest("textDocument/definition", { textDocument: { uri }, position })
  }

  async references(filePath: string, text: string, position: LspPosition, includeDeclaration = true): Promise<unknown> {
    const uri = await this.syncDocument(filePath, text)
    return this.sendRequest("textDocument/references", {
      textDocument: { uri },
      position,
      context: { includeDeclaration },
    })
  }

  async hover(filePath: string, text: string, position: LspPosition): Promise<unknown> {
    const uri = await this.syncDocument(filePath, text)
    return this.sendRequest("textDocument/hover", { textDocument: { uri }, position })
  }

  async documentSymbols(filePath: string, text: string): Promise<unknown> {
    const uri = await this.syncDocument(filePath, text)
    return this.sendRequest("textDocument/documentSymbol", { textDocument: { uri } })
  }

  async workspaceSymbols(query: string): Promise<unknown> {
    await this.ready()
    return this.sendRequest("workspace/symbol", { query })
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise
    this.disposePromise = (async () => {
      if (!this.closed && !this.exited) {
        try {
          await Promise.race([
            this.sendRequest("shutdown", null, 800).catch(() => undefined),
            new Promise((resolve) => setTimeout(resolve, 800)),
          ])
          if (!this.closed && !this.exited && !this.proc.stdin.destroyed && this.proc.stdin.writable) {
            this.sendNotification("exit", null)
          }
        } catch {}
      }
      this.handleShutdown(new Error(`LSP server ${this.id} disposed`))
      try {
        if (!this.proc.stdin.destroyed) this.proc.stdin.end()
      } catch {}
      if (!this.exited) {
        await Promise.race([this.exitPromise, new Promise((resolve) => setTimeout(resolve, 400))])
      }
      if (!this.exited) {
        try {
          this.proc.kill("SIGKILL")
        } catch {}
        await Promise.race([this.exitPromise, new Promise((resolve) => setTimeout(resolve, 1_500))])
      }
    })()
    return this.disposePromise
  }
}
