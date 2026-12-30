import { mcpToolResultMetadata } from "@opencorvus-ai/transport-protocol"
import { DEFAULT_TIMEOUT_MS, executeHttpHook, executeHookCommand, type HookExecutionResult } from "./execution"
import path from "node:path"
import { readHookEntries, resolveDeclarativeHookKind, ALL_DECLARATIVE_HOOK_EVENTS, DeclarativeHookEventSchema, DeclarativeHookEntrySchema, DeclarativeHooksFileSchema, TOOL_MATCHED_EVENTS, matchesTool, type DeclarativeHookEntry, type DeclarativeHookEvent, type DeclarativeHooksConfig } from "./matcher"
import { Flag } from "@/flag/flag"
import { Global } from "@/global"
import { ProviderError } from "@/provider/error"
import {
  RuntimeExecutionAdmissionClosedError,
  RuntimeExecutionSettlement,
} from "@/runtime/execution-settlement"
import { resolveCanonicalPathSync } from "@/sandbox"
import { Filesystem } from "@/util/filesystem"
import { escapeHtml } from "@/util/html"
import { Log } from "@/util/log"
import { sliceUtf16 } from "@/util/utf8"
import { EffectiveGenome } from "@/rsi/effective-genome"
import { resolveGenomeProjectID } from "@/rsi/project-identity"
import { GenomeTreeCache } from "@/rsi/tree-cache"

const log = Log.create({ service: "declarative-hooks" })

const MAX_OUTPUT_PREVIEW_CHARS = 4_000
const MAX_LOG_PREVIEW_CHARS = 500

type DeclarativeHookBlockCauseClass = "configuration" | "policy" | "command" | "http" | "timeout"

function sanitizeHookHttpStatus(status: unknown): number | undefined {
  return typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599
    ? status
    : undefined
}

class DeclarativeHookBlockedError extends Error {
  readonly code = "DECLARATIVE_HOOK_BLOCKED"
  public readonly httpStatus: number | undefined
  constructor(
    public readonly event: DeclarativeHookEvent,
    public readonly hookName: string,
    public readonly reason: string,
    public readonly causeClass: DeclarativeHookBlockCauseClass = "policy",
    httpStatus?: number,
  ) {
    super(`Declarative hook ${hookName} blocked ${event}: ${reason}`)
    this.name = "DeclarativeHookBlockedError"
    this.httpStatus = sanitizeHookHttpStatus(httpStatus)
  }

  /** Sanitized public HTTP/CLI contract — excludes raw commands, host paths, URLs, env, headers, and stderr/body. */
  toObject() {
    const publicMessage =
      this.causeClass === "configuration"
        ? `Request blocked by invalid hook configuration on ${this.event}.`
        : this.causeClass === "timeout"
          ? `Request blocked because a declarative hook timed out on ${this.event}.`
          : this.causeClass === "http"
            ? this.httpStatus !== undefined
              ? `Request blocked because a fail-closed HTTP declarative hook failed with status ${this.httpStatus} on ${this.event}.`
              : `Request blocked because a fail-closed HTTP declarative hook failed on ${this.event}.`
            : this.causeClass === "command"
              ? `Request blocked because a fail-closed declarative hook failed on ${this.event}.`
              : `Request blocked by a declarative hook on ${this.event}.`
    return {
      name: this.name,
      data: {
        event: this.event,
        causeClass: this.causeClass,
        ...(this.httpStatus !== undefined ? { httpStatus: this.httpStatus } : {}),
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

type LoadHooksOptions = {
  projectInlineHooks?: Record<string, unknown>
  trustedProjects?: readonly string[]
  trustProjectHooks?: boolean
  sourceFailures?: readonly string[]
  projectSourceFailures?: readonly string[]
}

type LoadedHooksResult = {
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

function formatHookSourceFailure(source: string, cause?: unknown): string {
  if (Array.isArray(cause)) {
    const items = cause
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .slice(0, 8)
    if (items.length > 0) {
      return `${source} (invalid entries: ${items.join(", ")})`
    }
  }
  return source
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
      if (trusted) sourceFailures.push(formatHookSourceFailure(source.source, source.cause))
      else skippedUntrustedSources.push(source.source)
      log.warn("declarative hook configuration failed", {
        source: source.source,
        event,
        trusted,
        reason: source.cause instanceof Error ? source.cause.name : "invalid",
        ...(Array.isArray(source.cause) ? { invalidEntries: source.cause.slice(0, 12) } : {}),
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

  for (const failure of options?.projectSourceFailures ?? []) {
    if (projectTrusted) {
      if (!sourceFailures.includes(failure)) sourceFailures.push(failure)
    } else if (!skippedUntrustedSources.includes(failure)) {
      skippedUntrustedSources.push(failure)
    }
  }

  entries.push(...collectEnabledEntries("genome:project:hooks/hooks.json", genome.project, events))

  return {
    entries,
    skippedUntrustedSources: [...new Set(skippedUntrustedSources)],
    sourceFailures: [...new Set(sourceFailures)],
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

// Capture is already bounded by the transport. Keep only complete members
// of the JSON prefix. A partial string (including a partial escape) cannot
// complete a decision. JSON.parse checks the retained structure and keys.
function truncatedDecision(stdout: string) {
  const stack: { close: string; boundary: number }[] = []
  let quoted = false
  for (let i = 0; i < stdout.length; i++) {
    const c = stdout[i]
    if (quoted) {
      if (c === "\\") i++
      else if (c === '"') quoted = false
    } else if (c === '"') quoted = true
    else if (c === "{" || c === "[") stack.push({ close: c === "{" ? "}" : "]", boundary: i + 1 })
    else if (c === "}" || c === "]") {
      if (stack.pop()?.close !== c) return
    } else if (c === "," && stack.length) stack.at(-1)!.boundary = i
  }
  if (!stack.length) return
  const boundary = stack.at(-1)!.boundary
  const suffix = stack.reverse().map(entry => entry.close).join("")
  // The final member may be complete even though its container is open.
  for (const end of quoted ? [boundary] : [stdout.length, boundary]) {
    try {
      const record = JSON.parse(stdout.slice(0, end) + suffix)
      const specific = record.hookSpecificOutput
      const decision = typeof record.decision === "string" ? record.decision : specific?.decision
      if (decision !== "block" && decision !== "deny") return
      const reason = typeof record.reason === "string" ? record.reason : specific?.reason
      return {
        decision,
        reason: typeof reason === "string" && reason
          ? `${reason.slice(0, 500)}… (hook JSON output truncated at limit)`
          : `Blocked by declarative hook JSON decision (${decision}; output truncated at limit)`,
      }
    } catch {
      // A partial scalar or key is outside the last complete member.
    }
  }
}

function parseJsonHookDecision(
  stdout: string,
  truncated = false,
): (ParsedJsonHookDecision & { malformedJsonFailure?: "truncated" | "invalid_json" }) | undefined {
  if (!stdout.trimStart().startsWith("{")) return undefined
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
    if (truncated) return truncatedDecision(stdout) ?? { malformedJsonFailure: "truncated" }
    return { malformedJsonFailure: "invalid_json" }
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
  projectSourceFailures?: readonly string[]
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
    projectSourceFailures: input.projectSourceFailures,
  })
  const sourceFeedback = loaded.sourceFailures.map(source => "Invalid or unreadable hook configuration at " + source)
  if (sourceFeedback.length && BLOCKABLE_HOOK_EVENTS.has(event)) {
    throw new DeclarativeHookBlockedError(event, "configuration", sourceFeedback.join("\n"), "configuration")
  }
  const out =
    input.output && typeof input.output === "object" && !Array.isArray(input.output)
      ? (input.output as Record<string, unknown>)
      : {}
  const collectedFeedback: string[] = []
  const projectFeedback = (formatted: string) => {
    collectedFeedback.push(formatted)
    if ((event === "PostToolUse" || event === "PostToolUseFailure") && typeof out.output === "string") {
      out.output = `${out.output}\n\n${formatted}`
    } else if (event === "PreCompact" && Array.isArray(out.context)) {
      ;(out.context as string[]).push(formatted)
    } else if (Array.isArray(out.feedback)) {
      ;(out.feedback as string[]).push(formatted)
    }
  }
  for (const diagnostic of sourceFeedback) {
    projectFeedback(diagnostic)
  }

  const hooks = loaded.entries
  if (hooks.length === 0) {
    return {
      feedback: collectedFeedback,
      ...(loaded.skippedUntrustedSources.length > 0 ? { skippedUntrustedSources: loaded.skippedUntrustedSources } : {}),
    }
  }

  const meta =
    input.input && typeof input.input === "object" && !Array.isArray(input.input)
      ? (input.input as Record<string, unknown>)
      : {}

  const textField = (value: unknown) => typeof value === "string" ? value : undefined
  const recordField = (value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  const toolName = textField(meta.tool) ?? textField(meta.toolName)
  const sessionID = textField(meta.sessionID)
  const startKind = event === "SessionStart" ? textField(meta.startKind) : undefined
  const startParentSessionID = event === "SessionStart" ? textField(meta.parentSessionID) : undefined
  const startFork = event === "SessionStart" ? recordField(meta.fork) : undefined
  const startSideChat = event === "SessionStart" ? recordField(meta.sideChat) : undefined
  const signal = meta.abortSignal instanceof AbortSignal ? meta.abortSignal : undefined
  const callID = textField(meta.callID) ?? textField(meta.toolCallID)
  const userPromptText = event === "UserPromptSubmit" ? promptPreview(out.parts) : undefined
  const mcpResult = event === "PostToolUse" ? mcpToolResultMetadata(out.metadata) : undefined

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
      ...(startKind ? { start_kind: startKind } : {}),
      ...(startParentSessionID ? { parent_session_id: startParentSessionID } : {}),
      ...(startFork && textField(startFork.sourceSessionID)
        ? {
            fork: {
              source_session_id: textField(startFork.sourceSessionID),
              ...(textField(startFork.boundaryMode) ? { boundary_mode: textField(startFork.boundaryMode) } : {}),
              ...(textField(startFork.forkPointMessageID)
                ? { fork_point_message_id: textField(startFork.forkPointMessageID) }
                : {}),
              ...(textField(startFork.isolation) ? { isolation: textField(startFork.isolation) } : {}),
            },
          }
        : {}),
      ...(startSideChat && textField(startSideChat.sourceSessionID)
        ? {
            side_chat: {
              source_session_id: textField(startSideChat.sourceSessionID),
              ...(textField(startSideChat.boundaryMode)
                ? { boundary_mode: textField(startSideChat.boundaryMode) }
                : {}),
              ...(textField(startSideChat.forkPointMessageID)
                ? { fork_point_message_id: textField(startSideChat.forkPointMessageID) }
                : {}),
            },
          }
        : {}),
      ...(toolName ? { tool: toolName } : {}),
      ...(callID ? { call_id: callID } : {}),
      ...(event === "PreToolUse" && "args" in out ? { args: out.args } : {}),
      ...((event === "PostToolUse" || event === "PostToolUseFailure" || event === "PermissionRequest") && "args" in meta
        ? { args: meta.args }
        : {}),
      ...(event === "PostToolUse" && typeof out.output === "string"
        ? { output_preview: sliceUtf16(out.output, 0, MAX_OUTPUT_PREVIEW_CHARS) }
        : {}),
      ...(event === "PostToolUse" && mcpResult !== undefined ? { mcp_is_error: mcpResult.is_error } : {}),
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
      const safeText = ProviderError.redactSensitiveProviderText(text)
      projectFeedback(`<hook-feedback hook="${escapeHtml(hookName)}">\n${safeText}\n</hook-feedback>`)
    }

    const handleHookBlock = (
      reason: string,
      causeClass: DeclarativeHookBlockCauseClass = "policy",
      httpStatus?: number,
    ): "recorded" | "observed" => {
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
          reason: sliceUtf16(ProviderError.redactSensitiveProviderText(reason), 0, MAX_LOG_PREVIEW_CHARS),
        })
        appendFeedback(reason)
        return "observed"
      }
      throw new DeclarativeHookBlockedError(event, hookName, reason, causeClass, httpStatus)
    }

    const outcome = (result: HookExecutionResult) => {
      const transport = result.transport ?? resolveDeclarativeHookKind(entry)
      const transportFailureCauseClass: DeclarativeHookBlockCauseClass = transport === "http" ? "http" : "command"
      const fields = { event, hookName, source, transport, async: entry.async === true }
      if (result.timedOut) {
        const timeoutMs = entry.timeout_ms ?? DEFAULT_TIMEOUT_MS
        log.warn("declarative hook timed out", { ...fields, timeoutMs })
        return {
          block: entry.fail_closed ? `Hook timed out after ${timeoutMs}ms` : undefined,
          causeClass: "timeout" as const,
          httpStatus: undefined,
        }
      }
      if (result.exitCode === 0) return
      if (result.exitCode === null) {
        log.info("declarative hook cancelled", fields)
        return { block: undefined, causeClass: transportFailureCauseClass, httpStatus: undefined }
      }
      log.warn("declarative hook exited non-zero", {
        ...fields,
        exitCode: result.exitCode,
        ...(result.httpStatus !== undefined ? { httpStatus: result.httpStatus } : {}),
        hasStderr: result.stderr.length > 0,
        stderrBytes: Buffer.byteLength(result.stderr, "utf8"),
        stderrTruncated: result.stderr.length > MAX_LOG_PREVIEW_CHARS,
      })
      const reason = result.stderr || result.stdout || (result.exitCode === 2
        ? "Blocked by declarative hook (exit code 2)" : `Hook exited with code ${result.exitCode}`)
      const isPolicy = result.exitCode === 2
      return {
        block: isPolicy || entry.fail_closed ? reason : undefined,
        causeClass: isPolicy ? ("policy" as const) : transportFailureCauseClass,
        httpStatus: !isPolicy && transport === "http" ? result.httpStatus : undefined,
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
      const asyncHookKind = resolveDeclarativeHookKind(entry)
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
          reportAsyncGenomeHookFault(`exit ${result.exitCode}`)
        }
      }).catch((err) => {
        const message = ProviderError.redactSensitiveProviderText(err instanceof Error ? err.message : String(err))
        log.warn("async declarative hook failed", {
          event,
          hookName,
          source,
          error: sliceUtf16(message, 0, MAX_LOG_PREVIEW_CHARS),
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
      if (failure.block && handleHookBlock(failure.block, failure.causeClass, failure.httpStatus) === "recorded") break
      continue
    }

    const parsed = parseJsonHookDecision(result.stdout, result.truncated === true)
    if (parsed?.malformedJsonFailure) {
      const reason =
        parsed.malformedJsonFailure === "truncated"
          ? "Declarative hook returned a structured JSON response that exceeded the output size limit."
          : "Declarative hook returned a malformed structured JSON response."
      log.warn(
        parsed.malformedJsonFailure === "truncated"
          ? "declarative hook JSON response truncated"
          : "declarative hook JSON response malformed",
        { event, hookName, source },
      )
      if (entry.fail_closed) {
        const transport = result.transport ?? resolveDeclarativeHookKind(entry)
        const malformedCauseClass: DeclarativeHookBlockCauseClass = transport === "http" ? "http" : "command"
        if (handleHookBlock(reason, malformedCauseClass, transport === "http" ? result.httpStatus : undefined) === "recorded") break
      } else {
        appendFeedback(reason)
      }
      continue
    }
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
