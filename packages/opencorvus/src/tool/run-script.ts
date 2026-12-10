import { spawn } from "node:child_process"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import z from "zod"
import { EffectiveConfig } from "@/config/effective"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Sandbox } from "@/sandbox"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { Tool } from "./tool"
import { ReadTool } from "./read"
import { GlobTool } from "./glob"
import { SearchCodeTool } from "./grep"
import { ListTool } from "./ls"
import { CodeIntelTool } from "./code-intel"

const DEFAULT_TIMEOUT_MS = 30_000
const MAX_TIMEOUT_MS = 120_000
const MAX_RPC_CALLS = 100
const MAX_OUTPUT_CHARS = 48_000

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

(async () => {
  try {
    const fn = async (tools) => {
${userCode}
    };
    const value = await fn(tools);
    process.stdout.write(${JSON.stringify(RESULT_PREFIX)} + JSON.stringify({ ok: true, value: value === undefined ? null : value }) + "\\n");
    process.exit(0);
  } catch (err) {
    const message = err instanceof Error ? (err.stack || err.message) : String(err);
    process.stdout.write(${JSON.stringify(RESULT_PREFIX)} + JSON.stringify({ ok: false, error: message }) + "\\n");
    process.exit(1);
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
    "Programmatic Tool Calling (PTC) runner: execute an async JS/TS script in an isolated child process that orchestrates batch calls to host read-only tools (`tools.read`, `tools.glob`, `tools.search_code`, `tools.list`, `tools.code_intel`), filtering and aggregating results before returning one compact summary.",
  parameters: RunScriptParams,
  async execute(params, ctx) {
    const timeoutMs = Math.min(params.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "oc-ptc-"))
    const scriptPath = path.join(tempDir, "script.cjs")
    await writeFile(scriptPath, buildWorkerHarness(params.code), "utf8")

    const cfg = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      .catch(() => EffectiveConfig.effective())
      .catch(() => undefined)
    const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, { config: cfg?.sandbox, cwd: Instance.directory })
    const cleanEnv = sanitizeShellEnvironment({}, { NODE_NO_WARNINGS: "1" })

    let executable = process.execPath
    let args: string[] = [scriptPath]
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
          args = ["-p", profile, process.execPath, scriptPath]
        } else if (backend.backend === "bubblewrap") {
          executable = backend.executable
          args = Sandbox.buildBubblewrapArgs(readOnlyPolicy, [process.execPath, scriptPath])
        }
      }
    }

    let rpcCount = 0
    const logs: string[] = []
    let stderr = ""
    let finalPayload: { ok: boolean; value?: unknown; error?: string } | undefined
    let timedOut = false

    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawn(executable, args, {
          cwd: Instance.directory,
          env: cleanEnv,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
        })
        child.stdin.on("error", () => {})
        child.stdout.on("error", () => {})
        child.stderr.on("error", () => {})

        let settled = false
        let stdoutBuf = ""
        const finish = (err?: Error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          ctx.abort.removeEventListener("abort", onAbort)
          if (err) reject(err)
          else resolve()
        }

        const killChild = () => {
          try {
            if (process.platform === "win32" && child.pid) {
              spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" })
            } else {
              child.kill("SIGKILL")
            }
          } catch {}
        }

        const onAbort = () => {
          killChild()
          finish(new Error("PTC script aborted"))
        }
        ctx.abort.addEventListener("abort", onAbort, { once: true })

        const timer = setTimeout(() => {
          timedOut = true
          killChild()
          finish()
        }, timeoutMs)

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
              child.stdin.write(JSON.stringify({ id: req.id, error: `PTC exceeded max tool RPC calls (${MAX_RPC_CALLS})` }) + "\n")
              return
            }
            if (!(req.tool in PTC_ALLOWED_TOOLS)) {
              child.stdin.write(JSON.stringify({ id: req.id, error: `Tool '${req.tool}' is not permitted inside run_script` }) + "\n")
              return
            }
            void invokeBridgedTool(req.tool as PtcToolName, req.args, ctx, rpcCount)
              .then((res) => {
                if (!child.killed && child.stdin.writable) {
                  child.stdin.write(JSON.stringify({ id: req.id, result: res }) + "\n")
                }
              })
              .catch((error) => {
                if (!child.killed && child.stdin.writable) {
                  child.stdin.write(
                    JSON.stringify({
                      id: req.id,
                      error: error instanceof Error ? error.message : String(error),
                    }) + "\n",
                  )
                }
              })
            return
          }
          if (line.startsWith(RESULT_PREFIX)) {
            try {
              finalPayload = JSON.parse(line.slice(RESULT_PREFIX.length))
            } catch {}
            return
          }
          if (logs.join("\n").length < MAX_OUTPUT_CHARS) {
            logs.push(line)
          }
        }

        child.stdout.on("data", (chunk: Buffer) => {
          stdoutBuf += chunk.toString("utf8")
          let nl = stdoutBuf.indexOf("\n")
          while (nl !== -1) {
            const line = stdoutBuf.slice(0, nl).replace(/\r$/, "")
            stdoutBuf = stdoutBuf.slice(nl + 1)
            handleLine(line)
            nl = stdoutBuf.indexOf("\n")
          }
        })
        child.stderr.on("data", (chunk: Buffer) => {
          if (stderr.length < MAX_OUTPUT_CHARS) {
            stderr += chunk.toString("utf8").slice(0, MAX_OUTPUT_CHARS - stderr.length)
          }
        })
        child.on("error", (err) => finish(err))
        child.on("close", () => {
          if (stdoutBuf.trim()) handleLine(stdoutBuf.trim())
          finish()
        })
      })
    } finally {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
    }

    if (timedOut) {
      throw new Error(`PTC run_script timed out after ${timeoutMs}ms (tool RPC calls: ${rpcCount})`)
    }
    if (finalPayload && !finalPayload.ok) {
      throw new Error(`PTC run_script failed: ${finalPayload.error ?? "unknown error"}`)
    }

    const sections: string[] = []
    if (logs.length > 0) {
      sections.push(`Stdout:\n${logs.join("\n")}`)
    }
    if (finalPayload?.ok && finalPayload.value !== null && finalPayload.value !== undefined) {
      const rendered =
        typeof finalPayload.value === "string" ? finalPayload.value : JSON.stringify(finalPayload.value, null, 2)
      sections.push(`Result:\n${rendered}`)
    }
    if (stderr.trim()) {
      sections.push(`Stderr:\n${stderr.trim()}`)
    }
    if (sections.length === 0) {
      sections.push("(script completed with no output)")
    }
    const output = sections.join("\n\n").slice(0, MAX_OUTPUT_CHARS)
    return {
      title: params.description ?? `PTC script (${rpcCount} tool calls)`,
      output,
      metadata: {
        rpcCalls: rpcCount,
        hasResult: finalPayload?.ok === true,
      },
    }
  },
})
