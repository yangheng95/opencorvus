import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import z from "zod"
import { EffectiveConfig } from "@/config/effective"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Sandbox } from "@/sandbox"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { Process } from "@/util/process"
import { NamedError } from "@opencorvus-ai/util/error"
import { Tool } from "./tool"
import { ReadTool } from "./read"
import { GlobTool } from "./glob"
import { SearchCodeTool } from "./grep"
import { ListTool } from "./ls"
import { CodeIntelTool } from "./code-intel"

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 120_000
const MAX_RPC_CALLS = 100
const WorkerResult = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), value: z.unknown().refine((value) => value !== undefined) }).strict(),
  z.object({ ok: z.literal(false), error: z.string() }).strict(),
])
const WorkerFailureReason = z.enum(["worker_exit", "worker_result", "output_read"])
const RunScriptWorkerError = NamedError.create("RunScriptWorkerError", z.object({
  reason: WorkerFailureReason,
  exitCode: z.number().int().nullable(),
  message: z.string(),
}))

const PTC_ALLOWED_TOOLS = {
  read: ReadTool,
  glob: GlobTool,
  search_code: SearchCodeTool,
  list: ListTool,
  code_intel: CodeIntelTool,
} as const

type PtcToolName = keyof typeof PTC_ALLOWED_TOOLS

const RunScriptParams = z.object({
  code: z
    .string()
    .min(1)
    .describe(
      "Async JavaScript/TypeScript body executed in an isolated sandboxed child process. Access host read-only tools via `await tools.read(...)`, `await tools.glob(...)`, `await tools.search_code(...)`, `await tools.list(...)`, `await tools.code_intel(...)`, and return a JSON-serializable value or log via console.log().",
    ),
  timeout_ms: z
    .number()
    .int()
    .min(500)
    .max(MAX_TIMEOUT_MS)
    .optional()
    .describe("Execution timeout in milliseconds (default 30000, max 120000)."),
  description: z.string().min(1).max(200).optional().describe("Short summary of what this script computes."),
})

const RPC_PREFIX = "__OC_PTC_RPC__:"
const RESULT_PREFIX = "__OC_PTC_RESULT__:"

function buildWorkerHarness(userCode: string): string {
  return `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let nextId = 1;
const pending = new Map();

rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const entry = pending.get(msg.id);
  if (!entry) return;
  pending.delete(msg.id);
  if (msg.error) entry.reject(new Error(msg.error));
  else entry.resolve(msg.result);
});

function callTool(name, args) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    process.stdout.write(${JSON.stringify(RPC_PREFIX)} + JSON.stringify({ id, tool: name, args: args ?? {} }) + "\\n");
  });
}

const tools = Object.freeze({
  read: (args) => callTool("read", args),
  glob: (args) => callTool("glob", args),
  search_code: (args) => callTool("search_code", args),
  list: (args) => callTool("list", args),
  code_intel: (args) => callTool("code_intel", args),
});

function writeOutput(stream, text) {
  return new Promise((resolve, reject) => {
    stream.write(text, (error) => error ? reject(error) : resolve());
  });
}

(async () => {
  let frame;
  let exitCode = 0;
  try {
    const fn = async (tools) => {
${userCode}
    };
    const value = await fn(tools);
    frame = ${JSON.stringify(RESULT_PREFIX)} + JSON.stringify({ ok: true, value: value === undefined ? null : value }) + "\\n";
  } catch (err) {
    exitCode = 1;
    const message = err instanceof Error ? (err.stack || err.message) : String(err);
    frame = ${JSON.stringify(RESULT_PREFIX)} + JSON.stringify({ ok: false, error: message }) + "\\n";
  }
  try {
    await Promise.all([
      writeOutput(process.stdout, frame),
      writeOutput(process.stderr, ""),
    ]);
  } catch {
    exitCode = 1;
  } finally {
    rl.close();
    process.exit(exitCode);
  }
})();
`
}

async function invokeBridgedTool(
  toolName: PtcToolName,
  rawArgs: unknown,
  ctx: Tool.Context,
  rpcIndex: number,
): Promise<{ title: string; output: string; metadata: unknown }> {
  const toolInfo = PTC_ALLOWED_TOOLS[toolName]
  const initialized = await toolInfo.init({ agentID: ctx.agent })
  const parsedArgs = initialized.parameters.parse(rawArgs)
  const run = async () => initialized.execute(parsedArgs as never, ctx)
  // Every bridged tool call crosses the canonical PermissionAuthority when project context exists.
  let projectID: string | undefined
  try {
    projectID = Instance.project.id
  } catch {
    projectID = undefined
  }
  const executed = projectID
    ? await PermissionAuthority.authorizeAndExecute(
        {
          projectID,
          sessionID: ctx.sessionID,
          messageID: ctx.messageID,
          toolCallID: `${ctx.callID}:ptc:${rpcIndex}`,
          providerKind: "builtin",
          providerID: "builtin",
          toolName,
          args: parsedArgs,
        },
        run,
      )
    : await run()
  return {
    title: executed.title,
    output: executed.output,
    metadata: executed.metadata,
  }
}

export const RunScriptTool = Tool.define("run_script", {
  description:
    `Programmatic Tool Calling (PTC) runner: execute an async JS/TS script in an isolated child process that orchestrates batch calls to host read-only tools (\`tools.read\`, \`tools.glob\`, \`tools.search_code\`, \`tools.list\`, \`tools.code_intel\`), filtering and aggregating results before returning one compact summary. Each script can make at most ${MAX_RPC_CALLS} total host-tool calls across all concurrent branches. Return partial results and continuation cursors when more work is needed.`,
  parameters: RunScriptParams,
  async execute(params, ctx) {
    const timeoutMs = Math.min(params.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "oc-ptc-"))
    const scriptPath = path.join(tempDir, "script.cts")
    await writeFile(scriptPath, buildWorkerHarness(params.code), "utf8")

    const cfg = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      .catch(() => EffectiveConfig.effective())
      .catch(() => undefined)
    const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, { config: cfg?.sandbox, cwd: Instance.directory })
    const cleanEnv = sanitizeShellEnvironment({}, {
      NODE_NO_WARNINGS: "1",
      ...(process.versions.bun ? { BUN_BE_BUN: "1" } : {}),
    })
    const workerCommand = [process.execPath, ...(process.versions.bun ? ["--no-env-file"] : []), scriptPath]

    let executable = workerCommand[0]!
    let args = workerCommand.slice(1)
    if (sandboxPolicy.mode !== "full-access") {
      const backend = Sandbox.detectBackend()
      if (backend.kernelFilesystemIsolation && backend.executable) {
        const readOnlyPolicy = Sandbox.SandboxPolicySchema.parse({
          ...sandboxPolicy,
          mode: "read-only",
          allowNetwork: false,
          extraWritablePaths: [],
        })
        if (backend.backend === "seatbelt") {
          const profile = Sandbox.buildSeatbeltProfile(readOnlyPolicy)
          executable = backend.executable
          args = ["-p", profile, ...workerCommand]
        } else if (backend.backend === "bubblewrap") {
          executable = backend.executable
          args = Sandbox.buildBubblewrapArgs(readOnlyPolicy, workerCommand)
        }
      }
    }

    let rpcCount = 0
    const logs: string[] = []
    let stderr = ""
    let finalPayload: unknown
    let workerExit: PromiseSettledResult<number> | undefined
    let outputReadFailures: unknown[] = []
    let timedOut = false

    let aborted = false
    try {
      const child = await Process.spawnHost([executable, ...args], {
        cwd: Instance.directory,
        exactEnv: cleanEnv,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        ownership: "process-group",
      })

      let stdinClosed = false
      let writeQueue: Promise<void> = Promise.resolve()
      const writeRpc = (payload: Record<string, unknown>) => {
        if (stdinClosed || !child.stdin) return
        const bytes = Buffer.from(JSON.stringify(payload) + "\n", "utf8")
        writeQueue = writeQueue
          .then(() => (stdinClosed ? undefined : child.stdin!.write(bytes)))
          .catch(() => {
            stdinClosed = true
          })
      }

      const onAbort = () => {
        aborted = true
        stdinClosed = true
        void child.terminate().catch(() => undefined)
      }
      ctx.abort.addEventListener("abort", onAbort, { once: true })
      if (ctx.abort.aborted) onAbort()

      const timer = setTimeout(() => {
        timedOut = true
        stdinClosed = true
        void child.terminate().catch(() => undefined)
      }, timeoutMs)

      const pendingRpcs = new Set<Promise<void>>()
      const handleLine = (line: string) => {
        if (line.startsWith(RPC_PREFIX)) {
          let req: { id: number; tool: string; args: unknown }
          try {
            req = JSON.parse(line.slice(RPC_PREFIX.length))
          } catch {
            return
          }
          rpcCount += 1
          if (rpcCount > MAX_RPC_CALLS) {
            writeRpc({ id: req.id, error: `PTC exceeded max tool RPC calls (${MAX_RPC_CALLS})` })
            return
          }
          if (!(req.tool in PTC_ALLOWED_TOOLS)) {
            writeRpc({ id: req.id, error: `Tool '${req.tool}' is not permitted inside run_script` })
            return
          }
          const call = invokeBridgedTool(req.tool as PtcToolName, req.args, ctx, rpcCount)
            .then((res) => {
              writeRpc({ id: req.id, result: res })
            })
            .catch((error) => {
              writeRpc({
                id: req.id,
                error: error instanceof Error ? error.message : String(error),
              })
            })
            .finally(() => {
              pendingRpcs.delete(call)
            })
          pendingRpcs.add(call)
          return
        }
        if (line.startsWith(RESULT_PREFIX)) {
          try {
            finalPayload = JSON.parse(line.slice(RESULT_PREFIX.length))
          } catch {}
          return
        }
        logs.push(line)
      }

      const drainStdout = async () => {
        if (!child.stdout) return
        const decoder = new TextDecoder()
        let stdoutBuf = ""
        for await (const chunk of child.stdout) {
          stdoutBuf += decoder.decode(chunk, { stream: true })
          let nl = stdoutBuf.indexOf("\n")
          while (nl !== -1) {
            const line = stdoutBuf.slice(0, nl).replace(/\r$/, "")
            stdoutBuf = stdoutBuf.slice(nl + 1)
            handleLine(line)
            nl = stdoutBuf.indexOf("\n")
          }
        }
        stdoutBuf += decoder.decode()
        if (stdoutBuf.trim()) handleLine(stdoutBuf.trim())
      }

      const drainStderr = async () => {
        if (!child.stderr) return
        const decoder = new TextDecoder()
        for await (const chunk of child.stderr) stderr += decoder.decode(chunk, { stream: true })
        stderr += decoder.decode()
      }

      try {
        const outcomes = await Promise.allSettled([child.exited, drainStdout(), drainStderr()] as const)
        workerExit = outcomes[0]
        outputReadFailures = outcomes.slice(1).flatMap((outcome) => outcome.status === "rejected" ? [outcome.reason] : [])
        stdinClosed = true
        await Promise.allSettled([...pendingRpcs, writeQueue])
      } finally {
        clearTimeout(timer)
        ctx.abort.removeEventListener("abort", onAbort)
        await child.stdin?.close().catch(() => undefined)
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }

    const stdoutSection = logs.length ? `Stdout:\n${logs.join("\n")}` : undefined
    const stderrSection = stderr.trim() ? `Stderr:\n${stderr.trim()}` : undefined
    const diagnostic = (message: string) => [message, stdoutSection, stderrSection].filter(Boolean).join("\n\n")
    const workerError = (reason: z.infer<typeof WorkerFailureReason>, exitCode: number | null, message: string) =>
      new RunScriptWorkerError({ reason, exitCode, message: diagnostic(message) })

    if (aborted) throw new Error(diagnostic("PTC script aborted"))
    if (timedOut) throw new Error(diagnostic(`PTC run_script timed out after ${timeoutMs}ms (tool RPC calls: ${rpcCount})`))
    if (!workerExit || workerExit.status === "rejected") {
      const detail = workerExit?.status === "rejected" ? String(workerExit.reason) : "Exit was not observed"
      throw workerError("worker_exit", null, `PTC worker exit could not be observed: ${detail}`)
    }
    const exitCode = workerExit.value
    if (outputReadFailures.length) {
      throw workerError("output_read", exitCode, `PTC worker output could not be read: ${outputReadFailures.map(String).join("; ")}`)
    }
    const frame = WorkerResult.safeParse(finalPayload)
    if (!frame.success) throw workerError(exitCode === 0 ? "worker_result" : "worker_exit", exitCode,
      `PTC worker exited with code ${exitCode} without a valid result frame`)
    if (!frame.data.ok) throw new Error(diagnostic(`PTC run_script failed: ${frame.data.error}`))
    if (exitCode !== 0) throw workerError("worker_exit", exitCode, `PTC worker exited with code ${exitCode} after a success frame`)

    const sections: string[] = []
    if (stdoutSection) sections.push(stdoutSection)
    if (frame.data.value !== null) {
      const rendered =
        typeof frame.data.value === "string" ? frame.data.value : JSON.stringify(frame.data.value, null, 2)
      sections.push(`Result:\n${rendered}`)
    }
    if (stderrSection) sections.push(stderrSection)
    if (sections.length === 0) {
      sections.push("(script completed with no output)")
    }
    const output = sections.join("\n\n")
    return {
      title: params.description ?? `PTC script (${rpcCount} tool calls)`,
      output,
      metadata: {
        rpcCalls: rpcCount,
        hasResult: true,
      },
    }
  },
})
