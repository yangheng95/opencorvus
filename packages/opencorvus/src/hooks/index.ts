import { spawn } from "node:child_process"
import { readFile, stat } from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { Global } from "@/global"
import { ProviderError } from "@/provider/error"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { Log } from "@/util/log"

const log = Log.create({ service: "declarative-hooks" })

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_TIMEOUT_MS = 120_000
const MAX_CAPTURE_BYTES = 16 * 1024
const MAX_OUTPUT_PREVIEW_CHARS = 4_000

export const DeclarativeHookEventSchema = z.enum([
  "PreToolUse",
  "PostToolUse",
  "PreCompact",
  "Stop",
  "SubagentStop",
  "Notification",
])
export type DeclarativeHookEvent = z.infer<typeof DeclarativeHookEventSchema>

export const DeclarativeHookEntrySchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    matcher: z
      .string()
      .min(1)
      .max(256)
      .optional()
      .describe("Optional tool matcher: exact name, pipe-separated names ('edit|write'), glob ('mcp_*'), or /regex/."),
    command: z.string().min(1).describe("Shell command to execute; receives redacted event JSON on stdin."),
    timeout_ms: z.number().int().min(100).max(MAX_TIMEOUT_MS).optional(),
    cwd: z.string().min(1).optional(),
    env: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().optional(),
    fail_closed: z
      .boolean()
      .optional()
      .describe("When true, unexpected non-zero exit codes or timeouts also block execution."),
  })
  .strict()

export type DeclarativeHookEntry = z.infer<typeof DeclarativeHookEntrySchema>

export const DeclarativeHooksFileSchema = z
  .object({
    hooks: z.partialRecord(DeclarativeHookEventSchema, z.array(DeclarativeHookEntrySchema)).default({}),
  })
  .strict()

export type DeclarativeHooksConfig = z.infer<typeof DeclarativeHooksFileSchema>

export class DeclarativeHookBlockedError extends Error {
  readonly code = "DECLARATIVE_HOOK_BLOCKED"
  constructor(
    public readonly event: DeclarativeHookEvent,
    public readonly hookName: string,
    public readonly reason: string,
  ) {
    super(`Declarative hook ${hookName} blocked ${event}: ${reason}`)
    this.name = "DeclarativeHookBlockedError"
  }
}

type CachedFile = {
  mtimeMs: number
  config: DeclarativeHooksConfig
}

const fileCache = new Map<string, CachedFile | null>()

async function readHooksFile(filePath: string): Promise<DeclarativeHooksConfig | undefined> {
  let info: { mtimeMs: number }
  try {
    info = await stat(filePath)
  } catch {
    fileCache.set(filePath, null)
    return undefined
  }
  const cached = fileCache.get(filePath)
  if (cached && cached.mtimeMs === info.mtimeMs) return cached.config
  try {
    const raw = await readFile(filePath, "utf8")
    const parsed = DeclarativeHooksFileSchema.parse(JSON.parse(raw))
    fileCache.set(filePath, { mtimeMs: info.mtimeMs, config: parsed })
    return parsed
  } catch (error) {
    log.warn("failed to parse declarative hooks file", {
      filePath,
      error: error instanceof Error ? error.message : String(error),
    })
    return undefined
  }
}

export function matchesTool(matcher: string | undefined, toolName: string | undefined): boolean {
  if (!matcher || matcher === "*") return true
  if (!toolName) return false
  const trimmed = matcher.trim()
  if (!trimmed || trimmed === "*") return true
  if (trimmed.startsWith("/") && trimmed.endsWith("/") && trimmed.length >= 2) {
    try {
      return new RegExp(trimmed.slice(1, -1)).test(toolName)
    } catch {
      return false
    }
  }
  const parts = trimmed
    .split("|")
    .map((item) => item.trim())
    .filter(Boolean)
  return parts.some((pattern) => {
    if (pattern === "*") return true
    if (!pattern.includes("*")) return pattern === toolName
    const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")
    return new RegExp(`^${escaped}$`).test(toolName)
  })
}

export async function loadHooksForDirectory(
  projectDir?: string,
  event?: DeclarativeHookEvent,
): Promise<Array<{ source: string; entry: DeclarativeHookEntry }>> {
  const candidates: string[] = [path.join(Global.Path.config, "hooks.json")]
  if (projectDir) {
    candidates.push(path.join(projectDir, ".opencorvus", "hooks.json"))
  }
  const resolved: Array<{ source: string; entry: DeclarativeHookEntry }> = []
  for (const filePath of candidates) {
    const config = await readHooksFile(filePath)
    if (!config) continue
    const events: DeclarativeHookEvent[] = event
      ? [event]
      : ["PreToolUse", "PostToolUse", "PreCompact", "Stop", "SubagentStop", "Notification"]
    for (const ev of events) {
      for (const entry of config.hooks[ev] ?? []) {
        if (entry.enabled === false) continue
        resolved.push({ source: filePath, entry })
      }
    }
  }
  return resolved
}

export type HookExecutionResult = {
  exitCode: number | null
  timedOut: boolean
  stdout: string
  stderr: string
}

export async function executeHookCommand(input: {
  entry: DeclarativeHookEntry
  event: DeclarativeHookEvent
  payload: Record<string, unknown>
  projectDir?: string
  sessionID?: string
}): Promise<HookExecutionResult> {
  const timeoutMs = Math.min(input.entry.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
  const cwd = input.entry.cwd
    ? path.isAbsolute(input.entry.cwd)
      ? input.entry.cwd
      : path.resolve(input.projectDir ?? process.cwd(), input.entry.cwd)
    : (input.projectDir ?? process.cwd())
  const env = sanitizeShellEnvironment(process.env, input.entry.env ?? {}, {
    OPENCORVUS_HOOK_EVENT: input.event,
    ...(input.projectDir ? { OPENCORVUS_PROJECT_DIR: input.projectDir } : {}),
    ...(input.sessionID ? { OPENCORVUS_SESSION_ID: input.sessionID } : {}),
  })

  return new Promise<HookExecutionResult>((resolve) => {
    let stdout = ""
    let stderr = ""
    let timedOut = false
    let settled = false

    const child = spawn(input.entry.command, {
      cwd,
      env,
      shell: true,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    })

    const finish = (exitCode: number | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ exitCode, timedOut, stdout: stdout.trim(), stderr: stderr.trim() })
    }

    const timer = setTimeout(() => {
      timedOut = true
      try {
        if (process.platform === "win32" && child.pid) {
          spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" })
        } else {
          child.kill("SIGKILL")
        }
      } catch {}
      finish(null)
    }, timeoutMs)

    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_CAPTURE_BYTES) {
        stdout += chunk.toString("utf8").slice(0, MAX_CAPTURE_BYTES - stdout.length)
      }
    })
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_CAPTURE_BYTES) {
        stderr += chunk.toString("utf8").slice(0, MAX_CAPTURE_BYTES - stderr.length)
      }
    })
    child.on("error", (err) => {
      stderr = stderr || err.message
      finish(1)
    })
    child.on("close", (code) => {
      finish(code)
    })

    try {
      const redacted = ProviderError.redactSensitiveProviderValue(input.payload)
      child.stdin?.end(JSON.stringify(redacted))
    } catch {
      try {
        child.stdin?.end()
      } catch {}
    }
  })
}

function parseJsonHookDecision(stdout: string): { decision?: string; reason?: string; feedback?: string } | undefined {
  if (!stdout.startsWith("{")) return undefined
  try {
    const parsed = JSON.parse(stdout)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    return {
      decision: typeof record.decision === "string" ? record.decision : undefined,
      reason: typeof record.reason === "string" ? record.reason : undefined,
      feedback: typeof record.feedback === "string" ? record.feedback : undefined,
    }
  } catch {
    return undefined
  }
}

const PLUGIN_EVENT_MAP: Record<string, DeclarativeHookEvent> = {
  "tool.execute.before": "PreToolUse",
  "tool.execute.after": "PostToolUse",
  "experimental.session.compacting": "PreCompact",
  "experimental.text.complete": "Stop",
  "subagent.stop": "SubagentStop",
  notification: "Notification",
}

export async function dispatchPluginLifecycle(input: {
  name: string
  projectDir?: string
  input: unknown
  output: unknown
}): Promise<void> {
  const event = PLUGIN_EVENT_MAP[input.name]
  if (!event) return

  const hooks = await loadHooksForDirectory(input.projectDir, event)
  if (hooks.length === 0) return

  const meta =
    input.input && typeof input.input === "object" && !Array.isArray(input.input)
      ? (input.input as Record<string, unknown>)
      : {}
  const out =
    input.output && typeof input.output === "object" && !Array.isArray(input.output)
      ? (input.output as Record<string, unknown>)
      : {}

  const toolName = typeof meta.tool === "string" ? meta.tool : undefined
  const sessionID = typeof meta.sessionID === "string" ? meta.sessionID : undefined
  const callID = typeof meta.callID === "string" ? meta.callID : undefined

  for (const { source, entry } of hooks) {
    if ((event === "PreToolUse" || event === "PostToolUse") && !matchesTool(entry.matcher, toolName)) {
      continue
    }
    const hookName = entry.name ?? `${event}(${entry.matcher ?? "*"})`
    const payload: Record<string, unknown> = {
      event,
      project_dir: input.projectDir,
      session_id: sessionID,
      ...(toolName ? { tool: toolName } : {}),
      ...(callID ? { call_id: callID } : {}),
      ...(event === "PreToolUse" && "args" in out ? { args: out.args } : {}),
      ...(event === "PostToolUse" && "args" in meta ? { args: meta.args } : {}),
      ...(event === "PostToolUse" && typeof out.output === "string"
        ? { output_preview: out.output.slice(0, MAX_OUTPUT_PREVIEW_CHARS) }
        : {}),
      ...(event === "Stop" && typeof out.text === "string"
        ? { text_preview: out.text.slice(0, MAX_OUTPUT_PREVIEW_CHARS) }
        : {}),
    }

    const result = await executeHookCommand({
      entry,
      event,
      payload,
      projectDir: input.projectDir,
      sessionID,
    })

    if (result.timedOut) {
      log.warn("declarative hook timed out", { event, hookName, source, timeoutMs: entry.timeout_ms ?? DEFAULT_TIMEOUT_MS })
      if (entry.fail_closed) {
        throw new DeclarativeHookBlockedError(event, hookName, `Hook timed out after ${entry.timeout_ms ?? DEFAULT_TIMEOUT_MS}ms`)
      }
      continue
    }

    if (result.exitCode === 2) {
      const reason = result.stderr || result.stdout || "Blocked by declarative hook (exit code 2)"
      throw new DeclarativeHookBlockedError(event, hookName, reason)
    }

    if (result.exitCode !== 0) {
      log.warn("declarative hook exited non-zero", {
        event,
        hookName,
        source,
        exitCode: result.exitCode,
        stderr: result.stderr.slice(0, 500),
      })
      if (entry.fail_closed) {
        throw new DeclarativeHookBlockedError(
          event,
          hookName,
          result.stderr || result.stdout || `Hook exited with code ${result.exitCode}`,
        )
      }
      continue
    }

    const parsed = parseJsonHookDecision(result.stdout)
    if (parsed?.decision === "block") {
      throw new DeclarativeHookBlockedError(event, hookName, parsed.reason ?? "Blocked by declarative hook JSON decision")
    }

    const feedback = parsed?.feedback ?? (parsed ? undefined : result.stdout)
    if (!feedback) continue

    if (event === "PostToolUse" && typeof out.output === "string") {
      out.output = `${out.output}\n\n<hook-feedback hook="${hookName}">\n${feedback}\n</hook-feedback>`
    } else if (event === "PreCompact" && Array.isArray(out.context)) {
      ;(out.context as string[]).push(`<hook-feedback hook="${hookName}">\n${feedback}\n</hook-feedback>`)
    }
  }
}

export const DeclarativeHooks = {
  DeclarativeHookEventSchema,
  DeclarativeHookEntrySchema,
  DeclarativeHooksFileSchema,
  DeclarativeHookBlockedError,
  matchesTool,
  loadHooksForDirectory,
  executeHookCommand,
  dispatchPluginLifecycle,
  clearCache: () => fileCache.clear(),
}
