import { lookup as dnsLookup } from "node:dns/promises"
import net from "node:net"
import path from "node:path"
import { readHookEntries, ALL_DECLARATIVE_HOOK_EVENTS, MAX_TIMEOUT_MS, DeclarativeHookEventSchema, DeclarativeHookEntrySchema, DeclarativeHooksFileSchema, TOOL_MATCHED_EVENTS, matchesTool, type DeclarativeHookEntry, type DeclarativeHookEvent, type DeclarativeHooksConfig } from "./matcher"
import { Flag } from "@/flag/flag"
import { Global } from "@/global"
import { ProviderError } from "@/provider/error"
import {
  RuntimeExecutionAdmissionClosedError,
  RuntimeExecutionSettlement,
} from "@/runtime/execution-settlement"
import { Sandbox,resolveCanonicalPathSync } from "@/sandbox"
import { isPrivateOrLoopbackHost, normalizeHostname } from "@/sandbox/network-proxy"
import { sanitizeShellEnvironment } from "@/shell/environment"
import { Filesystem } from "@/util/filesystem"
import { escapeHtml } from "@/util/html"
import { Log } from "@/util/log"
import { safeStringify } from "@/util/log-safety"
import { Process } from "@/util/process"
import { sliceUtf16 } from "@/util/utf8"
import { isHttpWebpageUrl } from "@/util/web-url"
import { EffectiveGenome } from "@/rsi/effective-genome"
import { resolveGenomeProjectID } from "@/rsi/project-identity"
import { GenomeTreeCache } from "@/rsi/tree-cache"

const log = Log.create({ service: "declarative-hooks" })

const DEFAULT_TIMEOUT_MS = 10_000
const MAX_HTTP_RESPONSE_BYTES = 16 * 1024
const MAX_COMMAND_OUTPUT_CHARS = 16 * 1024
const MAX_OUTPUT_PREVIEW_CHARS = 4_000
const MAX_LOG_PREVIEW_CHARS = 500

export type DeclarativeHookBlockCauseClass = "configuration" | "policy" | "command" | "timeout"

class DeclarativeHookBlockedError extends Error {
  readonly code = "DECLARATIVE_HOOK_BLOCKED"
  constructor(
    public readonly event: DeclarativeHookEvent,
    public readonly hookName: string,
    public readonly reason: string,
    public readonly causeClass: DeclarativeHookBlockCauseClass = "policy",
  ) {
    super(`Declarative hook ${hookName} blocked ${event}: ${reason}`)
    this.name = "DeclarativeHookBlockedError"
  }

  /** Sanitized public HTTP/CLI contract — excludes raw commands, host paths, env, and stderr. */
  toObject() {
    const publicMessage =
      this.causeClass === "configuration"
        ? `Request blocked by invalid hook configuration on ${this.event}.`
        : this.causeClass === "timeout"
          ? `Request blocked because a declarative hook timed out on ${this.event}.`
          : this.causeClass === "command"
            ? `Request blocked because a fail-closed declarative hook failed on ${this.event}.`
            : `Request blocked by a declarative hook on ${this.event}.`
    return {
      name: this.name,
      data: {
        event: this.event,
        causeClass: this.causeClass,
        message: publicMessage,
      },
    }
  }
}

type HookSource =
  | { status: "absent" }
  | { status: "valid"; config: DeclarativeHooksConfig }
  | { status: "failed"; source: string; cause: unknown; config?: DeclarativeHooksConfig }

async function readHooksFile(source: string): Promise<HookSource> {
  try {
    const raw = await Filesystem.readJson<unknown>(source)
    if (raw && typeof raw === "object" && Object.keys(raw).length === 1 && "hooks" in raw &&
        raw.hooks && typeof raw.hooks === "object" && !Array.isArray(raw.hooks)) {
      return parseInlineHooks(raw.hooks as Record<string, unknown>, source)
    }
    return { status: "valid", config: DeclarativeHooksFileSchema.parse(raw) }
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") return { status: "absent" }
    return { status: "failed", source, cause }
  }
}

function parseInlineHooks(hooks: Record<string, unknown> | undefined, source = "config.hooks"): HookSource {
  if (hooks === undefined) return { status: "absent" }
  const errors: string[] = []
  const config = { hooks: readHookEntries(hooks, (event, index) => errors.push(event + "[" + (index ?? "*") + "]")) }
  return errors.length ? { status: "failed", source, cause: errors, config } : { status: "valid", config }
}

function canonicalProjectKey(directory: string): string {
  return Filesystem.normalizeForCompare(resolveCanonicalPathSync(Filesystem.expandHomePrefix(directory, Global.Path.home)))
}

function isProjectTrusted(projectDir: string | undefined, trustedProjects?: readonly string[]): boolean {
  if (!projectDir || !trustedProjects?.length) return false
  const target = canonicalProjectKey(projectDir)
  for (const candidate of trustedProjects) {
    const trimmed = candidate.trim()
    if (!trimmed) continue
    if (canonicalProjectKey(trimmed) === target) return true
  }
  return false
}

export type LoadHooksOptions = {
  projectInlineHooks?: Record<string, unknown>
  trustedProjects?: readonly string[]
  trustProjectHooks?: boolean
  sourceFailures?: readonly string[]
}

export type LoadedHooksResult = {
  entries: Array<{ source: string; entry: DeclarativeHookEntry }>
  skippedUntrustedSources: string[]
  sourceFailures: string[]
}

function collectEnabledEntries(
  source: string,
  config: DeclarativeHooksConfig,
  events: readonly DeclarativeHookEvent[],
): Array<{ source: string; entry: DeclarativeHookEntry }> {
  const out: Array<{ source: string; entry: DeclarativeHookEntry }> = []
  for (const ev of events) {
    for (const entry of config.hooks[ev] ?? []) {
      if (entry.enabled === false) continue
      out.push({ source, entry })
    }
  }
  return out
}

async function loadHooksForDirectory(
  projectDir?: string,
  event?: DeclarativeHookEvent,
  inlineHooks?: Record<string, unknown>,
  options?: LoadHooksOptions,
): Promise<LoadedHooksResult> {
  const events: readonly DeclarativeHookEvent[] = event ? [event] : ALL_DECLARATIVE_HOOK_EVENTS
  const entries: Array<{ source: string; entry: DeclarativeHookEntry }> = []
  const skippedUntrustedSources: string[] = []
  const sourceFailures = [...(options?.sourceFailures ?? [])]
  function resolve(source: HookSource, trusted = true) {
    if (source.status === "valid") return source.config
    if (source.status === "failed") {
      if (trusted) sourceFailures.push(source.source)
      else skippedUntrustedSources.push(source.source)
      log.warn("declarative hook configuration failed", {
        source: source.source, event, trusted, reason: source.cause instanceof Error ? source.cause.name : "invalid",
      })
      return source.config
    }
  }

  const globalFile = path.join(Global.Path.config, "hooks.json")
  const globalFileConfig = resolve(await readHooksFile(globalFile))
  if (globalFileConfig) {
    entries.push(...collectEnabledEntries(globalFile, globalFileConfig, events))
  }

  const parsedGlobalInline = resolve(parseInlineHooks(inlineHooks))
  if (parsedGlobalInline) {
    entries.push(...collectEnabledEntries("config.hooks", parsedGlobalInline, events))
  }

  // Split a single merged deployment before any asynchronous local file reads.
  const genome = EffectiveGenome.resolveHooksJson({
    projectID: projectDir ? resolveGenomeProjectID(projectDir) : undefined,
  })
  entries.push(...collectEnabledEntries("genome:global:hooks/hooks.json", genome.global, events))

  const projectTrusted = options?.trustProjectHooks === true || isProjectTrusted(projectDir, options?.trustedProjects)

  if (projectDir && !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG) {
    const projectFile = path.join(projectDir, ".opencorvus", "hooks.json")
    const projectFileConfig = resolve(await readHooksFile(projectFile), projectTrusted)
    if (projectFileConfig) {
      const matched = collectEnabledEntries(projectFile, projectFileConfig, events)
      if (matched.length > 0) {
        if (projectTrusted) {
          entries.push(...matched)
        } else {
          skippedUntrustedSources.push(projectFile)
          log.warn("skipped untrusted project declarative hooks", {
            event,
            projectDir,
            source: projectFile,
            skippedCount: matched.length,
            hint: "Add this project directory to global config trusted_hook_projects to enable repository-local hooks.",
          })
        }
      }
    }
  }

  const parsedProjectInline = resolve(parseInlineHooks(options?.projectInlineHooks, "project:config.hooks"), projectTrusted)
  if (parsedProjectInline) {
    const matched = collectEnabledEntries("project:config.hooks", parsedProjectInline, events)
    if (matched.length > 0) {
      if (projectTrusted) {
        entries.push(...matched)
      } else {
        skippedUntrustedSources.push("project:config.hooks")
        log.warn("skipped untrusted project inline declarative hooks", {
          event,
          projectDir,
          source: "project:config.hooks",
          skippedCount: matched.length,
          hint: "Add this project directory to global config trusted_hook_projects to enable repository-local hooks.",
        })
      }
    }
  }

  entries.push(...collectEnabledEntries("genome:project:hooks/hooks.json", genome.project, events))

  return { entries, skippedUntrustedSources, sourceFailures }
}

type HookExecutionResult = {
  exitCode: number | null
  timedOut: boolean
  stdout: string
  stderr: string
}

async function captureHookText(source: AsyncIterable<Uint8Array> | null, transport: "http" | "command") {
  if (!source) return ""
  const decoder = new TextDecoder()
  let remaining = transport === "http" ? MAX_HTTP_RESPONSE_BYTES : MAX_COMMAND_OUTPUT_CHARS
  let text = ""
  try {
    for await (const chunk of source) {
      if (!remaining) continue // Drain the command pipe until the child exits.
      if (transport === "http") {
        const bytes = chunk.subarray(0, remaining)
        text += decoder.decode(bytes, { stream: true })
        remaining -= bytes.byteLength
        if (!remaining) break // Returning the response iterator cancels its reader.
      } else {
        const next = decoder.decode(chunk, { stream: true })
        text += sliceUtf16(next, 0, remaining)
        remaining = Math.max(0, remaining - next.length)
      }
    }
    // Only a real end of input can turn pending UTF-8 bytes into a replacement character.
    if (remaining) text += decoder.decode()
  } catch (error) {
    if (transport === "http") throw error
    // A terminated command can close its pipes early. Keep its captured diagnostics.
  }
  return text.trim()
}

type ResolvedHostAddress = Readonly<{ address: string }>

async function executeHttpHook(input: {
  entry: DeclarativeHookEntry
  event: DeclarativeHookEvent
  payload: Record<string, unknown>
  lookup?: (hostname: string) => Promise<readonly ResolvedHostAddress[]>
  signal?: AbortSignal
}): Promise<HookExecutionResult> {
  const timeoutMs = Math.min(input.entry.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
  const url = input.entry.url
  if (!url || !isHttpWebpageUrl(url)) {
    return {
      exitCode: 1,
      timedOut: false,
      stdout: "",
      stderr: "Invalid HTTP hook URL: must use an http: or https: URL with a host",
    }
  }
  if (input.signal?.aborted) {
    return { exitCode: null, timedOut: false, stdout: "", stderr: "HTTP hook aborted" }
  }
  const parsedUrl = new URL(url)
  const allowPrivate = input.entry.allow_private_network === true
  const controller = new AbortController()
  let timedOutByTimer = false
  const onExternalAbort = () => controller.abort(input.signal?.reason)
  input.signal?.addEventListener("abort", onExternalAbort, { once: true })
  const timer = setTimeout(() => {
    timedOutByTimer = true
    controller.abort()
  }, timeoutMs)
  timer.unref?.()
  try {
    if (!allowPrivate) {
      const normalizedHost = normalizeHostname(parsedUrl.hostname)
      if (isPrivateOrLoopbackHost(normalizedHost)) {
        return {
          exitCode: 1,
          timedOut: false,
          stdout: "",
          stderr: `Blocked HTTP hook target: private or loopback host '${parsedUrl.hostname}' is denied by default (set allow_private_network: true to allow)`,
        }
      }
      if (net.isIP(normalizedHost) === 0) {
        const lookupFn =
          input.lookup ??
          (async (hostname: string): Promise<readonly ResolvedHostAddress[]> => {
            const addresses = await dnsLookup(hostname, { all: true })
            return addresses.map((item) => ({ address: item.address }))
          })
        let resolved: readonly ResolvedHostAddress[]
        try {
          resolved = await new Promise<readonly ResolvedHostAddress[]>((resolve, reject) => {
            if (controller.signal.aborted) {
              reject(new Error(timedOutByTimer ? `HTTP hook DNS lookup timed out after ${timeoutMs}ms` : "HTTP hook aborted"))
              return
            }
            const onAbort = () =>
              reject(new Error(timedOutByTimer ? `HTTP hook DNS lookup timed out after ${timeoutMs}ms` : "HTTP hook aborted"))
            controller.signal.addEventListener("abort", onAbort, { once: true })
            lookupFn(normalizedHost).then(
              (result) => {
                controller.signal.removeEventListener("abort", onAbort)
                resolve(result)
              },
              (error) => {
                controller.signal.removeEventListener("abort", onAbort)
                reject(error)
              },
            )
          })
        } catch (error) {
          if (timedOutByTimer || input.signal?.aborted) {
            return {
              exitCode: null,
              timedOut: timedOutByTimer,
              stdout: "",
              stderr: error instanceof Error ? error.message : String(error),
            }
          }
          return {
            exitCode: 1,
            timedOut: false,
            stdout: "",
            stderr: `HTTP hook DNS lookup failed for '${parsedUrl.hostname}': ${error instanceof Error ? error.message : String(error)}`,
          }
        }
        if (resolved.length === 0) {
          return {
            exitCode: 1,
            timedOut: false,
            stdout: "",
            stderr: `HTTP hook DNS lookup returned no addresses for '${parsedUrl.hostname}'`,
          }
        }
        for (const candidate of resolved) {
          if (isPrivateOrLoopbackHost(candidate.address)) {
            return {
              exitCode: 1,
              timedOut: false,
              stdout: "",
              stderr: `Blocked HTTP hook target: host '${parsedUrl.hostname}' resolved to private or loopback address '${candidate.address}' (set allow_private_network: true to allow)`,
            }
          }
        }
      }
    }
    const redacted = ProviderError.redactSensitiveProviderValue(input.payload)
    const headers = new Headers()
    for (const [key, value] of Object.entries(input.entry.headers ?? {})) {
      headers.set(key, value)
    }
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json")
    }
    headers.set("x-opencorvus-hook-event", input.event)
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: safeStringify(redacted),
      signal: controller.signal,
      redirect: allowPrivate ? "follow" : "error",
    })
    const text = await captureHookText(response.body, "http")
    if (response.status === 403 || response.status === 422) {
      return { exitCode: 2, timedOut: false, stdout: text, stderr: text || `HTTP ${response.status}` }
    }
    if (!response.ok) {
      return { exitCode: 1, timedOut: false, stdout: text, stderr: `HTTP ${response.status}: ${text}` }
    }
    return { exitCode: 0, timedOut: false, stdout: text, stderr: "" }
  } catch (error) {
    return {
      exitCode: timedOutByTimer || input.signal?.aborted ? null : 1,
      timedOut: timedOutByTimer,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    }
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", onExternalAbort)
  }
}

async function executeHookCommand(input: {
  entry: DeclarativeHookEntry
  event: DeclarativeHookEvent
  payload: Record<string, unknown>
  projectDir?: string
  sessionID?: string
  signal?: AbortSignal
}): Promise<HookExecutionResult> {
  const kind = input.entry.type ?? (input.entry.url && !input.entry.command ? "http" : "command")
  if (kind === "http") {
    if(Sandbox.replayRoot())throw new Error("sandbox_unavailable")
    return executeHttpHook({ entry: input.entry, event: input.event, payload: input.payload, signal: input.signal })
  }
  if (input.signal?.aborted) {
    return { exitCode: null, timedOut: false, stdout: "", stderr: "Command hook aborted" }
  }

  const timeoutMs = Math.min(input.entry.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS)
  const rawCwd = input.entry.cwd
    ? Filesystem.windowsPath(Filesystem.expandHomePrefix(input.entry.cwd, Global.Path.home))
    : undefined
  const cwd = rawCwd
    ? path.isAbsolute(rawCwd)
      ? path.resolve(rawCwd)
      : path.resolve(input.projectDir ?? process.cwd(), rawCwd)
    : (input.projectDir ?? process.cwd())
  const env = sanitizeShellEnvironment(process.env, input.entry.env ?? {}, {
    OPENCORVUS_HOOK_EVENT: input.event,
    ...(input.projectDir ? { OPENCORVUS_PROJECT_DIR: input.projectDir } : {}),
    ...(input.sessionID ? { OPENCORVUS_SESSION_ID: input.sessionID } : {}),
  })

  const { Shell } = await import("@/shell/shell")
  const shell = Shell.acceptable()
  const isCmd = process.platform === "win32" && path.win32.basename(shell).toLowerCase() === "cmd.exe"
  const root=Sandbox.replayRoot()
  const wrapped=root?Sandbox.wrapShellCommand({policy:Sandbox.replayPolicy(root),shell,command:input.entry.command!}):undefined
  const argv = wrapped?[wrapped.executable,...wrapped.args]:isCmd ? [shell, "/d", "/c", input.entry.command!] : [shell, "-c", input.entry.command!]

  let exitError = ""
  let timedOut = false

  const redacted = ProviderError.redactSensitiveProviderValue(input.payload)
  const payloadBytes = Buffer.from(safeStringify(redacted), "utf8")

  let child: Process.Child
  try {
    child = await Process.spawnHost(argv, {
      cwd:root??cwd,
      exactEnv: root?{PATH:"/usr/bin:/bin"}:env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      ownership: "process-group",
    })
  } catch (error) {
    return {
      exitCode: 1,
      timedOut: false,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    }
  }

  let settled = false
  const onExternalAbort = () => {
    void child.terminate().catch(() => undefined)
  }
  if (input.signal?.aborted) {
    onExternalAbort()
  } else {
    input.signal?.addEventListener("abort", onExternalAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    void child.terminate().catch(() => undefined)
  }, timeoutMs)
  timer.unref?.()

  try {
    // Hook scripts may exit immediately without reading stdin (e.g. fast deny exit 2);
    // ignore benign broken-pipe errors while writing the event payload.
    const writeStdin = child.stdin
      ? child.stdin
          .write(payloadBytes)
          .then(() => child.stdin?.close())
          .catch(() => undefined)
      : Promise.resolve()

    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited.catch((error) => {
        exitError = error instanceof Error ? error.message : String(error)
        return 1
      }),
      captureHookText(child.stdout, "command"),
      captureHookText(child.stderr, "command"),
      writeStdin,
    ])
    settled = true
    return {
      exitCode: timedOut || input.signal?.aborted ? null : exitCode,
      timedOut,
      stdout,
      stderr: stderr || exitError,
    }
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", onExternalAbort)
    if (!settled) {
      await child.terminate().catch(() => undefined)
    }
  }
}

interface ParsedJsonHookDecision {
  decision?: string
  reason?: string
  feedback?: string
  updatedInput?: Record<string, unknown>
}

export interface StopHookControlOutput {
  blocked: boolean
  hookName?: string
  reason?: string
}

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"])

function sanitizeUpdatedInput(raw: unknown): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const safe: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (UNSAFE_OBJECT_KEYS.has(key)) continue
    safe[key] = value
  }
  return safe
}

function parseJsonHookDecision(stdout: string): ParsedJsonHookDecision | undefined {
  if (!stdout.startsWith("{")) return undefined
  try {
    const parsed = JSON.parse(stdout)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined
    const record = parsed as Record<string, unknown>
    const specific =
      record.hookSpecificOutput &&
      typeof record.hookSpecificOutput === "object" &&
      !Array.isArray(record.hookSpecificOutput)
        ? (record.hookSpecificOutput as Record<string, unknown>)
        : undefined
    const updatedInput = sanitizeUpdatedInput(record.updatedInput ?? specific?.updatedInput)
    const decision =
      typeof record.decision === "string"
        ? record.decision
        : typeof specific?.decision === "string"
          ? specific.decision
          : undefined
    const additionalContext =
      typeof specific?.additionalContext === "string"
        ? specific.additionalContext
        : typeof record.additionalContext === "string"
          ? record.additionalContext
          : typeof record.systemMessage === "string"
            ? record.systemMessage
            : undefined
    const reason =
      typeof record.reason === "string"
        ? record.reason
        : typeof specific?.reason === "string"
          ? specific.reason
          : additionalContext
    const feedback = typeof record.feedback === "string" ? record.feedback : additionalContext
    return {
      decision,
      reason,
      feedback,
      updatedInput,
    }
  } catch {
    return undefined
  }
}

const PLUGIN_EVENT_MAP: Record<string, DeclarativeHookEvent> = {
  "session.start": "SessionStart",
  "session.end": "SessionEnd",
  "session.stop": "Stop",
  "chat.message": "UserPromptSubmit",
  "tool.execute.before": "PreToolUse",
  "tool.execute.after": "PostToolUse",
  "tool.execute.failure": "PostToolUseFailure",
  "permission.request": "PermissionRequest",
  "experimental.session.compacting": "PreCompact",
  "subagent.stop": "SubagentStop",
  notification: "Notification",
}

// Only pre-execution / gate lifecycle events can reject an action cleanly.
// Post-execution observation hooks run after side effects have already occurred,
// so exit code 2 / deny decisions are recorded as visible feedback instead of
// erasing completed tool outcomes.
const BLOCKABLE_HOOK_EVENTS = new Set<DeclarativeHookEvent>([
  "PreToolUse",
  "UserPromptSubmit",
  "PermissionRequest",
  "Stop",
  "PreCompact",
])

export interface HookDispatchResult {
  feedback: string[]
  updatedInput?: Record<string, unknown>
  skippedUntrustedSources?: string[]
}

export interface DeclarativeHookDispatchInput {
  name: string
  projectDir?: string
  inlineHooks?: Record<string, unknown>
  projectInlineHooks?: Record<string, unknown>
  trustedProjects?: readonly string[]
  trustProjectHooks?: boolean
  sourceFailures?: readonly string[]
  input: unknown
  output: unknown
}

function promptPreview(parts: unknown) {
  if (!Array.isArray(parts)) return
  let text = ""
  let separator = ""
  for (const part of parts) {
    if (part?.type !== "text" || typeof part.text !== "string") continue
    text += separator
    const remaining = MAX_OUTPUT_PREVIEW_CHARS - text.length
    if (part.text.length >= remaining) return text + sliceUtf16(part.text, 0, remaining)
    text += part.text
    separator = "\n"
  }
  return text
}

async function dispatchPluginLifecycle(input: DeclarativeHookDispatchInput): Promise<HookDispatchResult> {
  const event = Object.hasOwn(PLUGIN_EVENT_MAP, input.name) ? PLUGIN_EVENT_MAP[input.name] : undefined
  if (!event) return { feedback: [] }

  const loaded = await loadHooksForDirectory(input.projectDir, event, input.inlineHooks, {
    projectInlineHooks: input.projectInlineHooks,
    trustedProjects: input.trustedProjects,
    trustProjectHooks: input.trustProjectHooks,
    sourceFailures: input.sourceFailures,
  })
  const sourceFeedback = loaded.sourceFailures.map(source => "Invalid or unreadable hook configuration at " + source)
  if (sourceFeedback.length && BLOCKABLE_HOOK_EVENTS.has(event)) {
    throw new DeclarativeHookBlockedError(event, "configuration", sourceFeedback.join("\n"), "configuration")
  }
  const hooks = loaded.entries
  if (hooks.length === 0) {
    return {
      feedback: sourceFeedback,
      ...(loaded.skippedUntrustedSources.length > 0 ? { skippedUntrustedSources: loaded.skippedUntrustedSources } : {}),
    }
  }

  const meta =
    input.input && typeof input.input === "object" && !Array.isArray(input.input)
      ? (input.input as Record<string, unknown>)
      : {}
  const out =
    input.output && typeof input.output === "object" && !Array.isArray(input.output)
      ? (input.output as Record<string, unknown>)
      : {}

  const textField = (value: unknown) => typeof value === "string" ? value : undefined
  const toolName = textField(meta.tool) ?? textField(meta.toolName)
  const sessionID = textField(meta.sessionID)
  const signal = meta.abortSignal instanceof AbortSignal ? meta.abortSignal : undefined
  const callID = textField(meta.callID) ?? textField(meta.toolCallID)
  const userPromptText = event === "UserPromptSubmit" ? promptPreview(out.parts) : undefined

  const collectedFeedback = sourceFeedback
  let mergedUpdatedInput: Record<string, unknown> | undefined

  for (const { source, entry } of hooks) {
    if (signal?.aborted) break
    if (TOOL_MATCHED_EVENTS.has(event) && !matchesTool(entry.matcher, toolName)) {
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
      ...((event === "PostToolUse" || event === "PostToolUseFailure" || event === "PermissionRequest") && "args" in meta
        ? { args: meta.args }
        : {}),
      ...(event === "PostToolUse" && typeof out.output === "string"
        ? { output_preview: sliceUtf16(out.output, 0, MAX_OUTPUT_PREVIEW_CHARS) }
        : {}),
      ...(event === "PostToolUseFailure" && typeof meta.error === "string"
        ? { error: sliceUtf16(meta.error, 0, MAX_OUTPUT_PREVIEW_CHARS) }
        : {}),
      ...(userPromptText ? { prompt_preview: userPromptText } : {}),
      ...(event === "PermissionRequest" && typeof meta.summary === "string" ? { summary: meta.summary } : {}),
      ...(event === "Notification" && typeof meta.message === "string" ? { message: meta.message } : {}),
      ...(event === "SubagentStop" && {
        parent_session_id: textField(meta.parentSessionID),
        agent: textField(meta.agent),
        final_message_id: textField(meta.finalMessageID),
        task_id: textField(meta.taskID),
        dispatch_id: textField(meta.dispatchID),
        target: textField(meta.target),
        outcome_kind: textField(meta.outcomeKind),
      }),
      ...(event === "Stop" && typeof out.text === "string"
        ? { text_preview: sliceUtf16(out.text, 0, MAX_OUTPUT_PREVIEW_CHARS) }
        : {}),
      ...(event === "Stop" && typeof meta.messageID === "string" ? { message_id: meta.messageID } : {}),
      ...(event === "Stop" && typeof meta.finish === "string" ? { finish: meta.finish } : {}),
      ...(event === "Stop" ? { stop_hook_active: meta.stopHookActive === true } : {}),
      ...(event === "Stop" && typeof meta.stopHookBlockCount === "number"
        ? { stop_hook_block_count: meta.stopHookBlockCount }
        : {}),
    }

    const stopControl =
      event === "Stop" &&
      out.stopControl &&
      typeof out.stopControl === "object" &&
      !Array.isArray(out.stopControl)
        ? (out.stopControl as StopHookControlOutput)
        : undefined
    const appendFeedback = (text: string) => {
      const formatted = `<hook-feedback hook="${escapeHtml(hookName)}">\n${text}\n</hook-feedback>`
      collectedFeedback.push(formatted)
      if ((event === "PostToolUse" || event === "PostToolUseFailure") && typeof out.output === "string") {
        out.output = `${out.output}\n\n${formatted}`
      } else if (event === "PreCompact" && Array.isArray(out.context)) {
        ;(out.context as string[]).push(formatted)
      } else if (Array.isArray(out.feedback)) {
        ;(out.feedback as string[]).push(formatted)
      }
    }

    const handleHookBlock = (reason: string, causeClass: DeclarativeHookBlockCauseClass = "policy"): "recorded" | "observed" => {
      if (stopControl) {
        stopControl.blocked = true
        stopControl.hookName = hookName
        stopControl.reason = reason
        return "recorded"
      }
      if (!BLOCKABLE_HOOK_EVENTS.has(event)) {
        log.warn("post-execution declarative hook returned block/deny; preserving completed outcome as feedback", {
          event,
          hookName,
          source,
          reason: sliceUtf16(reason, 0, MAX_LOG_PREVIEW_CHARS),
        })
        appendFeedback(reason)
        return "observed"
      }
      throw new DeclarativeHookBlockedError(event, hookName, reason, causeClass)
    }

    const outcome = (result: HookExecutionResult) => {
      const fields = { event, hookName, source, async: entry.async === true }
      if (result.timedOut) {
        const timeoutMs = entry.timeout_ms ?? DEFAULT_TIMEOUT_MS
        log.warn("declarative hook timed out", { ...fields, timeoutMs })
        return {
          block: entry.fail_closed ? `Hook timed out after ${timeoutMs}ms` : undefined,
          causeClass: "timeout" as const,
        }
      }
      if (result.exitCode === 0) return
      if (result.exitCode === null) {
        log.info("declarative hook cancelled", fields)
        return { block: undefined, causeClass: "command" as const }
      }
      log.warn("declarative hook exited non-zero", {
        ...fields, exitCode: result.exitCode, stderr: sliceUtf16(result.stderr, 0, MAX_LOG_PREVIEW_CHARS),
      })
      const reason = result.stderr || result.stdout || (result.exitCode === 2
        ? "Blocked by declarative hook (exit code 2)" : `Hook exited with code ${result.exitCode}`)
      return {
        block: result.exitCode === 2 || entry.fail_closed ? reason : undefined,
        causeClass: result.exitCode === 2 ? ("policy" as const) : ("command" as const),
      }
    }

    if (entry.async === true) {
      let reservation: ReturnType<typeof RuntimeExecutionSettlement.reserve>
      try {
        reservation = RuntimeExecutionSettlement.reserve(
          "declarative_hook_async",
          `declarative-hook:${event}:${hookName}`,
        )
      } catch (err) {
        if (err instanceof RuntimeExecutionAdmissionClosedError) {
          log.info("skipping async declarative hook during runtime shutdown settlement", {
            event,
            hookName,
            source,
          })
          continue
        }
        throw err
      }
      // Capture attribution synchronously at dispatch time so a deployment swap
      // while the detached command runs cannot blame the new activation.
      const asyncHookKind = entry.type ?? (entry.url && !entry.command ? "http" : "command")
      const asyncGenomeScope =
        asyncHookKind === "http"
          ? undefined
          : source === "genome:global:hooks/hooks.json"
            ? "global"
            : source === "genome:project:hooks/hooks.json"
              ? "project"
              : undefined
      const asyncAttribution = (() => {
        if (!asyncGenomeScope) return undefined
        const pin = GenomeTreeCache.currentPin()
        if (pin?.replayRunID) return undefined
        const projectID =
          asyncGenomeScope === "project"
            ? (pin?.projectID ?? (input.projectDir ? resolveGenomeProjectID(input.projectDir) : undefined))
            : null
        if (asyncGenomeScope === "project" && !projectID) return undefined
        const scopeKey = asyncGenomeScope === "global" ? "global" : `project:${projectID}`
        const activationID =
          asyncGenomeScope === "global"
            ? (pin?.globalActivationID ?? GenomeTreeCache.getDeploymentSync("global")?.deployment.activationID)
            : (pin?.projectActivationID ?? GenomeTreeCache.getDeploymentSync("project", projectID)?.deployment.activationID)
        if (!activationID) return undefined
        return { scopeKey, activationID }
      })()
      const reportAsyncGenomeHookFault = (detail: string) => {
        if (!asyncAttribution || signal?.aborted || reservation.signal.aborted) return
        GenomeTreeCache.reportHookFault({
          scopeKey: asyncAttribution.scopeKey,
          activationID: asyncAttribution.activationID,
          occurrenceID: `async-hook:${crypto.randomUUID()}`,
          detail: sliceUtf16(`${event}:${hookName}:${detail}`, 0, MAX_LOG_PREVIEW_CHARS),
        })
      }
      const asyncRun = executeHookCommand({
        entry,
        event,
        payload,
        projectDir: input.projectDir,
        sessionID,
        signal: signal ? AbortSignal.any([signal, reservation.signal]) : reservation.signal,
      }).then(result => {
        // Detached observations share cancellation and diagnostics, never decision authority.
        outcome(result)
        if (result.timedOut) {
          reportAsyncGenomeHookFault(`timed out after ${entry.timeout_ms ?? DEFAULT_TIMEOUT_MS}ms`)
        } else if (result.exitCode !== 0 && result.exitCode !== null) {
          reportAsyncGenomeHookFault(`exit ${result.exitCode}${result.stderr ? `: ${result.stderr}` : ""}`)
        }
      }).catch((err) => {
        const message = err instanceof Error ? err.message : String(err)
        log.warn("async declarative hook failed", {
          event,
          hookName,
          source,
          error: message,
        })
        if (!(err instanceof Error && err.name === "AbortError") && message !== "sandbox_unavailable") {
          reportAsyncGenomeHookFault(message)
        }
      })
      reservation.settleWith(asyncRun)
      continue
    }

    const result = await executeHookCommand({
      entry,
      event,
      payload,
      projectDir: input.projectDir,
      sessionID,
      signal,
    })
    // A cancelled observation cannot change the outcome already returned by the tool.
    if (signal?.aborted) break

    const failure = outcome(result)
    if (failure) {
      if (failure.block && handleHookBlock(failure.block, failure.causeClass) === "recorded") break
      continue
    }

    const parsed = parseJsonHookDecision(result.stdout)
    if (parsed?.decision === "block" || parsed?.decision === "deny") {
      // A single additionalContext can supply both fields. A distinct diagnostic belongs to the same decision.
      const details = new Set([parsed.reason, parsed.feedback].filter(value => value?.trim()))
      const reason = [...details].join("\n\n") || `Blocked by declarative hook JSON decision (${parsed.decision})`
      if (handleHookBlock(reason) === "recorded") break
      continue
    }

    if (event === "PreToolUse" && parsed?.updatedInput) {
      if (out.args && typeof out.args === "object" && !Array.isArray(out.args)) {
        Object.assign(out.args as Record<string, unknown>, parsed.updatedInput)
      } else {
        out.args = { ...parsed.updatedInput }
      }
      mergedUpdatedInput = { ...(mergedUpdatedInput ?? {}), ...parsed.updatedInput }
    }

    const feedback = parsed?.feedback ?? (parsed ? undefined : result.stdout)
    if (!feedback) continue
    appendFeedback(feedback)
  }

  return {
    feedback: collectedFeedback,
    ...(mergedUpdatedInput ? { updatedInput: mergedUpdatedInput } : {}),
    ...(loaded.skippedUntrustedSources.length > 0 ? { skippedUntrustedSources: loaded.skippedUntrustedSources } : {}),
  }
}

export const DeclarativeHooks = {
  PLUGIN_EVENT_NAMES: Object.freeze(Object.keys(PLUGIN_EVENT_MAP)),
  ALL_DECLARATIVE_HOOK_EVENTS,
  DeclarativeHookEventSchema,
  DeclarativeHookEntrySchema,
  DeclarativeHooksFileSchema,
  DeclarativeHookBlockedError,
  isProjectTrusted,
  matchesTool,
  loadHooksForDirectory,
  executeHookCommand,
  executeHttpHook,
  dispatchPluginLifecycle,
}
