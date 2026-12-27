import { createHash, randomUUID } from "node:crypto"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import type { ToolContext, ToolHost } from "@opencorvus-ai/plugin"
import { resolveBrowserNodeSidecarRuntime } from "@/browser/runtime/node-sidecar"
import { resolveTaskProcessExecution } from "@/engine/task-execution-capsule-binding"
import { ExecutionCapsuleRuntimeUnavailableError, activeExecutionCapsuleRuntimeFact } from "@/execution-capsule/runtime"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { which } from "@/util/which"
import type { PackageToolBundle } from "./package-tool-bundle"
import { PhysicalOperationScope } from "@/util/physical-operation-scope"

// RPC means Remote Procedure Call. JSON means JavaScript Object Notation.
const RPC_PREFIX = "\u001eopencorvus-package-tool-rpc-v1:"
const NATIVE_PACKAGE_TOOL_INACTIVITY_MS = 300_000
const MAX_RPC_FRAME_BYTES = 16 * 1024 * 1024
const STDERR_TAIL_BYTES = 64 * 1024

type CapsuleContext = Pick<
  ToolContext,
  "sessionID" | "messageID" | "agent" | "directory" | "worktree" | "configuration"
>

export type PackageToolIntrospection = Readonly<{
  description: string
  inputSchema: Record<string, unknown>
}>

type Execution = Readonly<{
  output: string
  title: string
  metadata: Record<string, unknown>
}>

type RpcMessage =
  | { kind: "host_call"; id: string; path: string[]; args: unknown[] }
  | { kind: "result"; value: unknown }
  | { kind: "failure"; error: Record<string, unknown> }

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex")
}

function isFileMetadata(value: object): value is {
  isBlockDevice(): boolean
  isCharacterDevice(): boolean
  isDirectory(): boolean
  isFIFO(): boolean
  isFile(): boolean
  isSocket(): boolean
  isSymbolicLink(): boolean
} {
  return "isFile" in value && typeof value.isFile === "function"
}

async function responseBody(response: Response): Promise<string | null> {
  if (!response.body) return null
  const physical = PhysicalOperationScope.current()
  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let cancellation: Promise<void> | undefined
  const onAbort = () => {
    cancellation = reader.cancel(physical!.signal.reason)
    void cancellation.catch(() => undefined)
  }
  physical?.signal.addEventListener("abort", onAbort, { once: true })
  try {
    physical?.signal.throwIfAborted()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength) {
        chunks.push(Buffer.from(value))
        physical?.activity()
      }
    }
    physical?.signal.throwIfAborted()
    return Buffer.concat(chunks).toString("base64")
  } finally {
    physical?.signal.removeEventListener("abort", onAbort)
    try {
      if (cancellation) await cancellation
    } finally {
      reader.releaseLock()
    }
  }
}

async function encode(value: unknown): Promise<unknown> {
  if (value === undefined) return { tag: "undefined" }
  if (typeof value === "bigint") return { tag: "bigint", value: String(value) }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return { tag: "bytes", value: Buffer.from(value).toString("base64") }
  }
  if (value instanceof URL) return { tag: "url", value: value.href }
  if (value instanceof Date) return { tag: "date", value: value.toISOString() }
  if (value instanceof Response) {
    return {
      tag: "response",
      status: value.status,
      statusText: value.statusText,
      headers: [...value.headers.entries()],
      body: await responseBody(value),
      url: value.url,
      redirected: value.redirected,
      responseType: value.type,
    }
  }
  if (value instanceof Request) {
    return {
      tag: "request",
      url: value.url,
      method: value.method,
      headers: [...value.headers.entries()],
      body: value.body ? Buffer.from(await value.arrayBuffer()).toString("base64") : null,
      redirect: value.redirect,
    }
  }
  if (value instanceof AbortSignal) return { tag: "abort_signal" }
  if (Array.isArray(value)) return Promise.all(value.map(encode))
  if (value && typeof value === "object") {
    if (isFileMetadata(value)) {
      const record = value as unknown as Record<string, unknown>
      const fields: Record<string, unknown> = {}
      for (const key of [
        "name",
        "parentPath",
        "dev",
        "ino",
        "mode",
        "nlink",
        "uid",
        "gid",
        "rdev",
        "size",
        "blksize",
        "blocks",
        "atimeMs",
        "mtimeMs",
        "ctimeMs",
        "birthtimeMs",
        "atimeNs",
        "mtimeNs",
        "ctimeNs",
        "birthtimeNs",
        "atime",
        "mtime",
        "ctime",
        "birthtime",
      ]) {
        if (record[key] !== undefined) fields[key] = await encode(record[key])
      }
      return {
        tag: typeof record.name === "string" ? "dirent" : "stats",
        fields,
        fileTypes: {
          isBlockDevice: value.isBlockDevice(),
          isCharacterDevice: value.isCharacterDevice(),
          isDirectory: value.isDirectory(),
          isFIFO: value.isFIFO(),
          isFile: value.isFile(),
          isSocket: value.isSocket(),
          isSymbolicLink: value.isSymbolicLink(),
        },
      }
    }
    const entries = await Promise.all(
      Object.entries(value).map(async ([key, item]) => [key, await encode(item)] as const),
    )
    // Only envelopes carry tags. Business keys (including "__proto__")
    // always travel as entry values and are defined as own data properties.
    return { tag: "record", entries }
  }
  return value
}

function fileTypeMethods(types: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(types).map(([name, value]) => [name, () => value === true]))
}

function decode(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decode)
  if (!value || typeof value !== "object") return value
  const record = value as Record<string, unknown>
  if (record.tag === "undefined") return undefined
  if (record.tag === "bigint") return BigInt(String(record.value))
  if (record.tag === "bytes") return Buffer.from(String(record.value), "base64")
  if (record.tag === "url") return new URL(String(record.value))
  if (record.tag === "date") return new Date(String(record.value))
  if (record.tag === "abort_signal") return undefined
  if (record.tag === "request") {
    const body = record.body === null ? undefined : Buffer.from(String(record.body), "base64")
    return new Request(String(record.url), {
      method: String(record.method),
      headers: record.headers as [string, string][],
      body,
      redirect: record.redirect as RequestRedirect,
      ...(body ? ({ duplex: "half" } as Record<string, unknown>) : {}),
    } as RequestInit)
  }
  if (record.tag === "response") {
    const response = new Response(record.body === null ? undefined : Buffer.from(String(record.body), "base64"), {
      status: Number(record.status),
      statusText: String(record.statusText),
      headers: record.headers as [string, string][],
    })
    Object.defineProperties(response, {
      url: { value: String(record.url), enumerable: true },
      redirected: { value: record.redirected === true, enumerable: true },
      type: { value: String(record.responseType), enumerable: true },
    })
    return response
  }
  if (record.tag === "stats" || record.tag === "dirent") {
    const fields = Object.fromEntries(
      Object.entries((record.fields ?? {}) as Record<string, unknown>).map(([key, item]) => [key, decode(item)]),
    )
    return Object.freeze({ ...fields, ...fileTypeMethods((record.fileTypes ?? {}) as Record<string, unknown>) })
  }
  if (record.tag === "record" && Array.isArray(record.entries)) {
    return Object.fromEntries(record.entries.map((entry: unknown) => {
      if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== "string") {
        throw new Error("Invalid package tool RPC record entry")
      }
      return [entry[0], decode(entry[1])]
    }))
  }
  throw new Error("Invalid package tool RPC envelope")
}

export const PackageToolCapsuleRpc = Object.freeze({ encode, decode })

function serializedError(error: unknown) {
  const source = error && typeof error === "object" ? (error as Record<string, unknown>) : {}
  return {
    name: typeof source.name === "string" ? source.name : "Error",
    message: error instanceof Error ? error.message : String(error),
    code: source.code,
    path: source.path,
    syscall: source.syscall,
  }
}

function callableCapability(host: ToolHost, path: readonly string[]) {
  let owner: unknown = host
  for (const segment of path.slice(0, -1)) {
    if (!owner || typeof owner !== "object" || !Object.hasOwn(owner, segment)) {
      throw new Error(`Package ToolHost RPC capability ${path.join(".")} is unavailable`)
    }
    owner = (owner as Record<string, unknown>)[segment]
  }
  const method = path.at(-1)
  if (!method || !owner || typeof owner !== "object" || !Object.hasOwn(owner, method)) {
    throw new Error(`Package ToolHost RPC capability ${path.join(".")} is unavailable`)
  }
  const operation = (owner as Record<string, unknown>)[method]
  if (typeof operation !== "function") {
    throw new Error(`Package ToolHost RPC capability ${path.join(".")} is not callable`)
  }
  return { owner, operation }
}

const WORKER_SOURCE = String.raw`
const fs = require("node:fs/promises");
const crypto = require("node:crypto");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const readline = require("node:readline");
const prefix = ${JSON.stringify(RPC_PREFIX)};
const rpcWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
const send = (message) => rpcWrite(prefix + JSON.stringify(message) + "\n");
const pending = new Map();
let callSequence = 0;
let terminalSent = false;

function releaseTerminalInput() {
  lines.close();
  process.stdin.pause();
  if (typeof process.stdin.unref === "function") process.stdin.unref();
}
function sendTerminal(message) {
  if (terminalSent) return Promise.resolve();
  terminalSent = true;
  return new Promise((resolve, reject) => {
    rpcWrite(prefix + JSON.stringify(message) + "\n", (error) => {
      releaseTerminalInput();
      if (error) reject(error);
      else resolve();
    });
  });
}

function fileTypes(types) {
  return Object.fromEntries(Object.entries(types).map(([name, value]) => [name, () => value === true]));
}
async function encode(value) {
  if (value === undefined) return { tag: "undefined" };
  if (typeof value === "bigint") return { tag: "bigint", value: String(value) };
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return { tag: "bytes", value: Buffer.from(value).toString("base64") };
  if (value instanceof URL) return { tag: "url", value: value.href };
  if (value instanceof Date) return { tag: "date", value: value.toISOString() };
  if (value instanceof Request) return {
    tag: "request", url: value.url, method: value.method, headers: [...value.headers.entries()],
    body: value.body ? Buffer.from(await value.arrayBuffer()).toString("base64") : null, redirect: value.redirect,
  };
  if (value instanceof AbortSignal) return { tag: "abort_signal" };
  if (Array.isArray(value)) return Promise.all(value.map(encode));
  if (value && typeof value === "object") {
    const entries = await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await encode(item)]));
    return { tag: "record", entries };
  }
  return value;
}
function decode(value) {
  if (Array.isArray(value)) return value.map(decode);
  if (!value || typeof value !== "object") return value;
  if (value.tag === "undefined") return undefined;
  if (value.tag === "bigint") return BigInt(value.value);
  if (value.tag === "bytes") return Buffer.from(value.value, "base64");
  if (value.tag === "url") return new URL(value.value);
  if (value.tag === "date") return new Date(value.value);
  if (value.tag === "abort_signal") return undefined;
  if (value.tag === "response") {
    const response = new Response(value.body === null ? undefined : Buffer.from(value.body, "base64"), { status: value.status, statusText: value.statusText, headers: value.headers });
    Object.defineProperties(response, {
      url: { value: value.url, enumerable: true }, redirected: { value: value.redirected, enumerable: true },
      type: { value: value.responseType, enumerable: true },
    });
    return response;
  }
  if (value.tag === "stats" || value.tag === "dirent") {
    return Object.freeze({ ...Object.fromEntries(Object.entries(value.fields || {}).map(([key, item]) => [key, decode(item)])), ...fileTypes(value.fileTypes || {}) });
  }
  if (value.tag === "record" && Array.isArray(value.entries)) {
    return Object.fromEntries(value.entries.map(([key, item]) => [key, decode(item)]));
  }
  throw new Error("Invalid package tool RPC envelope");
}
function remoteError(payload) {
  return Object.assign(new Error(payload && payload.message || "Package ToolHost RPC failed"), payload || {});
}
async function hostCall(path, args) {
  const encoded = await encode(args);
  const id = String(++callSequence);
  send({ kind: "host_call", id, path, args: encoded });
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}
function hostProxy(start) {
  const branch = (segments) => new Proxy(() => undefined, {
    get(_target, property) { return branch([...segments, String(property)]); },
    apply(_target, _receiver, args) { return hostCall(segments, args); },
  });
  return Object.freeze({
    kind: "task",
    managedRuntimeDirectory: start.managedRuntimeDirectory,
    files: branch(["files"]), fetch: (...args) => hostCall(["fetch"], args),
    runCommand: (...args) => hostCall(["runCommand"], args),
    engineArtifacts: branch(["engineArtifacts"]), taskArtifacts: branch(["taskArtifacts"]),
    taskRuns: branch(["taskRuns"]), expertSquadPackages: branch(["expertSquadPackages"]), metrics: branch(["metrics"]),
  });
}
async function loadDefinition(start) {
  const bytes = Buffer.from(start.bundle, "base64");
  const actual = crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual !== start.bundleSHA256) throw new Error("Package tool compiled bundle digest mismatch inside Task Capsule");
  const location = path.join(start.workerRuntimeDirectory, "opencorvus-package-tool-" + start.bundleSHA256 + ".mjs");
  const existing = await fs.readFile(location).catch((error) => {
    if (error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing) {
    if (crypto.createHash("sha256").update(existing).digest("hex") !== start.bundleSHA256) {
      throw new Error("Package tool materialized bundle cache digest mismatch");
    }
  } else {
    const temporary = location + "." + process.pid + "." + crypto.randomUUID() + ".tmp";
    try {
      await fs.writeFile(temporary, bytes, { flag: "wx" });
      try {
        await fs.rename(temporary, location);
      } catch (error) {
        const target = await fs.readFile(location).catch((readError) => {
          if (readError && readError.code === "ENOENT") return undefined;
          throw readError;
        });
        if (!target || crypto.createHash("sha256").update(target).digest("hex") !== start.bundleSHA256) throw error;
      }
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
  const materialized = await fs.readFile(location);
  if (crypto.createHash("sha256").update(materialized).digest("hex") !== start.bundleSHA256) {
    throw new Error("Package tool materialized bundle cache digest mismatch");
  }
  const imported = await import(pathToFileURL(location).href);
  const definition = imported.default;
  if (!definition || typeof definition !== "object" || typeof definition.introspect !== "function" || typeof definition.execute !== "function") {
    throw new Error("Package tool must export the current ToolDefinition ABI");
  }
  return definition;
}
async function main(start) {
  if (!start || start.protocol !== "opencorvus.package-tool-capsule-rpc.v1") throw new Error("Package tool Capsule RPC protocol is invalid");
  if (start.operation !== "introspect" && start.operation !== "execute") throw new Error("Package tool Capsule RPC operation is invalid");
  const definition = await loadDefinition(start);
  if (start.operation === "introspect") {
    const result = definition.introspect();
    if (!result || typeof result.description !== "string" || !result.inputSchema || typeof result.inputSchema !== "object") {
      throw new Error("Package tool introspection returned an invalid description or JSON Schema");
    }
    await sendTerminal({ kind: "result", value: await encode(result) });
    return;
  }
  let title = "";
  let metadata = {};
  const abortController = new AbortController();
  const context = {
    ...decode(start.context), abort: abortController.signal, host: hostProxy(start),
    metadata(update) {
      if (update && update.title !== undefined) title = update.title;
      if (update && update.metadata !== undefined) metadata = { ...metadata, ...update.metadata };
    },
  };
  const args = definition.inputSchema.parse(decode(start.args));
  const output = await definition.execute(args, context);
  if (typeof output !== "string") throw new Error("Package tool returned non-string output");
  await sendTerminal({ kind: "result", value: await encode({ output, title, metadata }) });
}
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let started = false;
lines.on("line", (line) => {
  let message;
  try { message = JSON.parse(line); } catch (error) {
    void sendTerminal({ kind: "failure", error: { name: error.name, message: error.message } }).catch(() => { process.exitCode = 1; });
    return;
  }
  if (!started) {
    started = true;
    void main(message).catch((error) =>
      sendTerminal({ kind: "failure", error: { name: error && error.name, message: error && error.message || String(error), code: error && error.code, path: error && error.path, syscall: error && error.syscall } })
        .catch(() => { process.exitCode = 1; })
    );
    return;
  }
  if (message.kind === "host_result" || message.kind === "host_failure") {
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.kind === "host_result") waiter.resolve(decode(message.value));
    else waiter.reject(remoteError(message.error));
  }
});
`

const nativeWorkerPublications = new Map<string, Promise<string>>()

async function nativePackageToolWorkerPath(prepared: PackageToolBundle.Prepared): Promise<string> {
  const worker = Buffer.from(WORKER_SOURCE, "utf8")
  const digest = sha256(worker)
  const file = path.join(path.dirname(prepared.bundlePath), `package-tool-worker-${digest}.cjs`)
  const active = nativeWorkerPublications.get(digest)
  if (active) return active
  const publication = (async () => {
    const existing = await readFile(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined
      throw error
    })
    if (existing) {
      if (sha256(existing) !== digest) {
        throw new ExecutionCapsuleRuntimeUnavailableError(
          "Package tool native worker digest does not match its runtime source",
        )
      }
      return file
    }

    await mkdir(path.dirname(file), { recursive: true })
    const temporary = path.join(path.dirname(file), `.${digest}.${process.pid}.${randomUUID()}.tmp`)
    try {
      await writeFile(temporary, worker, { flag: "wx" })
      await rename(temporary, file)
    } catch (error) {
      const target = await readFile(file).catch((readError: NodeJS.ErrnoException) => {
        if (readError.code === "ENOENT") return undefined
        throw readError
      })
      if (!target || sha256(target) !== digest) throw error
    } finally {
      await rm(temporary, { force: true })
    }
    if (sha256(await readFile(file)) !== digest) {
      throw new ExecutionCapsuleRuntimeUnavailableError(
        "Package tool native worker digest does not match its runtime source",
      )
    }
    return file
  })()
  nativeWorkerPublications.set(digest, publication)
  try {
    return await publication
  } finally {
    nativeWorkerPublications.delete(digest)
  }
}

export function nativePackageToolEnvironment(): NodeJS.ProcessEnv {
  if (process.platform !== "win32") return {}
  const systemRoot = process.env.SystemRoot ?? process.env.SYSTEMROOT
  if (!systemRoot) {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      "Native Windows package tools require the SystemRoot runtime fact",
    )
  }
  return { SystemRoot: systemRoot }
}

async function runCapsule(input: {
  prepared: PackageToolBundle.Prepared
  authority: { kind: "task"; taskID: string } | { kind: "package_validation" }
  cwd: string
  operation: "introspect" | "execute"
  host?: ToolHost
  context?: CapsuleContext
  args?: unknown
  abort?: AbortSignal
}): Promise<unknown> {
  input = { ...input, abort: PhysicalOperationScope.current()?.combine(input.abort) ?? input.abort }
  if (input.authority.kind === "package_validation" && input.operation !== "introspect") {
    throw new Error("Package validation authority permits introspection only")
  }
  if (input.abort?.aborted) throw input.abort.reason
  const execution =
    input.authority.kind === "task"
      ? await resolveTaskProcessExecution({ taskID: input.authority.taskID, cwd: input.cwd })
      : undefined
  const capsuleRuntime = execution?.kind === "task_capsule" ? await activeExecutionCapsuleRuntimeFact() : undefined
  if (execution?.kind === "task_capsule" && !capsuleRuntime) {
    throw new ExecutionCapsuleRuntimeUnavailableError("Package tool Task Capsule runtime is unavailable")
  }
  const nativeNode =
    input.authority.kind === "package_validation" || execution?.kind === "task_native"
      ? (await resolveBrowserNodeSidecarRuntime()).nodeExecutable
      : undefined
  const executable =
    capsuleRuntime?.nodePath ??
    (nativeNode && (path.isAbsolute(nativeNode) ? nativeNode : which(nativeNode))) ??
    undefined
  if (!executable) {
    throw new ExecutionCapsuleRuntimeUnavailableError("Package tool native Node runtime is unavailable")
  }
  const inactivityMs = capsuleRuntime?.packageToolInactivityMs ?? NATIVE_PACKAGE_TOOL_INACTIVITY_MS
  const nativeWorker = nativeNode ? await nativePackageToolWorkerPath(input.prepared) : undefined
  const args = nativeWorker ? [nativeWorker] : ["-e", WORKER_SOURCE]
  const workerRuntimeDirectory = nativeWorker ? path.dirname(nativeWorker) : "/tmp"
  const bundle = await readFile(input.prepared.bundlePath)
  if (sha256(bundle) !== input.prepared.snapshot.compiledBundleSHA256) {
    throw new ExecutionCapsuleRuntimeUnavailableError(
      `Package tool ${input.prepared.snapshot.ref} compiled bundle digest does not match its frozen snapshot`,
    )
  }
  const spawnOptions = {
    executable,
    args,
    env: execution?.kind === "task_capsule" ? {} : nativePackageToolEnvironment(),
    stdin: "pipe" as const,
    owner: `package-tool:${input.prepared.snapshot.ref}`,
    signal: input.abort,
  }
  const start = {
    protocol: "opencorvus.package-tool-capsule-rpc.v1",
    operation: input.operation,
    invocationID: randomUUID(),
    bundle: bundle.toString("base64"),
    bundleSHA256: input.prepared.snapshot.compiledBundleSHA256,
    workerRuntimeDirectory,
    managedRuntimeDirectory: input.host?.managedRuntimeDirectory,
    context: await encode(input.context),
    args: await encode(input.args),
  }
  const handle =
    input.authority.kind === "task"
      ? await ProcessSupervisor.spawnTaskCommand({ taskID: input.authority.taskID, cwd: input.cwd }, spawnOptions)
      : await ProcessSupervisor.spawnHostCommand({ ...spawnOptions, cwd: input.cwd })
  return runPackageToolRpc({
    handle,
    ref: input.prepared.snapshot.ref,
    inactivityMs,
    host: input.host,
    abort: input.abort,
    start,
  })
}

/** Physical RPC owner shared by Task execution and metadata introspection. */
export async function runPackageToolRpc(input: {
  handle: ProcessSupervisor.Handle
  ref: string
  inactivityMs: number
  host?: ToolHost
  abort?: AbortSignal
  start: unknown
}): Promise<unknown> {
  const { handle, inactivityMs } = input
  let stderr = Buffer.alloc(0)
  let outputBuffer = ""
  let frameBytes = 0
  let terminal = false
  const calls = new Set<Promise<void>>()
  // The worker assigns IDs at emission, after async encoding. One sequence
  // counter rejects replay for the whole invocation, including in-flight calls.
  let lastCallID = 0
  let inactivityTimer: ReturnType<typeof setTimeout> | undefined
  let resolveResult: (value: unknown) => void = () => {}
  let rejectResult: (error: unknown) => void = () => {}
  const result = new Promise<unknown>((resolve, reject) => {
    resolveResult = resolve
    rejectResult = reject
  })
  const resetInactivity = () => {
    if (terminal) return
    if (inactivityTimer) clearTimeout(inactivityTimer)
    inactivityTimer = setTimeout(() => {
      fail(
        new ExecutionCapsuleRuntimeUnavailableError(
          `Package tool ${input.ref} produced no RPC activity for ${inactivityMs}ms`,
        ),
      )
    }, inactivityMs)
  }
  const physical = new PhysicalOperationScope(resetInactivity)
  const close = (reason: unknown) => {
    terminal = true
    if (inactivityTimer) clearTimeout(inactivityTimer)
    physical.revoke(reason)
  }
  const fail = (error: unknown) => {
    if (terminal) return
    close(error)
    rejectResult(error)
  }
  handle.stderr?.on("data", (chunk) => {
    if (terminal) return
    const tail = Buffer.from(chunk).subarray(-STDERR_TAIL_BYTES)
    stderr = Buffer.concat([stderr.subarray(Math.max(0, stderr.length + tail.length - STDERR_TAIL_BYTES)), tail])
  })
  const write = (message: unknown) => {
    if (terminal) return
    if (!handle.stdin) throw new Error("Package tool worker has no RPC input")
    handle.stdin.write(`${JSON.stringify(message)}\n`, (error?: Error | null) => {
      if (error) fail(error)
      else resetInactivity()
    })
  }
  handle.stdin?.on("error", fail)
  const dispatch = async (message: Extract<RpcMessage, { kind: "host_call" }>) => {
    if (!input.host) throw new Error("Package tool introspection cannot invoke ToolHost capabilities")
    try {
      const { owner, operation } = callableCapability(input.host, message.path)
      const args = decode(message.args) as unknown[]
      if (message.path.length === 1 && message.path[0] === "fetch") {
        const init = args[1] && typeof args[1] === "object" ? (args[1] as RequestInit) : {}
        args[1] = { ...init, signal: physical.signal }
      }
      const value = await Reflect.apply(operation, owner, args)
      write({ kind: "host_result", id: message.id, value: await encode(value) })
    } catch (error) {
      write({ kind: "host_failure", id: message.id, error: serializedError(error) })
    }
  }
  const admit = (message: RpcMessage) => {
    if (terminal) return
    if (!message || typeof message !== "object") throw new Error("Invalid package tool RPC packet")
    if (message.kind === "result") {
      if (!Object.hasOwn(message, "value")) throw new Error("Invalid package tool RPC result")
      if (calls.size) {
        fail(new Error(`Package tool ${input.ref} sent a terminal RPC response with ${calls.size} active Host call(s)`))
        return
      }
      const value = decode(message.value)
      close(new Error("Package tool invocation is closed"))
      resolveResult(value)
      return
    }
    if (message.kind === "failure") {
      if (!message.error || typeof message.error !== "object") throw new Error("Invalid package tool RPC failure")
      const error = Object.assign(
        new Error(String(message.error.message ?? "Package tool Capsule failed")),
        message.error,
      )
      fail(error)
      return
    }
    if (
      message.kind !== "host_call" ||
      typeof message.id !== "string" ||
      message.id !== String(lastCallID + 1) ||
      !Array.isArray(message.path) ||
      !message.path.length ||
      message.path.some((part) => typeof part !== "string" || !part) ||
      !Array.isArray(message.args)
    ) {
      throw new Error("Invalid package tool Host RPC call")
    }
    lastCallID++
    // Enter an admitted Host call before parsing any following terminal frame,
    // including when both frames arrive in the same process-output chunk.
    const pending = physical.run(() => dispatch(message))
    calls.add(pending)
    void pending.then(
      () => calls.delete(pending),
      (error) => {
        calls.delete(pending)
        fail(error)
      },
    )
  }
  handle.stdout?.setEncoding("utf8")
  handle.stdout?.on("data", (chunk) => {
    const data = String(chunk)
    for (let start = 0; !terminal && start < data.length;) {
      const newline = data.indexOf("\n", start)
      const fragment = data.slice(start, newline < 0 ? data.length : newline)
      frameBytes += Buffer.byteLength(fragment)
      if (frameBytes > MAX_RPC_FRAME_BYTES) {
        fail(new ExecutionCapsuleRuntimeUnavailableError(
          `Package tool ${input.ref} exceeded the RPC frame limit of ${MAX_RPC_FRAME_BYTES} bytes`,
        ))
        return
      }
      outputBuffer += fragment
      if (newline < 0) return
      const line = outputBuffer
      start = newline + 1
      frameBytes = 0
      outputBuffer = ""
      if (!line.startsWith(RPC_PREFIX)) continue
      try {
        admit(JSON.parse(line.slice(RPC_PREFIX.length)) as RpcMessage)
        resetInactivity()
      } catch (error) {
        fail(error)
      }
    }
  })
  handle.stdout?.on("error", fail)
  handle.stderr?.on("error", fail)
  const onAbort = () => fail(input.abort!.reason)
  input.abort?.addEventListener("abort", onAbort, { once: true })
  if (input.abort?.aborted) onAbort()
  const exited = handle.exited
    .then(async (exitCode) => {
      await handle.outputSettled
      if (!terminal) {
        fail(
          new ExecutionCapsuleRuntimeUnavailableError(
            `Package tool ${input.ref} Capsule exited ${exitCode} without a terminal RPC response: ${stderr}`,
          ),
        )
      }
    })
    .catch(fail)
  let primaryFailure: unknown
  let failed = false
  try {
    resetInactivity()
    try {
      write(input.start)
    } catch (error) {
      fail(error)
    }
    return await result
  } catch (error) {
    failed = true
    primaryFailure = error
    throw error
  } finally {
    close(primaryFailure ?? new Error("Package tool invocation is closed"))
    input.abort?.removeEventListener("abort", onAbort)
    const cleanup = await Promise.allSettled([
      (async () => {
        handle.stdin?.end()
        await ProcessSupervisor.disposeAndWaitForExit(handle, `package tool ${input.ref}`)
        await exited
      })(),
      (async () => {
        await Promise.allSettled([...calls])
        await physical.join()
      })(),
    ])
    const failures = cleanup.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason] : []))
    if (failures.length)
      throw ProcessSupervisor.combineFailures("Package tool execution and cleanup failed", [
        ...(failed ? [primaryFailure] : []),
        ...failures,
      ])
  }
}

export function introspectPackageToolInCapsule(input: {
  prepared: PackageToolBundle.Prepared
  taskID: string
  cwd: string
}): Promise<PackageToolIntrospection> {
  return runCapsule({
    ...input,
    authority: { kind: "task", taskID: input.taskID },
    operation: "introspect",
  }) as Promise<PackageToolIntrospection>
}

/** Validate frozen executable metadata before a package can own any Task. */
export function introspectPackageToolForValidation(input: {
  prepared: PackageToolBundle.Prepared
  cwd: string
}): Promise<PackageToolIntrospection> {
  return runCapsule({
    ...input,
    authority: { kind: "package_validation" },
    operation: "introspect",
  }) as Promise<PackageToolIntrospection>
}

export function executePackageToolInCapsule(input: {
  prepared: PackageToolBundle.Prepared
  taskID: string
  cwd: string
  host: ToolHost
  context: CapsuleContext
  args: unknown
  abort: AbortSignal
}): Promise<Execution> {
  return runCapsule({
    ...input,
    authority: { kind: "task", taskID: input.taskID },
    operation: "execute",
  }) as Promise<Execution>
}
