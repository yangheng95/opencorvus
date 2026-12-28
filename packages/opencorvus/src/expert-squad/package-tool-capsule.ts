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
import { RPC_PREFIX, PackageToolCapsuleRpc, runPackageToolRpc } from "./package-tool-rpc"
export { PackageToolCapsuleRpc, runPackageToolRpc } from "./package-tool-rpc"

const NATIVE_PACKAGE_TOOL_INACTIVITY_MS = 300_000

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

function sha256(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex")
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
    context: await PackageToolCapsuleRpc.encode(input.context),
    args: await PackageToolCapsuleRpc.encode(input.args),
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
