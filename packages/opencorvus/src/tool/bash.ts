import z from "zod"
import { Tool } from "./tool"
import path from "path"
import fs from "fs/promises"
import DESCRIPTION from "./bash.txt"
import { Log } from "../util/log"
import { Instance } from "../project/instance"

import { Filesystem } from "@/util/filesystem"
import { Flag } from "@/flag/flag.ts"
import { Shell } from "@/shell/shell"
import { shellResultOutput } from "@opencorvus-ai/util/shell-result"
import {
  BASH_BACKGROUND_READINESS_MAX_MS,
  DEFAULT_BASH_BACKGROUND_LEASE_MS,
  DEFAULT_BASH_TIMEOUT_MS,
} from "@/shell/timeout"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Sandbox, type BwrapProxyBridge, type SandboxNetworkProxy } from "@/sandbox"
import { EffectiveConfig } from "@/config/effective"
import { isFrontendDevServerCommandTokens } from "@/browser-preview/dev-server-command"
import { shellCommandAnalysis } from "@/permission/shell-scope"
import { Truncate } from "./truncation"
import { Plugin } from "@/plugin"
import { PidGuard } from "@/shell/pid-guard"
import { gitCeilingEnvForWorktree } from "@/worktree/git-ceiling"
import { writeScope } from "./external-directory"
import { LocalEnvironment } from "@/config/local-environment"
import { forbiddenShellEnvironmentKeys, sanitizeShellEnvironment } from "@/shell/environment"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { detectPersistentShellFlavor, PersistentShellRegistry, POWERSHELL_UTF8 } from "@/shell/persistent-shell"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { executeBashPty } from "./bash-pty"
import { randomUUID } from "node:crypto"
import { redactInlinePayloads } from "@/util/inline-base64"
import { activeTaskExecutionCapsule } from "@/engine/task-execution-capsule-binding"
import { MAX_RETAINED_SHELL_OUTPUT_CHARS, ShellOutputAccumulator } from "@/shell/output"
import { decodeUtf8Prefix, splitsSurrogatePair } from "@/util/utf8"
import { LIVE_OUTPUT_PREVIEW_BYTES, LIVE_PROGRESS_MIN_INTERVAL_MS, OUTPUT_TRUNCATION_MARKER, liveOutputPreview } from "./live-metadata-sink"
import {
  assertToolExecutionDurations,
  createToolExecutionDeadline,
  observeToolExecutionDeadline,
  type ToolExecutionDeadline,
} from "./execution-deadline"

const MAX_METADATA_LENGTH = 30_000
export const BASH_LIVE_PROGRESS_MIN_BYTES = 64 * 1_024
const DEFAULT_TIMEOUT = Flag.OPENCORVUS_EXPERIMENTAL_BASH_DEFAULT_TIMEOUT_MS || DEFAULT_BASH_TIMEOUT_MS

const log = Log.create({ service: "bash-tool" })
const DYNAMIC_PATH_PATTERN = /[*?[\]{}$`~]/
type BashOutputObserver = (input: { stream: "stdout" | "stderr"; chunk: string; output: string }) => void

function foregroundLifecycleHint(timeout: number) {
  return [
    `foreground command lifecycle: this non-background command has completed or stopped; OpenCorvus disposed its process tree before returning this tool result`,
    `foreground command timeout for this call: ${timeout} ms`,
    `child/background processes started inside this foreground command, including servers started with shell '&', do not survive for later screenshot/browser tools`,
    `for dev/preview/serve servers that must survive later tools, run the command with bash parameter background: true instead of shell '&'`,
  ]
}

function canAppendForegroundLifecycleHint(output: string) {
  if (output.length >= Truncate.MAX_BYTES) return false
  if (output.length === 0) return true
  let lineCount = 1
  for (let i = 0; i < output.length; i++) {
    if (output.charCodeAt(i) === 10) {
      lineCount += 1
      if (lineCount >= Truncate.MAX_LINES) return false
    }
  }
  return true
}

function bashMetadataOutput(output: string): string {
  const safe = redactInlinePayloads(output)
  if (safe.length <= MAX_METADATA_LENGTH) return safe
  let end = MAX_METADATA_LENGTH
  if (splitsSurrogatePair(safe, end)) end -= 1
  return safe.slice(0, end) + OUTPUT_TRUNCATION_MARKER
}

/** Bounded visible output plus a real monotone coordinate that continues to
 * change after the preview reaches its truncation limit. */
export function bashLiveProgressMetadata(
  preview: string,
  outputBytes: number,
  description?: string,
  knownPreviewBytes?: number,
) {
  const safe = redactInlinePayloads(preview)
  const previewBytes = knownPreviewBytes ?? Buffer.byteLength(preview, "utf8")
  const safeBytes = safe === preview ? previewBytes : Buffer.byteLength(safe, "utf8")
  return {
    output: liveOutputPreview(safe, outputBytes > previewBytes, safeBytes),
    output_bytes: outputBytes,
    description,
  }
}

export class BashLiveOutputAccumulator extends ShellOutputAccumulator {
  private previewValue = ""
  private previewBytes = 0
  private previewFull = false
  private previewDetached = false

  private appendPreview(text: string): void {
    if (!text || this.previewDetached || this.previewFull) return
    const nextRaw = this.previewValue + text
    const nextBytes = this.previewBytes + Buffer.byteLength(text, "utf8")
    if (nextBytes <= LIVE_OUTPUT_PREVIEW_BYTES) {
      this.previewValue = nextRaw
      this.previewBytes = nextBytes
      if (nextBytes >= LIVE_OUTPUT_PREVIEW_BYTES) this.previewFull = true
      return
    }
    this.previewValue = decodeUtf8Prefix(Buffer.from(nextRaw, "utf8"), LIVE_OUTPUT_PREVIEW_BYTES)
    this.previewBytes = Buffer.byteLength(this.previewValue, "utf8")
    this.previewFull = true
  }

  override append(stream: "stdout" | "stderr", chunk: Buffer): string {
    const text = super.append(stream, chunk)
    this.appendPreview(text)
    return text
  }

  override detach(): void {
    this.previewDetached = true
    this.previewFull = true
    this.previewBytes = 0
    this.previewValue = ""
    super.detach()
  }

  override end(): string {
    const text = super.end()
    this.appendPreview(text)
    return text
  }

  metadata(description?: string) {
    return bashLiveProgressMetadata(this.previewValue, this.outputBytes, description, this.previewBytes)
  }
}

export function shouldPublishBashLiveProgress(input: {
  now: number
  lastPublishedAt: number
  outputBytes: number
  lastPublishedBytes: number
}) {
  return (
    input.now - input.lastPublishedAt >= LIVE_PROGRESS_MIN_INTERVAL_MS ||
    input.outputBytes - input.lastPublishedBytes >= BASH_LIVE_PROGRESS_MIN_BYTES
  )
}

// Commands that kill processes by name — can destroy the host process (benchmark,
// server, other executors) when run inside an isolated worktree. Worktree isolation
// protects the filesystem but NOT the process namespace.
const HOST_KILLING_PATTERNS = [
  /\btaskkill\b.*\/IM\b/i, // taskkill /F /IM bun.exe
  /\bStop-Process\b.*-Name\b/i, // Stop-Process -Name 'bun'
  /\bkillall\b/i, // killall bun
  /\bpkill\b/i, // pkill bun
  /\bwmic\b.*process.*\bcall\b.*terminate/i, // wmic process where name="bun.exe" call terminate
  /\bxargs\s+kill\b/i, // ps | grep bun | xargs kill
  /\bxargs\s+.*\bkill\b/i, // ps | xargs -I{} kill {}
  /\bkill\b.*\$\(/i, // kill $(pgrep bun)
  /\bkill\b.*`/i, // kill `pgrep bun`
]

const SUBSHELL_EXECUTABLES = new Set(["bash", "sh", "zsh", "dash", "ksh", "pwsh", "powershell", "cmd"])

export function isHostKillingCommand(command: string): boolean {
  return HOST_KILLING_PATTERNS.some((pattern) => pattern.test(command))
}

/**
 * Inspect parsed Shell AST invocations for commands that kill processes by name.
 * Operating on AST invocations prevents false positives on commit messages, grep
 * patterns, or echo text while still blocking direct or subshell-wrapped kills.
 */
export function isHostKillingInvocations(
  invocations: ReadonlyArray<{ executable: string; arguments: readonly string[] }>,
): boolean {
  for (const inv of invocations) {
    const rawBase = inv.executable.trim().split(/[\\/]/).at(-1) ?? ""
    const execName = rawBase.replace(/\.exe$/i, "").toLowerCase()
    const args = inv.arguments
    if (execName === "killall" || execName === "pkill") return true
    if (execName === "taskkill" && args.some((arg) => /^\/im(?:$|:|=)/i.test(arg))) return true
    if ((execName === "stop-process" || execName === "spps") && args.some((arg) => /^-(?:process)?name$/i.test(arg))) {
      return true
    }
    if (execName === "wmic") {
      const lowered = args.map((arg) => arg.toLowerCase())
      if (lowered.includes("process") && lowered.includes("call") && lowered.includes("terminate")) return true
    }
    if (
      execName === "xargs" &&
      args.some(
        (arg) =>
          !arg.startsWith("-") &&
          (arg.split(/[\\/]/).at(-1) ?? "").replace(/\.exe$/i, "").toLowerCase() === "kill",
      )
    ) {
      return true
    }
    if (execName === "kill" && args.some((arg) => arg.includes("$(") || arg.includes("`"))) return true
    if (execName === "eval" && isHostKillingCommand(args.join(" "))) return true
    if (SUBSHELL_EXECUTABLES.has(execName)) {
      for (let i = 0; i < args.length - 1; i++) {
        if (/^(?:-[a-z]*c|-command|\/c)$/i.test(args[i]!) && isHostKillingCommand(args[i + 1]!)) {
          return true
        }
      }
    }
  }
  return false
}

const DIRECTORY_CHANGE_COMMANDS = new Set(["cd", "chdir", "set-location", "sl"])

function stripShellQuotes(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return ""
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1)
  }
  return trimmed
}

async function resolveStaticPathArg(arg: string, cwd: string) {
  const cleaned = stripShellQuotes(arg)
  if (!cleaned || DYNAMIC_PATH_PATTERN.test(cleaned)) return undefined

  // On win32, translate Git Bash / Cygwin / WSL mount paths (`/c/Users/...`,
  // `/mnt/c/...`, etc.) to native Windows form BEFORE path.resolve. node's
  // path.resolve treats `/c/...` as a POSIX absolute path rooted at the
  // current drive, producing the `C:\c\Users\...` duplication that previously
  // forced two bash-permission tests to be skipped.
  const normalizedArg = process.platform === "win32" ? Filesystem.windowsPath(cleaned) : cleaned
  const normalizedCwd = process.platform === "win32" ? Filesystem.windowsPath(cwd) : cwd
  const absolute = path.resolve(normalizedCwd, normalizedArg)
  const real = await fs.realpath(absolute).catch(() => absolute)
  return process.platform === "win32" ? Filesystem.windowsPath(real).replace(/\//g, "\\") : real
}

function createBashSpawnDiagnostics(input: {
  shell: string
  cwd: string
  shellEnv: Record<string, string>
  guardEnv: Record<string, string>
  childEnv: NodeJS.ProcessEnv
}) {
  const shellStat = Filesystem.stat(input.shell)
  const cwdStat = Filesystem.stat(input.cwd)
  return {
    shell: input.shell,
    cwd: input.cwd,
    shellExists: Boolean(shellStat),
    shellIsFile: shellStat?.isFile(),
    cwdExists: Boolean(cwdStat),
    cwdIsDirectory: cwdStat?.isDirectory(),
    envShell: input.childEnv.SHELL,
    envPath: input.childEnv.PATH,
    shellEnvKeys: Object.keys(input.shellEnv).sort(),
    guardEnvKeys: Object.keys(input.guardEnv).sort(),
    removedForbiddenEnvKeys: forbiddenShellEnvironmentKeys()
      .filter((key) => process.env[key] !== undefined)
      .sort(),
  }
}

function resolveWorkdir(rawCwd: string): string {
  const nativeCwd = process.platform === "win32" ? Filesystem.windowsPath(rawCwd) : rawCwd
  return path.isAbsolute(nativeCwd) ? nativeCwd : path.resolve(Instance.directory, nativeCwd)
}

// Compare the diagnostic, preserving business timestamps, measurements and
// addresses. Persistent shells frame stdout/stderr as JSON with escaped lines.
function failedCommandDiagnostic(output: string) {
  return output
    .replace(/(^|\\n|^  "(?:stdout|stderr)": ")\[\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)?\](?=[ \t]+\S)/gm, "$1")
    .replace(/(\b(?:elapsed|duration|took|finished in|completed in):?[ \t]+)\d+(?:\.\d+)?[ \t]*(?:ns|µs|ms|s|sec|seconds?)(?=\\[rn]|"$|$)/gim, "$1<duration>")
}

export const BashTool = Tool.define("bash", async (init?: Tool.InitContext) => {
  const declared = Shell.forTool(Instance.directory, init?.config ?? (await EffectiveConfig.effective()))

  return {
    repeatCallPolicy({ args }) {
      if (!args || typeof args !== "object" || Array.isArray(args)) return
      // Background processes retain their description and emit unique PIDs per launch,
      // so raw output must not mask repeated identical background launches.
      const { description, ...execution } = args as Record<string, unknown>
      if (execution.background) return { comparisonOutput: null }
      return {
        comparisonInput: typeof description === "string" && typeof execution.command === "string" ? execution : undefined,
        comparisonOutput: ({ metadata, output }) => {
          if (metadata.background === true) return undefined
          const exit = typeof metadata.exit === "number" ? metadata.exit : null
          const refused = metadata.refused === true
          const diagnostic = exit !== null && exit !== 0 && !refused ? failedCommandDiagnostic(output) : output
          return JSON.stringify([exit, refused, diagnostic])
        },
      }
    },
    description: DESCRIPTION.replaceAll("${directory}", Instance.directory)
      .replaceAll("${shell}", declared.shell)
      .replaceAll("${maxLines}", String(Truncate.MAX_LINES))
      .replaceAll("${maxBytes}", String(Truncate.MAX_BYTES))
      .replaceAll("${defaultTimeout}", String(DEFAULT_TIMEOUT))
      .replaceAll("${defaultBackgroundLease}", String(DEFAULT_BASH_BACKGROUND_LEASE_MS)),
    parameters: z.object({
      command: z.string().describe("Command to run"),
      timeout: z.coerce.number().describe("Timeout ms").optional(),
      workdir: z.string().describe(`Working dir (default ${Instance.directory})`).optional(),
      description: z.string().describe("5-10 word summary"),
      background: z.boolean().describe("Run in background (manage via `process`)").optional(),
      leaseTimeout: z.coerce.number().describe("Background lease ms (default 3600000)").optional(),
      yield_time_ms: z.coerce
        .number()
        .int()
        .min(100)
        .max(300_000)
        .describe("Inline wait ms (100-300000) before background handoff")
        .optional(),
      shell_id: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[A-Za-z0-9_.-]+$/)
        .describe("Persistent shell ID (keeps env/vars/cwd)")
        .optional(),
      reset_shell: z.boolean().describe("Restart `shell_id` cleanly first").optional(),
      sandbox_permissions: z
        .enum(["use_default", "require_escalated"])
        .describe("'require_escalated' + `justification` for host execution")
        .optional(),
      justification: z
        .string()
        .trim()
        .min(1)
        .max(500)
        .describe("Required reason for 'require_escalated'")
        .optional(),
      tty: z.boolean().describe(declared.supportsTty
        ? "Allocate PTY for REPLs/TUIs"
        : "Use pipes (false) in Windows read-only mode").optional(),
      cols: z.coerce.number().int().min(20).max(500).describe("PTY cols (default 120)").optional(),
      rows: z.coerce.number().int().min(5).max(200).describe("PTY rows (default 40)").optional(),
    }),
    async execute(params, ctx) {
      const scope = await writeScope(ctx)
      const effectiveConfig = scope.config
      const invocationDirectory = Instance.directory
      const { shell } = Shell.forTool(invocationDirectory, effectiveConfig)
      // Normalize Git Bash, Cygwin and WSL paths before checking or spawning on Windows.
      const cwd = resolveWorkdir(params.workdir || invocationDirectory)
      await scope.checkDirectory(cwd)
      if (params.timeout !== undefined && params.timeout < 0) {
        throw new Error(`Invalid timeout value: ${params.timeout}. Timeout must be a positive number.`)
      }
      if (params.leaseTimeout !== undefined && params.leaseTimeout < 0) {
        throw new Error(`Invalid leaseTimeout value: ${params.leaseTimeout}. leaseTimeout must be a positive number.`)
      }
      const sandboxEscalated = params.sandbox_permissions === "require_escalated"
      if (sandboxEscalated) {
        if (!params.justification || params.justification.trim().length === 0) {
          throw new Error("bash parameter 'justification' is required when sandbox_permissions is 'require_escalated'.")
        }
        if (params.shell_id) {
          throw new Error(
            "bash parameter 'sandbox_permissions: require_escalated' cannot be combined with persistent 'shell_id'.",
          )
        }
      }
      if (params.shell_id && params.tty) {
        throw new Error(
          `bash parameter 'shell_id' cannot be combined with 'tty'. Persistent shell sessions use framed pipes (supporting 'yield_time_ms', 'background', and 'process' output/input/stop via 'shell:<shell_id>'); omit 'shell_id' when a full PTY ('tty: true') is required.`,
        )
      }
      const timeout = params.timeout ?? DEFAULT_TIMEOUT
      if (!params.background)
        assertToolExecutionDurations(Math.ceil(timeout + 100), ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS)
      let shouldAppendForegroundLifecycleHint = false
      let astParsed = false
      let parsedWriteRedirectTargets: string[] = []
      const parsedInvocations = await shellCommandAnalysis(params.command, { shell })
        .then((analysis) => {
          astParsed = true
          parsedWriteRedirectTargets = analysis.fileWriteRedirectTargets
          return analysis.invocations
        })
        .catch((error) => {
          // Already-authorized dynamic shell syntax (e.g. PowerShell `& $cmd` or complex shell constructs)
          // degrades safely without aborting execution here; permission evaluation already classified it as `raw`.
          log.debug("shell static analysis degraded for authorized command", {
            shell,
            error: error instanceof Error ? error.message : String(error),
          })
          return []
        })

      // Block commands that kill processes by name — these can destroy the host
      // process, benchmark, or sibling executors. Inspect AST invocations when
      // available so commit messages / grep patterns mentioning pkill/killall pass cleanly.
      if (astParsed ? isHostKillingInvocations(parsedInvocations) : isHostKillingCommand(params.command)) {
        return {
          title: "Refused",
          output: `Refused: this command kills processes by name and would destroy the host process. Use process-specific alternatives (e.g. kill a PID you spawned, or stop a service you started).`,
          metadata: {
            refused: true as boolean,
            command: params.command,
            output: "",
            output_bytes: 0,
            exit: null as number | null,
            pid: null as number | null,
            process_id: null as string | null,
            background: false,
            yielded: false,
            tty: Boolean(params.tty),
            shell_id: (params.shell_id ?? null) as string | null,
            ...(sandboxEscalated ? { sandbox_escalated: true as boolean } : {}),
            description: params.description,
          },
        }
      }

      for (const invocation of parsedInvocations) {
        const command = [invocation.executable, ...invocation.arguments]
        if (isFrontendDevServerCommandTokens(command)) {
          shouldAppendForegroundLifecycleHint = true
        }

        if (DIRECTORY_CHANGE_COMMANDS.has(invocation.executable.toLowerCase())) {
          for (const arg of invocation.arguments) {
            if (arg.startsWith("-")) continue
            const resolved = await resolveStaticPathArg(arg, cwd)
            log.info("resolved path", { arg, resolved })
            if (resolved) await scope.checkWrite(resolved)
          }
        }
      }

      const shellEnv = await Plugin.trigger(
        "shell.env",
        { cwd, sessionID: ctx.sessionID, callID: ctx.callID },
        { env: {} },
      )
      const localEnvironment = await LocalEnvironment.projectShellCommand(params.command)
      const guardEnv = await PidGuard.env(shell)
      const commandEnvironment = { ...process.env, ...shellEnv.env, ...localEnvironment.variables }
      const childEnv = sanitizeShellEnvironment(
        process.env,
        shellEnv.env,
        localEnvironment.variables,
        gitCeilingEnvForWorktree(cwd, commandEnvironment),
        guardEnv,
      )
      const spawnDiagnostics = createBashSpawnDiagnostics({
        shell,
        cwd,
        shellEnv: shellEnv.env,
        guardEnv,
        childEnv,
      })
      const executionAuthority = Tool.requireExecutionAuthority(ctx)
      const executionCapsuleActive =
        executionAuthority.kind === "task" && Boolean(process.env.OPENCORVUS_EXECUTION_CAPSULE_DESCRIPTOR?.trim())
      const baseSandboxPolicy = Sandbox.resolvePolicy(Instance.directory, {
        config: effectiveConfig.sandbox,
        securityPreset: effectiveConfig.security_preset,
        env: childEnv,
        cwd,
      })
      const sandboxPolicy = sandboxEscalated
        ? Sandbox.SandboxPolicySchema.parse({
            ...baseSandboxPolicy,
            mode: "full-access",
            allowNetwork: true,
          })
        : baseSandboxPolicy
      let sandboxProxy: SandboxNetworkProxy | undefined
      let bwrapProxyBridge: BwrapProxyBridge | undefined
      const closeSandboxNetwork = async () => {
        const errors: unknown[] = []
        if (bwrapProxyBridge) {
          try {
            await bwrapProxyBridge.close()
          } catch (error) {
            errors.push(error)
          }
          bwrapProxyBridge = undefined
        }
        if (sandboxProxy) {
          try {
            await sandboxProxy.close()
          } catch (error) {
            errors.push(error)
          }
          sandboxProxy = undefined
        }
        if (errors.length === 1) throw errors[0]
        if (errors.length > 1) throw new AggregateError(errors, "Failed to close sandbox network proxy resources")
      }
      const sandboxFingerprint = Sandbox.policyFingerprint(sandboxPolicy, { executionCapsuleActive })
      const existingPersistentShell = params.shell_id
        ? PersistentShellRegistry.list(ctx.sessionID).find((item) => item.shellID === params.shell_id)
        : undefined
      const sandboxPolicyDrifted = Boolean(
        existingPersistentShell && existingPersistentShell.sandboxFingerprint !== sandboxFingerprint,
      )
      const reusingPersistentShell = Boolean(
        params.shell_id && existingPersistentShell && params.reset_shell !== true && !sandboxPolicyDrifted,
      )
      const detectedSandboxBackend =
        sandboxPolicy.mode === "full-access" || executionCapsuleActive || reusingPersistentShell
          ? undefined
          : Sandbox.detectBackend()
      const persistentSandboxBackend = reusingPersistentShell
        ? (existingPersistentShell?.sandboxBackend ?? "none")
        : sandboxPolicy.mode === "full-access"
          ? "none"
          : executionCapsuleActive
            ? "execution-capsule"
            : (detectedSandboxBackend?.backend ?? "none")
      // The native PTY launch does not accept the supervisor's low-integrity token.
      if (params.tty && sandboxPolicy.mode === "read-only" && detectedSandboxBackend?.backend === "windows-restricted-token") {
        throw new Sandbox.SandboxUnavailableError(sandboxPolicy.mode, detectedSandboxBackend,
          "Windows read-only commands require supervised pipes. Use a foreground, background or persistent shell.")
      }
      const degradedShellOnHost =
        sandboxPolicy.mode !== "full-access" &&
        !executionCapsuleActive &&
        (reusingPersistentShell
          ? persistentSandboxBackend === "none" ||
            (persistentSandboxBackend === "windows-restricted-token" && sandboxPolicy.mode !== "read-only")
          : Sandbox.describeEnforcement(sandboxPolicy, detectedSandboxBackend).degradedShellOnHost)
      if (degradedShellOnHost && parsedWriteRedirectTargets.length > 0) {
        for (const rawTarget of parsedWriteRedirectTargets) {
          if (!rawTarget || /[`$]/.test(rawTarget)) continue
          const resolvedTarget = path.resolve(cwd, rawTarget)
          Sandbox.assertFileWriteAllowed(sandboxPolicy, resolvedTarget)
        }
      }
      if (
        !reusingPersistentShell &&
        sandboxPolicy.mode !== "full-access" &&
        !sandboxPolicy.allowNetwork &&
        (sandboxPolicy.allowedDomains.length > 0 || !detectedSandboxBackend?.networkIsolation) &&
        !executionCapsuleActive
      ) {
        sandboxProxy = await Sandbox.startSandboxNetworkProxy({
          allowedDomains: sandboxPolicy.allowedDomains,
        })
        if (detectedSandboxBackend?.backend === "bubblewrap") {
          try {
            bwrapProxyBridge = await Sandbox.startBwrapProxyBridge({
              targetPort: sandboxProxy.port,
            })
          } catch (error) {
            await closeSandboxNetwork().catch(() => undefined)
            throw error
          }
        } else {
          Object.assign(childEnv, sandboxProxy.proxyEnv())
        }
      }
      const runnableCommand = !params.shell_id && detectPersistentShellFlavor(shell) === "powershell"
        ? `${POWERSHELL_UTF8}\n${localEnvironment.command}`
        : localEnvironment.command
      let sandboxWrapped: ReturnType<typeof Sandbox.wrapShellCommand> | undefined
      if (!params.shell_id && sandboxPolicy.mode !== "full-access") {
        try {
          sandboxWrapped = Sandbox.wrapShellCommand({
            shell,
            command: runnableCommand,
            policy: sandboxPolicy,
            backend: detectedSandboxBackend,
            executionCapsuleActive,
            proxyPort: sandboxProxy?.port,
            proxyBridge: bwrapProxyBridge
              ? {
                  hostSocketPath: bwrapProxyBridge.socketPath,
                  containerSocketPath: bwrapProxyBridge.containerSocketPath,
                }
              : undefined,
          })
        } catch (error) {
          await closeSandboxNetwork().catch(() => undefined)
          throw error
        }
      }
      const effectiveCommand =
        sandboxWrapped &&
        sandboxWrapped.sandboxed &&
        sandboxWrapped.backend !== "execution-capsule" &&
        sandboxWrapped.backend !== "windows-restricted-token"
          ? Sandbox.toPosixShellCommand(sandboxWrapped)
          : runnableCommand
      log.info("spawning shell", {
        ...spawnDiagnostics,
        sandboxMode: sandboxPolicy.mode,
        ...(sandboxEscalated ? { sandboxEscalated: true } : {}),
        sandboxBackend: params.shell_id ? persistentSandboxBackend : (sandboxWrapped?.backend ?? "none"),
        ...(params.shell_id ? { persistentShellReused: reusingPersistentShell } : {}),
        ...(sandboxPolicyDrifted ? { sandboxPolicyDrifted: true } : {}),
        ...(sandboxProxy ? { sandboxProxyPort: sandboxProxy.port } : {}),
        ...(bwrapProxyBridge ? { sandboxProxyBridge: true } : {}),
      })
      const canYieldToBackground = !params.background && params.yield_time_ms !== undefined
      const keepStdinAndDescendantsAlive = params.background === true || canYieldToBackground

      if (params.shell_id) {
        const shellID = params.shell_id
        const liveOutput = new BashLiveOutputAccumulator()
        let lastProgressAt = Date.now()
        let lastProgressBytes = 0
        ctx.metadata({
          metadata: bashLiveProgressMetadata("", 0, params.description),
        })
        const outputObserver =
          typeof ctx.extra?.bashOutputObserver === "function"
            ? (ctx.extra.bashOutputObserver as BashOutputObserver)
            : undefined

        let persistentDeadline: ToolExecutionDeadline | undefined
        let persistentObservation: AsyncDisposable | undefined
        let persistentWindowsSandboxProfile: ProcessSupervisor.WindowsSandboxProfile | undefined
        const spawnedThisCall = !reusingPersistentShell

        try {
          persistentDeadline = createToolExecutionDeadline({
            timeoutMs: Math.ceil(timeout + 1_000),
            settlementMs: ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS,
            signal: ctx.abort,
          })
          persistentObservation = await observeToolExecutionDeadline(ctx.extra, persistentDeadline)

          const res = await PersistentShellRegistry.execute({
            sessionID: ctx.sessionID,
            shellID,
            reset: params.reset_shell === true || sandboxPolicyDrifted,
            command: localEnvironment.command,
            explicitWorkdir: params.workdir ? cwd : undefined,
            timeoutMs: timeout,
            yieldTimeMs: params.yield_time_ms,
            background: params.background,
            abort: ctx.abort,
            onOutput: (stream, chunkText) => {
              const buf = Buffer.from(chunkText, "utf8")
              const text = liveOutput.append(stream, buf)
              outputObserver?.({ stream, chunk: text, output: liveOutput.result })
              const now = Date.now()
              if (
                shouldPublishBashLiveProgress({
                  now,
                  lastPublishedAt: lastProgressAt,
                  outputBytes: liveOutput.outputBytes,
                  lastPublishedBytes: lastProgressBytes,
                })
              ) {
                lastProgressAt = now
                lastProgressBytes = liveOutput.outputBytes
                ctx.metadata({
                  metadata: liveOutput.metadata(params.description),
                })
              }
            },
            spawnInput: {
              shell,
              cwd,
              env: childEnv,
              sandboxFingerprint,
              sandboxBackend: persistentSandboxBackend,
              wrapCommand: (workerScript) => {
                if (sandboxPolicy.mode === "full-access") return workerScript
                const wrapped = Sandbox.wrapShellCommand({
                  shell,
                  command: workerScript,
                  policy: sandboxPolicy,
                  backend: detectedSandboxBackend,
                  executionCapsuleActive,
                  proxyPort: sandboxProxy?.port,
                  proxyBridge: bwrapProxyBridge
                    ? {
                        hostSocketPath: bwrapProxyBridge.socketPath,
                        containerSocketPath: bwrapProxyBridge.containerSocketPath,
                      }
                    : undefined,
                })
                persistentWindowsSandboxProfile = wrapped.windowsSandboxProfile
                return wrapped.sandboxed &&
                  wrapped.backend !== "execution-capsule" &&
                  wrapped.backend !== "windows-restricted-token"
                  ? Sandbox.toPosixShellCommand(wrapped)
                  : workerScript
              },
              spawn: (spawnOpts) =>
                executionAuthority.kind === "task"
                  ? ProcessSupervisor.spawnTaskShell(
                      { taskID: executionAuthority.taskID, cwd: spawnOpts.cwd },
                      {
                        command: spawnOpts.command,
                        shell: spawnOpts.shell,
                        env: spawnOpts.env,
                        stdin: spawnOpts.stdin,
                        terminateChildrenOnRootExit: spawnOpts.terminateChildrenOnRootExit,
                        ...(persistentWindowsSandboxProfile
                          ? { windowsSandboxProfile: persistentWindowsSandboxProfile }
                          : {}),
                      },
                    )
                  : ProcessSupervisor.spawnHostShell({
                      ...spawnOpts,
                      ...(persistentWindowsSandboxProfile
                        ? { windowsSandboxProfile: persistentWindowsSandboxProfile }
                        : {}),
                    }),
              closeResources: spawnedThisCall ? closeSandboxNetwork : undefined,
            },
            onBackgroundSettled: (settledEvent) => {
              BackgroundWakeup.notifyPersistentShellSettled({
                directory: invocationDirectory,
                originMessageID: ctx.messageID,
                event: settledEvent,
              })
            },
          })
          const shellPid = PersistentShellRegistry.list(ctx.sessionID).find((item) => item.shellID === shellID)?.pid ?? null
          if (res.backgrounded) {
            liveOutput.detach()
            const processRef = `shell:${shellID}`
            const handoffMetadata: string[] = [
              `persistent shell_id: ${shellID}`,
              `background process_id: ${processRef}`,
              res.yielded
                ? `command yielded to background after ${params.yield_time_ms} ms and continues running in persistent shell (pid=${shellPid ?? "unknown"}, next_cursor=${res.nextCursor ?? 0})`
                : `bash tool returned while command continues running in persistent shell (pid=${shellPid ?? "unknown"}, next_cursor=${res.nextCursor ?? 0})`,
              `use the 'process' tool with action='output' (wait_ms, cursor=${res.nextCursor ?? 0}) or action='stop' and process_id='${processRef}'`,
            ]
            if (sandboxPolicyDrifted) {
              handoffMetadata.push(`persistent shell '${shellID}' reset due to sandbox policy change`)
            }
            const formattedHandoff = shellResultOutput(
              res.stdout || res.stderr ? JSON.stringify({ stdout: res.stdout, stderr: res.stderr }, null, 2) : "",
              null,
              handoffMetadata,
            )
            return {
              title: params.description,
              metadata: {
                refused: false as boolean,
                command: params.command,
                output: bashMetadataOutput(formattedHandoff),
                output_bytes: Buffer.byteLength(res.stdout, "utf8") + Buffer.byteLength(res.stderr, "utf8"),
                exit: null as number | null,
                pid: shellPid,
                process_id: processRef as string | null,
                background: true,
                yielded: res.yielded === true,
                tty: false,
                shell_id: shellID as string | null,
                description: params.description,
              },
              output: formattedHandoff,
            }
          }
          liveOutput.end()
          if (!res.timedOut && !res.aborted && res.cwd) {
            await scope.checkDirectory(res.cwd)
          }
          const resultMetadata: string[] = [`persistent shell_id: ${shellID}`, `persistent shell cwd: ${res.cwd}`]
          if (sandboxPolicyDrifted) {
            resultMetadata.push(`persistent shell '${shellID}' reset due to sandbox policy change`)
          }
          if (res.shellExited) {
            resultMetadata.push(`persistent shell '${shellID}' exited and will recreate cleanly on next call`)
          }
          if (res.timedOut) {
            resultMetadata.push(`bash tool terminated persistent shell '${shellID}' after exceeding timeout ${timeout} ms`)
          }
          if (res.aborted) {
            resultMetadata.push("User aborted the command")
          }
          const formattedOutput = shellResultOutput(
            res.stdout || res.stderr ? JSON.stringify({ stdout: res.stdout, stderr: res.stderr }, null, 2) : "",
            res.exitCode,
            resultMetadata,
          )
          return {
            title: params.description,
            metadata: {
              refused: false as boolean,
              command: params.command,
              output: bashMetadataOutput(formattedOutput),
              output_bytes: Buffer.byteLength(res.stdout, "utf8") + Buffer.byteLength(res.stderr, "utf8"),
              exit: res.exitCode,
              pid: shellPid,
              process_id: null as string | null,
              background: false,
              yielded: false,
              tty: false,
              shell_id: shellID as string | null,
              description: params.description,
            },
            output: formattedOutput,
          }
        } catch (error) {
          await closeSandboxNetwork().catch(() => undefined)
          throw error
        } finally {
          persistentDeadline?.[Symbol.dispose]()
          await persistentObservation?.[Symbol.asyncDispose]()
        }
      }

      if (params.tty) {
        return executeBashPty({
          ctx,
          shell,
          cwd,
          command: params.command,
          effectiveCommand,
          description: params.description,
          timeout,
          background: params.background,
          leaseTimeout: params.leaseTimeout,
          yieldTimeMs: params.yield_time_ms,
          cols: params.cols,
          rows: params.rows,
          childEnv,
          closeSandboxNetwork,
          createLiveOutput: () => new BashLiveOutputAccumulator(),
          bashLiveProgressMetadata,
          bashMetadataOutput,
          shouldPublishBashLiveProgress,
        })
      }
      const processOptions = {
        command: effectiveCommand,
        shell,
        env: childEnv,
        stdin: keepStdinAndDescendantsAlive ? ("pipe" as const) : ("ignore" as const),
        terminateChildrenOnRootExit: !keepStdinAndDescendantsAlive,
        ...(sandboxWrapped?.windowsSandboxProfile
          ? { windowsSandboxProfile: sandboxWrapped.windowsSandboxProfile }
          : {}),
      }
      const supervisor = await (executionAuthority.kind === "task"
        ? ProcessSupervisor.spawnTaskShell({ taskID: executionAuthority.taskID, cwd }, processOptions)
        : ProcessSupervisor.spawnHostShell({ ...processOptions, cwd })).catch(async (error) => {
        await closeSandboxNetwork().catch(() => undefined)
        log.error("spawn shell failed", { ...spawnDiagnostics, error })
        throw error
      })

      let preHandoffOutput = ""
      let handedOffToBackground = false
      const liveOutput = new BashLiveOutputAccumulator()
      let lastProgressAt = Date.now()
      let lastProgressBytes = 0
      // Initialize metadata with empty output
      ctx.metadata({
        metadata: bashLiveProgressMetadata("", 0, params.description),
      })

      const outputObserver =
        typeof ctx.extra?.bashOutputObserver === "function"
          ? (ctx.extra.bashOutputObserver as BashOutputObserver)
          : undefined

      let backgroundHandle: ReturnType<typeof BackgroundProcessRegistry.register> | undefined
      let backgroundProcessID: string | undefined
      const appendBoundedPreHandoff = (text: string) => {
        if (!text) return
        preHandoffOutput += text
        if (preHandoffOutput.length > MAX_RETAINED_SHELL_OUTPUT_CHARS) {
          let overflow = preHandoffOutput.length - MAX_RETAINED_SHELL_OUTPUT_CHARS
          if (splitsSurrogatePair(preHandoffOutput, overflow)) overflow++
          preHandoffOutput = preHandoffOutput.slice(overflow)
        }
      }
      const append = (stream: "stdout" | "stderr", chunk: Buffer) => {
        const text = liveOutput.append(stream, chunk)
        if (handedOffToBackground) {
          backgroundHandle?.append(text)
          return
        }
        if (backgroundHandle) {
          backgroundHandle.append(text)
          if (outputObserver) appendBoundedPreHandoff(text)
        } else if (canYieldToBackground || outputObserver) {
          appendBoundedPreHandoff(text)
        }
        outputObserver?.({ stream, chunk: text, output: preHandoffOutput })
        const now = Date.now()
        if (!shouldPublishBashLiveProgress({ now, lastPublishedAt: lastProgressAt, outputBytes: liveOutput.outputBytes, lastPublishedBytes: lastProgressBytes })) {
          return
        }
        lastProgressAt = now
        lastProgressBytes = liveOutput.outputBytes
        ctx.metadata({
          // A real chunk, never a timer, drives this bounded durable sample.
          metadata: liveOutput.metadata(params.description),
        })
      }

      supervisor.stdout?.on("data", (chunk: Buffer) => append("stdout", chunk))
      supervisor.stderr?.on("data", (chunk: Buffer) => append("stderr", chunk))

      let timedOut = false
      let aborted = false
      let exited = false
      let exitCode: number | null = null

      let terminationPromise: Promise<number> | undefined
      let foregroundDeadline: ToolExecutionDeadline | undefined
      let foregroundCleanupDeadlineAt: number | undefined
      const foregroundCleanupDeadline = () => {
        const disposalDeadline = Date.now() + ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS
        return (foregroundCleanupDeadlineAt ??= foregroundDeadline
          ? Math.min(disposalDeadline, foregroundDeadline.settlementDeadlineAt)
          : disposalDeadline) // Construction failed: physical disposal still has its canonical bound.
      }
      let resolveTerminationRequested: ((promise: Promise<number>) => void) | undefined
      const terminationRequested = new Promise<Promise<number>>((resolve) => {
        resolveTerminationRequested = resolve
      })
      const requestTermination = (reason: string) => {
        if (!terminationPromise) {
          terminationPromise = ProcessSupervisor.terminateAndWaitForExit(supervisor, `bash foreground ${reason}`, {
            deadlineAt: foregroundCleanupDeadline(),
          })
          terminationPromise.catch(() => undefined)
          resolveTerminationRequested?.(terminationPromise)
        }
        return terminationPromise
      }

      let backgroundDisposePromise: Promise<number> | undefined
      const requestBackgroundDispose = (reason: string) => {
        if (!backgroundDisposePromise) {
          backgroundDisposePromise = ProcessSupervisor.disposeAndWaitForExit(supervisor, `bash background ${reason}`).finally(
            () => closeSandboxNetwork().catch(() => undefined),
          )
          backgroundDisposePromise.catch(() => undefined)
        }
        return backgroundDisposePromise
      }

      const createBackgroundStdinWriter = (targetID: string) => async (data: string, options?: { eof?: boolean }) => {
        const stdin = supervisor.stdin
        if (!stdin || !stdin.writable || (stdin as { destroyed?: boolean }).destroyed) {
          throw new Error(`Background process '${targetID}' stdin is closed or unavailable.`)
        }
        if (data.length > 0) {
          await new Promise<void>((resolve, reject) => {
            let settled = false
            const onError = (err: Error) => {
              if (settled) return
              settled = true
              stdin.off("error", onError)
              reject(err)
            }
            stdin.once("error", onError)
            stdin.write(data, "utf8", (err) => {
              if (settled) return
              settled = true
              stdin.off("error", onError)
              if (err) reject(err)
              else resolve()
            })
          })
        }
        if (options?.eof) {
          await new Promise<void>((resolve, reject) => {
            let settled = false
            const onError = (err: Error) => {
              if (settled) return
              settled = true
              stdin.off("error", onError)
              reject(err)
            }
            stdin.once("error", onError)
            stdin.end(() => {
              if (settled) return
              settled = true
              stdin.off("error", onError)
              resolve()
            })
          })
        }
      }

      const attachManagedBackgroundLifecycle = (targetID: string) => {
        const registration = BackgroundProcessRegistry.register({
          id: targetID,
          sessionID: ctx.sessionID,
          pid: supervisor.pid ?? null,
          command: params.command,
          description: params.description,
          cwd,
          writeInput: supervisor.stdin ? createBackgroundStdinWriter(targetID) : undefined,
          stop: requestBackgroundDispose,
          onExited: (snapshot, meta) => {
            BackgroundWakeup.notifyBackgroundProcessExited({
              directory: invocationDirectory,
              sessionID: ctx.sessionID,
              originMessageID: ctx.messageID,
              snapshot,
              consumedByReader: meta.consumedByReader,
              activeWaiters: meta.activeWaiters,
              outputTail: meta.outputTail,
            })
          },
        })
        backgroundHandle = registration
        if (preHandoffOutput) {
          backgroundHandle.append(preHandoffOutput)
          preHandoffOutput = ""
        }
        const backgroundLease = params.leaseTimeout ?? DEFAULT_BASH_BACKGROUND_LEASE_MS
        let backgroundLeaseTimer: ReturnType<typeof setTimeout> | undefined
        let backgroundExitError: unknown
        supervisor.exited.then(
          (code) => {
            exited = true
            exitCode = code
            registration.markExited(code)
            if (backgroundLeaseTimer) clearTimeout(backgroundLeaseTimer)
            void requestBackgroundDispose("natural exit").catch((error) => {
              log.error("bash background natural-exit cleanup failed", {
                command: params.command,
                error: error instanceof Error ? error.message : String(error),
              })
            })
          },
          (error) => {
            exited = true
            exitCode = null
            registration.markExited(null)
            backgroundExitError = error
            if (backgroundLeaseTimer) clearTimeout(backgroundLeaseTimer)
            void requestBackgroundDispose("failed exit").catch((cleanupError) => {
              log.error("bash background failed-exit cleanup failed", {
                command: params.command,
                processError: error instanceof Error ? error.message : String(error),
                cleanupError: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
              })
            })
          },
        )
        if (!backgroundDisposePromise) {
          backgroundLeaseTimer = setTimeout(() => {
            timedOut = true
            void registration.stop("lease timeout").catch((error) => {
              log.error("bash background lease cleanup failed", {
                command: params.command,
                error: error instanceof Error ? error.message : String(error),
              })
            })
          }, backgroundLease)
          backgroundLeaseTimer.unref?.()
        }
        supervisor.unref()
        return {
          registration,
          backgroundLease,
          getExitError: () => backgroundExitError,
        }
      }

      if (params.background) {
        backgroundProcessID = `bg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
        const { registration, backgroundLease, getExitError } = attachManagedBackgroundLifecycle(backgroundProcessID)
        const backgroundAbortHandler = () => {
          aborted = true
          void registration.stop("abort").catch((error) => {
            log.error("bash background abort cleanup failed", {
              command: params.command,
              error: error instanceof Error ? error.message : String(error),
            })
          })
        }
        if (ctx.abort.aborted) {
          aborted = true
          await registration.stop("abort")
        }
        ctx.abort.addEventListener("abort", backgroundAbortHandler, { once: true })
        const readinessMs = Math.min(timeout, BASH_BACKGROUND_READINESS_MAX_MS)
        try {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, readinessMs)
            void supervisor.exited
              .finally(() => {
                clearTimeout(timer)
                resolve()
              })
              .catch(() => undefined)
          })
          if (exited || aborted || timedOut) {
            let cleanupError: unknown
            if (backgroundDisposePromise) {
              try {
                await backgroundDisposePromise
              } catch (error) {
                cleanupError = error
              }
            }
            const backgroundExitError = getExitError()
            if (backgroundExitError && cleanupError) {
              throw ProcessSupervisor.combineFailures("Bash background process and cleanup failed", [
                backgroundExitError,
                cleanupError,
              ])
            }
            if (backgroundExitError) throw backgroundExitError
            if (cleanupError) throw cleanupError
          }
        } finally {
          ctx.abort.removeEventListener("abort", backgroundAbortHandler)
        }
        const resultMetadata: string[] = exited
          ? [
              `background process_id: ${backgroundProcessID}`,
              `background process exited before readiness window (exit=${exitCode})`,
              `background process PID: ${supervisor.pid ?? "unknown"}`,
              "background process is settled; no stop is required",
            ]
          : [
              `background process_id: ${backgroundProcessID}`,
              `bash tool returned while command continues running in background (pid=${supervisor.pid ?? "unknown"})`,
              `background process lease timeout: ${backgroundLease} ms`,
              `OpenCorvus will terminate this process tree when the lease expires unless you stop it first`,
              `use the 'process' tool with action='output', 'input', or 'stop' and process_id='${backgroundProcessID}' to interact with or stop this process`,
            ]
        if (timedOut) resultMetadata.push(`background process exceeded lease before readiness window`)
        if (aborted) resultMetadata.push(`background process aborted before readiness window`)
        if (exited) liveOutput.end()
        const capturedResult = liveOutput.result
        const capturedBytes = liveOutput.outputBytes
        if (!exited) {
          handedOffToBackground = true
          preHandoffOutput = ""
          liveOutput.detach()
        }
        const finalOutput = shellResultOutput(capturedResult, exited ? exitCode : null, resultMetadata)
        return {
          title: params.description,
          metadata: {
            refused: false as boolean,
            command: params.command,
            output: bashMetadataOutput(finalOutput),
            output_bytes: capturedBytes,
            exit: exited ? exitCode : null,
            pid: supervisor.pid ?? null,
            process_id: backgroundProcessID as string | null,
            background: true,
            yielded: false,
            tty: false,
            shell_id: null as string | null,
            description: params.description,
          },
          output: finalOutput,
        }
      }

      if (canYieldToBackground) {
        const yieldMs = params.yield_time_ms!
        let yieldDeadline: ToolExecutionDeadline | undefined
        let yieldObservation: AsyncDisposable | undefined
        let yieldAbortListener: (() => void) | undefined
        let yieldedToBackground = false
        try {
          yieldDeadline = createToolExecutionDeadline({
            timeoutMs: Math.ceil(yieldMs + 2_000),
            settlementMs: ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS,
            signal: ctx.abort,
          })
          foregroundDeadline = yieldDeadline
          yieldObservation = await observeToolExecutionDeadline(ctx.extra, yieldDeadline)
          yieldAbortListener = () => {
            aborted = true
            requestTermination("abort")
          }
          ctx.abort.addEventListener("abort", yieldAbortListener, { once: true })
          if (ctx.abort.aborted) yieldAbortListener()

          let yieldTimer: ReturnType<typeof setTimeout> | undefined
          const raceOutcome = await Promise.race([
            supervisor.exited.then((code) => ({ kind: "exited" as const, code })),
            terminationRequested.then((cleanup) => cleanup.then((code) => ({ kind: "terminated" as const, code }))),
            new Promise<{ kind: "yield" }>((resolve) => {
              yieldTimer = setTimeout(() => resolve({ kind: "yield" }), yieldMs)
              yieldTimer.unref?.()
            }),
          ]).finally(() => {
            if (yieldTimer !== undefined) clearTimeout(yieldTimer)
          })

          if (raceOutcome.kind === "yield" && !ctx.abort.aborted) {
            yieldedToBackground = true
          } else {
            exited = true
            exitCode = raceOutcome.kind === "yield" ? await requestTermination("abort") : raceOutcome.code
            if (terminationPromise) {
              exitCode = await terminationPromise
            }
          }
        } finally {
          if (yieldAbortListener) ctx.abort.removeEventListener("abort", yieldAbortListener)
          yieldDeadline?.[Symbol.dispose]()
          await yieldObservation?.[Symbol.asyncDispose]()
        }

        if (yieldedToBackground) {
          backgroundProcessID = `bg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
          const { backgroundLease } = attachManagedBackgroundLifecycle(backgroundProcessID)
          const yieldMetadata = [
            `background process_id: ${backgroundProcessID}`,
            `command yielded to background after ${yieldMs} ms and continues running (pid=${supervisor.pid ?? "unknown"}, stdin_open=true)`,
            `background process lease timeout: ${backgroundLease} ms`,
            `use the 'process' tool with action='output' (wait_ms), action='input' (stdin), or action='stop' and process_id='${backgroundProcessID}'`,
          ]
          const capturedResult = liveOutput.result
          const capturedBytes = liveOutput.outputBytes
          handedOffToBackground = true
          preHandoffOutput = ""
          liveOutput.detach()
          const finalOutput = shellResultOutput(capturedResult, null, yieldMetadata)
          return {
            title: params.description,
            metadata: {
              refused: false as boolean,
              command: params.command,
              output: bashMetadataOutput(finalOutput),
              output_bytes: capturedBytes,
              exit: null as number | null,
              pid: supervisor.pid ?? null,
              process_id: backgroundProcessID as string | null,
              background: true,
              yielded: true,
              tty: false,
              shell_id: null as string | null,
              description: params.description,
            },
            output: finalOutput,
          }
        }

        const cleanupErrors: unknown[] = []
        try {
          await ProcessSupervisor.disposeAndWaitForExit(supervisor, "bash yield-settled", {
            deadlineAt: foregroundCleanupDeadline(),
          })
        } catch (error) {
          cleanupErrors.push(error)
        }
        try {
          await closeSandboxNetwork()
        } catch (error) {
          cleanupErrors.push(error)
        }
        if (cleanupErrors.length) {
          throw ProcessSupervisor.combineFailures("Bash yield-settled disposal failed", cleanupErrors)
        }
        liveOutput.end()
        const resultMetadata: string[] = []
        if (sandboxEscalated) {
          resultMetadata.push("sandbox_permissions: escalated")
        }
        if (aborted) resultMetadata.push("User aborted the command")
        const finalOutput = shellResultOutput(liveOutput.result, exitCode, resultMetadata)
        return {
          title: params.description,
          metadata: {
            refused: false as boolean,
            command: params.command,
            output: bashMetadataOutput(finalOutput),
            output_bytes: liveOutput.outputBytes,
            exit: exitCode,
            pid: null as number | null,
            process_id: null as string | null,
            background: false,
            yielded: false,
            tty: false,
            shell_id: null as string | null,
            ...(sandboxEscalated ? { sandbox_escalated: true as boolean } : {}),
            description: params.description,
          },
          output: finalOutput,
        }
      }

      let executionDeadline: ToolExecutionDeadline | undefined
      let abortHandler: (() => void) | undefined
      let deadlineObservation: AsyncDisposable | undefined

      let primaryError: unknown
      try {
        const deadline = createToolExecutionDeadline({
          timeoutMs: Math.ceil(timeout + 100),
          settlementMs: ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS,
          signal: ctx.abort,
        })
        executionDeadline = foregroundDeadline = deadline
        abortHandler = () => {
          if (deadline.signal.reason === deadline.timeoutReason) {
            timedOut = true
            requestTermination(`timeout ${timeout}ms`)
          } else {
            aborted = true
            requestTermination("abort")
          }
        }
        deadline.signal.addEventListener("abort", abortHandler, { once: true })
        deadlineObservation = await observeToolExecutionDeadline(ctx.extra, deadline)
        if (deadline.signal.aborted) abortHandler()
        exitCode = await Promise.race([supervisor.exited, terminationRequested.then((cleanup) => cleanup)])
        exited = true
        if (terminationPromise) {
          exitCode = await terminationPromise
        }
      } catch (error) {
        primaryError = error
        throw error
      } finally {
        if (abortHandler) executionDeadline?.signal.removeEventListener("abort", abortHandler)
        const cleanupErrors: unknown[] = []
        try {
          await ProcessSupervisor.disposeAndWaitForExit(supervisor, "bash foreground", {
            deadlineAt: foregroundCleanupDeadline(),
          })
        } catch (error) {
          cleanupErrors.push(error)
        }
        executionDeadline?.[Symbol.dispose]()
        try {
          await deadlineObservation?.[Symbol.asyncDispose]()
        } catch (error) {
          cleanupErrors.push(error)
        }
        try {
          await closeSandboxNetwork()
        } catch (error) {
          cleanupErrors.push(error)
        }
        if (cleanupErrors.length) {
          throw ProcessSupervisor.combineFailures("Bash execution and disposal failed", [
            ...(primaryError ? [primaryError] : []),
            ...cleanupErrors,
          ])
        }
      }
      liveOutput.end()
      const capturedResult = liveOutput.result

      const resultMetadata: string[] = []
      if (sandboxEscalated) {
        resultMetadata.push("sandbox_permissions: escalated")
      }

      if (shouldAppendForegroundLifecycleHint && canAppendForegroundLifecycleHint(capturedResult)) {
        resultMetadata.push(...foregroundLifecycleHint(timeout))
      }

      if (timedOut) {
        resultMetadata.push(`bash tool terminated command after exceeding timeout ${timeout} ms`)
      }

      if (aborted) {
        resultMetadata.push("User aborted the command")
      }

      const finalOutput = shellResultOutput(capturedResult, exitCode, resultMetadata)

      return {
        title: params.description,
        metadata: {
          refused: false as boolean,
          command: params.command,
          output: bashMetadataOutput(finalOutput),
          output_bytes: liveOutput.outputBytes,
          exit: exitCode,
          pid: null as number | null,
          process_id: null as string | null,
          background: false,
          yielded: false,
          tty: false,
          shell_id: null as string | null,
          ...(sandboxEscalated ? { sandbox_escalated: true as boolean } : {}),
          description: params.description,
        },
        output: finalOutput,
      }
    },
  }
})
