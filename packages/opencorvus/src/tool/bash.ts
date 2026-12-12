import z from "zod"
import { Tool } from "./tool"
import path from "path"
import fs from "fs/promises"
import DESCRIPTION from "./bash.txt"
import { Log } from "../util/log"
import { Instance } from "../project/instance"
import { lazy } from "@/util/lazy"
import { Language } from "web-tree-sitter"

import { Filesystem } from "@/util/filesystem"
import { fileURLToPath } from "url"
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

import { BashArity } from "@/permission/arity"
import { Truncate } from "./truncation"
import { Plugin } from "@/plugin"
import { PidGuard } from "@/shell/pid-guard"
import { gitCeilingEnvForWorktree } from "@/worktree/git-ceiling"
import { assertBuildWriteDirectory } from "./external-directory"
import { LocalEnvironment } from "@/config/local-environment"
import { forbiddenShellEnvironmentKeys, sanitizeShellEnvironment } from "@/shell/environment"
import { ShellSessionState } from "@/shell/session-env"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { PtyHost } from "@/pty/host"
import { randomUUID } from "node:crypto"
import { redactInlinePayloads } from "@/util/inline-base64"
import { activeTaskExecutionCapsule } from "@/engine/task-execution-capsule-binding"
import { ShellOutputAccumulator } from "@/shell/output"
import { decodeUtf8Prefix } from "@/util/utf8"
import {
  assertToolExecutionDurations,
  createToolExecutionDeadline,
  observeToolExecutionDeadline,
  type ToolExecutionDeadline,
} from "./execution-deadline"

const MAX_METADATA_LENGTH = 30_000
export const BASH_LIVE_PREVIEW_LENGTH = 4_096
export const BASH_LIVE_PROGRESS_MIN_INTERVAL_MS = 5_000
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
  const lineCount = output.length === 0 ? 0 : output.split(/\r?\n/).length
  return lineCount < Truncate.MAX_LINES
}

function bashMetadataOutput(output: string): string {
  const safe = redactInlinePayloads(output)
  return safe.length > MAX_METADATA_LENGTH ? safe.slice(0, MAX_METADATA_LENGTH) + "\n\n..." : safe
}

/** Bounded visible output plus a real monotone coordinate that continues to
 * change after the preview reaches its truncation limit. */
export function bashLiveProgressMetadata(preview: string, outputBytes: number, description?: string) {
  const safe = redactInlinePayloads(preview)
  const marker = "\n\n..."
  const truncated =
    Buffer.byteLength(safe, "utf8") > BASH_LIVE_PREVIEW_LENGTH || outputBytes > Buffer.byteLength(preview, "utf8")
  return {
    output: truncated
      ? decodeUtf8Prefix(Buffer.from(safe, "utf8"), BASH_LIVE_PREVIEW_LENGTH - Buffer.byteLength(marker, "utf8")) +
        marker
      : safe,
    output_bytes: outputBytes,
    description,
  }
}

export class BashLiveOutputAccumulator extends ShellOutputAccumulator {
  private previewValue = ""

  override append(stream: "stdout" | "stderr", chunk: Buffer): string {
    const text = super.append(stream, chunk)
    if (Buffer.byteLength(this.previewValue, "utf8") < BASH_LIVE_PREVIEW_LENGTH) {
      this.previewValue = decodeUtf8Prefix(Buffer.from(this.previewValue + text, "utf8"), BASH_LIVE_PREVIEW_LENGTH)
    }
    return text
  }

  override end(): string {
    const text = super.end()
    if (Buffer.byteLength(this.previewValue, "utf8") < BASH_LIVE_PREVIEW_LENGTH) {
      this.previewValue = decodeUtf8Prefix(Buffer.from(this.previewValue + text, "utf8"), BASH_LIVE_PREVIEW_LENGTH)
    }
    return text
  }

  metadata(description?: string) {
    return bashLiveProgressMetadata(this.previewValue, this.outputBytes, description)
  }
}

export function shouldPublishBashLiveProgress(input: {
  now: number
  lastPublishedAt: number
  outputBytes: number
  lastPublishedBytes: number
}) {
  return (
    input.now - input.lastPublishedAt >= BASH_LIVE_PROGRESS_MIN_INTERVAL_MS ||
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

function isHostKillingCommand(command: string): boolean {
  return HOST_KILLING_PATTERNS.some((pattern) => pattern.test(command))
}

const resolveWasm = (asset: string) => {
  if (asset.startsWith("file://")) return fileURLToPath(asset)
  if (asset.startsWith("/") || /^[a-z]:/i.test(asset)) return asset
  const url = new URL(asset, import.meta.url)
  return fileURLToPath(url)
}

const parser = lazy(async () => {
  const { Parser } = await import("web-tree-sitter")
  const { default: treeWasm } = await import("web-tree-sitter/tree-sitter.wasm" as string, {
    with: { type: "wasm" },
  })
  const treePath = resolveWasm(treeWasm)
  await Parser.init({
    locateFile() {
      return treePath
    },
  })
  const { default: bashWasm } = await import("tree-sitter-bash/tree-sitter-bash.wasm" as string, {
    with: { type: "wasm" },
  })
  const bashPath = resolveWasm(bashWasm)
  const bashLanguage = await Language.load(bashPath)
  const p = new Parser()
  p.setLanguage(bashLanguage)
  return p
})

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

function shellArgsForCommand(shellPath: string, command: string): string[] {
  const base = path.basename(shellPath).replace(/\.exe$/i, "").toLowerCase()
  if (base === "cmd") return ["/d", "/s", "/c", command]
  if (base === "powershell" || base === "pwsh") return ["-NoLogo", "-NoProfile", "-Command", command]
  return ["-c", command]
}

function envRecordFromProcessEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
  )
}

// TODO: we may wanna rename this tool so it works better on other shells
export const BashTool = Tool.define("bash", async () => {
  const shell = Shell.acceptable()
  log.info("bash tool using shell", { shell })

  return {
    repeatCallPolicy({ args }) {
      if (!args || typeof args !== "object" || Array.isArray(args)) return
      // Background processes retain their description as part of the registered job.
      const { description, ...execution } = args as Record<string, unknown>
      if (execution.background) return
      return {
        comparisonInput: typeof description === "string" && typeof execution.command === "string" ? execution : undefined,
        comparisonOutput: ({ metadata, output }) =>
          metadata.background === false && metadata.refused === false && metadata.exit === 0 &&
          metadata.truncated !== true && typeof metadata.output_bytes === "number" && metadata.output_bytes > 0
            ? output
            : undefined,
      }
    },
    description: DESCRIPTION.replaceAll("${directory}", Instance.directory)
      .replaceAll("${shell}", shell)
      .replaceAll("${maxLines}", String(Truncate.MAX_LINES))
      .replaceAll("${maxBytes}", String(Truncate.MAX_BYTES))
      .replaceAll("${defaultTimeout}", String(DEFAULT_TIMEOUT))
      .replaceAll("${defaultBackgroundLease}", String(DEFAULT_BASH_BACKGROUND_LEASE_MS)),
    parameters: z.object({
      command: z.string().describe("The command to execute"),
      timeout: z.number().describe("Optional timeout in milliseconds").optional(),
      workdir: z
        .string()
        .describe(
          `The working directory to run the command in. Defaults to ${Instance.directory}. Use this instead of 'cd' commands.`,
        )
        .optional(),
      description: z
        .string()
        .describe(
          "Clear, concise description of what this command does in 5-10 words. Examples:\nInput: ls\nOutput: Lists files in current directory\n\nInput: git status\nOutput: Shows working tree status\n\nInput: npm install\nOutput: Installs package dependencies\n\nInput: mkdir foo\nOutput: Creates directory 'foo'",
        ),
      background: z
        .boolean()
        .describe(
          "When true, return a process snapshot after a short readiness window. A command that has already exited returns its observed exit code and settled receipt; its PID is historical and needs no stop. A still-running command returns an unavailable exit code and stays alive until explicitly stopped or its background lease expires. Use for long-lived servers (dev/preview/serve) that acceptance checks must probe, and stop your still-running service when finished.",
        )
        .optional(),
      leaseTimeout: z
        .number()
        .describe(
          "Optional background process lease in milliseconds. Only applies with background: true or when yield_time_ms hands a still-running command to the background. Defaults to 3600000ms (1 hour). Use this only when you intentionally need a shorter or longer lease; timeout controls the tool/readiness wait, not the background process lifetime.",
        )
        .optional(),
      yield_time_ms: z
        .number()
        .int()
        .min(100)
        .max(300_000)
        .describe(
          "Optional foreground yield window in milliseconds (100–300000). Runs inline up to yield_time_ms: if the command finishes in time, returns its complete output and exit code immediately; if still running when yield_time_ms elapses, keeps the process alive (with open stdin) in BackgroundProcessRegistry and returns its process_id for follow-up via the `process` tool (`output`, `input`, `stop`).",
        )
        .optional(),
      persist_env: z
        .boolean()
        .describe(
          "When true on a foreground command, capture post-command working directory (within the project root) and newly exported non-secret environment variables for subsequent bash calls in this Session.",
        )
        .optional(),
      shell_id: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[A-Za-z0-9_.-]+$/)
        .describe(
          "Optional persistent POSIX shell session identifier (e.g. 'default', 'venv'). Executes foreground commands inside a live long-running shell process scoped to this Session so shell functions, aliases, unexported variables, virtualenvs, set/shopt flags, and `cd` working directories persist natively across turns.",
        )
        .optional(),
      reset_shell: z
        .boolean()
        .describe(
          "When true alongside `shell_id`, terminates any existing persistent shell process for `shell_id` before executing `command` in a clean shell session.",
        )
        .optional(),
      tty: z
        .boolean()
        .describe(
          "When true, allocates a real pseudo-terminal (PTY, xterm-256color) instead of stdio pipes so interactive REPLs, TUIs, and programs checking `isatty()` behave natively. Can be paired with `yield_time_ms` or `background: true` for multi-turn interactive sessions via the `process` tool.",
        )
        .optional(),
      cols: z
        .number()
        .int()
        .min(20)
        .max(500)
        .describe("Optional terminal column width when `tty: true` (default 120).")
        .optional(),
      rows: z
        .number()
        .int()
        .min(5)
        .max(200)
        .describe("Optional terminal row height when `tty: true` (default 40).")
        .optional(),
    }),
    async execute(params, ctx) {
      // Workdir from the LLM can arrive in Git Bash / Cygwin / WSL form
      // (`/c/Users/...`, `/mnt/c/...`) on Windows. Translate to native form
      // up front so every downstream consumer (containsPath, ProcessSupervisor
      // spawn cwd, the resolveStaticPathArg call below) sees a single
      // canonical shape. Without this, containsPath silently mismatches the
      // project root and an external_directory permission ask is raised for
      // workdirs that are actually inside the project.
      const rawCwd = params.workdir || ShellSessionState.resolveCwd(ctx.sessionID, Instance.directory)
      const cwd = resolveWorkdir(rawCwd)
      await assertBuildWriteDirectory(ctx, cwd, { kind: "cwd" })
      if (params.timeout !== undefined && params.timeout < 0) {
        throw new Error(`Invalid timeout value: ${params.timeout}. Timeout must be a positive number.`)
      }
      if (params.leaseTimeout !== undefined && params.leaseTimeout < 0) {
        throw new Error(`Invalid leaseTimeout value: ${params.leaseTimeout}. leaseTimeout must be a positive number.`)
      }
      if (params.shell_id && (params.background || params.yield_time_ms !== undefined || params.tty)) {
        throw new Error(
          `bash parameter 'shell_id' cannot be combined with 'background', 'yield_time_ms', or 'tty'. Use 'shell_id' for persistent foreground shell sessions, or omit 'shell_id' to run interactive/background processes managed via the 'process' tool.`,
        )
      }
      const timeout = params.timeout ?? DEFAULT_TIMEOUT
      if (!params.background)
        assertToolExecutionDurations(Math.ceil(timeout + 100), ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS)
      // Block commands that kill processes by name — these can destroy the host
      // process, benchmark, or sibling executors. Worktree isolation only covers
      // the filesystem; the process namespace is shared.
      if (isHostKillingCommand(params.command)) {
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
            description: params.description,
          },
        }
      }

      let shouldAppendForegroundLifecycleHint = false

      const tree = await parser().then((p) => p.parse(params.command))
      if (!tree) {
        throw new Error("Failed to parse command")
      }
      try {
        for (const node of tree.rootNode.descendantsOfType("command")) {
          if (!node) continue

          const command: string[] = []
          for (let i = 0; i < node.childCount; i++) {
            const child = node.child(i)
            if (!child) continue
            if (
              child.type !== "command_name" &&
              child.type !== "word" &&
              child.type !== "string" &&
              child.type !== "raw_string" &&
              child.type !== "concatenation"
            ) {
              continue
            }
            command.push(child.text)
          }

          if (isFrontendDevServerCommandTokens(command)) {
            shouldAppendForegroundLifecycleHint = true
          }

          if (command[0] === "cd") {
            for (const arg of command.slice(1)) {
              if (arg.startsWith("-")) continue
              const resolved = await resolveStaticPathArg(arg, cwd)
              log.info("resolved path", { arg, resolved })
              if (resolved) await assertBuildWriteDirectory(ctx, resolved)
            }
          }
        }
      } finally {
        disposeSyntaxTree(tree)
      }

      const shellEnv = await Plugin.trigger(
        "shell.env",
        { cwd, sessionID: ctx.sessionID, callID: ctx.callID },
        { env: {} },
      )
      const localEnvironment = await LocalEnvironment.projectShellCommand(params.command)
      const guardEnv = await PidGuard.env(shell)
      const sessionSavedEnv = ShellSessionState.getEnv(ctx.sessionID)
      const commandEnvironment = { ...process.env, ...sessionSavedEnv, ...shellEnv.env, ...localEnvironment.variables }
      const childEnv = sanitizeShellEnvironment(
        process.env,
        sessionSavedEnv,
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
      const effectiveConfig = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
        .catch(() => EffectiveConfig.effective())
        .catch(() => undefined)
      const sandboxPolicy = Sandbox.resolvePolicy(Instance.directory, {
        config: effectiveConfig?.sandbox,
        permissionMode: effectiveConfig?.permission_mode,
        env: childEnv,
        cwd,
      })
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
      const detectedSandboxBackend =
        sandboxPolicy.mode === "full-access" || executionCapsuleActive ? undefined : Sandbox.detectBackend()
      if (
        sandboxPolicy.mode !== "full-access" &&
        !sandboxPolicy.allowNetwork &&
        sandboxPolicy.allowedDomains.length > 0 &&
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
      const captureMarker = params.persist_env === true && !params.background ? ShellSessionState.createCaptureMarker() : undefined
      const runnableCommand = captureMarker
        ? ShellSessionState.wrapCommandForCapture(localEnvironment.command, captureMarker)
        : localEnvironment.command
      let sandboxWrapped: ReturnType<typeof Sandbox.wrapShellCommand> | undefined
      try {
        sandboxWrapped =
          sandboxPolicy.mode === "full-access"
            ? undefined
            : Sandbox.wrapShellCommand({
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
      const effectiveCommand =
        sandboxWrapped && sandboxWrapped.sandboxed && sandboxWrapped.backend !== "execution-capsule"
          ? Sandbox.toPosixShellCommand(sandboxWrapped)
          : runnableCommand
      log.info("spawning shell", {
        ...spawnDiagnostics,
        sandboxMode: sandboxPolicy.mode,
        sandboxBackend: sandboxWrapped?.backend ?? "none",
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
        const existingShell = PersistentShellRegistry.list(ctx.sessionID).find((item) => item.shellID === shellID)
        const spawnedThisCall = !existingShell || params.reset_shell === true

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
            reset: params.reset_shell === true,
            command: localEnvironment.command,
            explicitWorkdir: params.workdir ? cwd : undefined,
            timeoutMs: timeout,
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
                return wrapped.sandboxed && wrapped.backend !== "execution-capsule"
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
                      },
                    )
                  : ProcessSupervisor.spawnHostShell(spawnOpts),
              closeResources: spawnedThisCall ? closeSandboxNetwork : undefined,
            },
          })
          // If an already-running persistent shell was reused, close the unused per-call proxy immediately.
          if (!spawnedThisCall) {
            await closeSandboxNetwork().catch(() => undefined)
          }
          liveOutput.end()
          if (!res.timedOut && !res.aborted && res.cwd) {
            await assertBuildWriteDirectory(ctx, res.cwd, { kind: "cwd" }).catch(() => undefined)
            ShellSessionState.update(ctx.sessionID, {
              cwd: res.cwd,
              projectRoot: Instance.directory,
            })
          }
          const resultMetadata: string[] = [`persistent shell_id: ${shellID}`, `persistent shell cwd: ${res.cwd}`]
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
              pid: PersistentShellRegistry.list(ctx.sessionID).find((item) => item.shellID === shellID)?.pid ?? null,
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

        let ptyBackgroundHandle: ReturnType<typeof BackgroundProcessRegistry.register> | undefined
        let ptyOutput = ""
        let ptyExited = false
        let ptyExitCode: number | null = null
        let ptyTimedOut = false
        let ptyAborted = false
        let resolvePtyExited!: (code: number | null) => void
        const ptyExitedPromise = new Promise<number | null>((resolve) => {
          resolvePtyExited = resolve
        })

        const appendPty = (chunkText: string) => {
          const text = liveOutput.append("stdout", Buffer.from(chunkText, "utf8"))
          ptyOutput += text
          ptyBackgroundHandle?.append(text)
          outputObserver?.({ stream: "stdout", chunk: text, output: ptyOutput })
          const now = Date.now()
          if (
            !shouldPublishBashLiveProgress({
              now,
              lastPublishedAt: lastProgressAt,
              outputBytes: liveOutput.outputBytes,
              lastPublishedBytes: lastProgressBytes,
            })
          ) {
            return
          }
          lastProgressAt = now
          lastProgressBytes = liveOutput.outputBytes
          ctx.metadata({
            metadata: liveOutput.metadata(params.description),
          })
        }

        const ptyInfo = await PtyHost.startPrepared({
          command: {
            command: shell,
            args: shellArgsForCommand(shell, effectiveCommand),
            cwd,
            directory: Instance.directory,
            env: envRecordFromProcessEnv(childEnv),
          },
          cols: params.cols ?? 120,
          rows: params.rows ?? 40,
          title: params.description,
          setPrimary: false,
          onData: (_id, chunk) => appendPty(chunk),
          onExit: (_id, event) => {
            ptyExited = true
            ptyExitCode = event.exitCode
            ptyBackgroundHandle?.markExited(event.exitCode)
            resolvePtyExited(event.exitCode)
          },
        }).catch(async (error) => {
          await closeSandboxNetwork().catch(() => undefined)
          throw error
        })

        const ptyID = ptyInfo.id
        if (!ptyID) {
          await closeSandboxNetwork().catch(() => undefined)
          throw new Error("PTY session failed to allocate an identifier")
        }
        if (ptyInfo.status === "exited" && !ptyExited) {
          ptyExited = true
          ptyExitCode = ptyInfo.exitCode
          resolvePtyExited(ptyInfo.exitCode)
        }

        let ptyCleanupPromise: Promise<number | null> | undefined
        const disposePty = () => {
          if (!ptyCleanupPromise) {
            ptyCleanupPromise = (async () => {
              await PtyHost.remove({ id: ptyID }).catch(() => undefined)
              await closeSandboxNetwork().catch(() => undefined)
              return ptyExitCode
            })()
          }
          return ptyCleanupPromise
        }

        const attachPtyToBackgroundRegistry = (targetID: string) => {
          const registration = BackgroundProcessRegistry.register({
            id: targetID,
            sessionID: ctx.sessionID,
            pid: ptyInfo.pid ?? null,
            command: params.command,
            description: params.description,
            cwd,
            tty: true,
            writeInput: async (data, options) => {
              if (ptyExited) {
                throw new Error(`PTY process '${targetID}' has already exited.`)
              }
              if (data.length > 0) {
                PtyHost.inputPty({ id: ptyID, data })
              }
              if (options?.eof) {
                // Send EOT (Ctrl-D) on pseudo-terminals when EOF is requested.
                PtyHost.inputPty({ id: ptyID, data: "\u0004" })
              }
            },
            stop: () => disposePty(),
          })
          ptyBackgroundHandle = registration
          if (ptyOutput) registration.append(ptyOutput)
          const backgroundLease = params.leaseTimeout ?? DEFAULT_BASH_BACKGROUND_LEASE_MS
          let leaseTimer: ReturnType<typeof setTimeout> | undefined
          void ptyExitedPromise.then((code) => {
            registration.markExited(code)
            if (leaseTimer) clearTimeout(leaseTimer)
            void disposePty()
          })
          if (!ptyExited) {
            leaseTimer = setTimeout(() => {
              ptyTimedOut = true
              void registration.stop("lease timeout")
            }, backgroundLease)
            leaseTimer.unref?.()
          } else {
            registration.markExited(ptyExitCode)
          }
          return { registration, backgroundLease }
        }

        if (params.background) {
          const bgID = `bg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
          const { registration, backgroundLease } = attachPtyToBackgroundRegistry(bgID)
          const onAbort = () => {
            ptyAborted = true
            void registration.stop("abort")
          }
          if (ctx.abort.aborted) {
            ptyAborted = true
            await registration.stop("abort")
          }
          ctx.abort.addEventListener("abort", onAbort, { once: true })
          const readinessMs = Math.min(timeout, BASH_BACKGROUND_READINESS_MAX_MS)
          try {
            await Promise.race([
              ptyExitedPromise.then(() => undefined),
              new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, readinessMs)
                timer.unref?.()
              }),
            ])
            if (ptyExited || ptyAborted || ptyTimedOut) {
              await disposePty()
            }
          } finally {
            ctx.abort.removeEventListener("abort", onAbort)
          }
          if (ptyExited) liveOutput.end()
          const metaLines = ptyExited
            ? [
                `background process_id: ${bgID}`,
                `tty: true (xterm-256color)`,
                `background PTY exited before readiness window (exit=${ptyExitCode})`,
                "background process is settled; no stop is required",
              ]
            : [
                `background process_id: ${bgID}`,
                `tty: true (xterm-256color, pid=${ptyInfo.pid ?? "unknown"})`,
                `background process lease timeout: ${backgroundLease} ms`,
                `use the 'process' tool with action='output', 'input', or 'stop' and process_id='${bgID}' to drive this interactive PTY`,
              ]
          const formatted = shellResultOutput(liveOutput.result, ptyExited ? ptyExitCode : null, metaLines)
          return {
            title: params.description,
            metadata: {
              refused: false as boolean,
              command: params.command,
              output: bashMetadataOutput(formatted),
              output_bytes: liveOutput.outputBytes,
              exit: ptyExited ? ptyExitCode : null,
              pid: ptyInfo.pid ?? null,
              process_id: bgID as string | null,
              background: true,
              yielded: false,
              tty: true,
              shell_id: null as string | null,
              description: params.description,
            },
            output: formatted,
          }
        }

        if (canYieldToBackground) {
          const yieldMs = params.yield_time_ms!
          let yieldDeadline: ToolExecutionDeadline | undefined
          let yieldObservation: AsyncDisposable | undefined
          let onAbort: (() => void) | undefined
          let yielded = false
          try {
            yieldDeadline = createToolExecutionDeadline({
              timeoutMs: Math.ceil(yieldMs + 2_000),
              settlementMs: ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS,
              signal: ctx.abort,
            })
            yieldObservation = await observeToolExecutionDeadline(ctx.extra, yieldDeadline)
            onAbort = () => {
              ptyAborted = true
              void disposePty()
            }
            ctx.abort.addEventListener("abort", onAbort, { once: true })
            if (ctx.abort.aborted) onAbort()

            let yieldTimer: ReturnType<typeof setTimeout> | undefined
            const outcome = await Promise.race([
              ptyExitedPromise.then((code) => ({ kind: "exited" as const, code })),
              new Promise<{ kind: "yield" }>((resolve) => {
                yieldTimer = setTimeout(() => resolve({ kind: "yield" }), yieldMs)
                yieldTimer.unref?.()
              }),
            ]).finally(() => {
              if (yieldTimer) clearTimeout(yieldTimer)
            })

            if (outcome.kind === "yield" && !ctx.abort.aborted && !ptyExited) {
              yielded = true
            } else {
              await disposePty()
            }
          } finally {
            if (onAbort) ctx.abort.removeEventListener("abort", onAbort)
            yieldDeadline?.[Symbol.dispose]()
            await yieldObservation?.[Symbol.asyncDispose]()
          }

          if (yielded) {
            const bgID = `bg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
            const { backgroundLease } = attachPtyToBackgroundRegistry(bgID)
            const yieldMeta = [
              `background process_id: ${bgID}`,
              `tty: true (xterm-256color)`,
              `PTY command yielded to background after ${yieldMs} ms and continues running (pid=${ptyInfo.pid ?? "unknown"}, stdin_open=true)`,
              `background process lease timeout: ${backgroundLease} ms`,
              `use the 'process' tool with action='output' (wait_ms), action='input' (stdin/keystrokes), or action='stop' and process_id='${bgID}'`,
            ]
            const formatted = shellResultOutput(liveOutput.result, null, yieldMeta)
            return {
              title: params.description,
              metadata: {
                refused: false as boolean,
                command: params.command,
                output: bashMetadataOutput(formatted),
                output_bytes: liveOutput.outputBytes,
                exit: null as number | null,
                pid: ptyInfo.pid ?? null,
                process_id: bgID as string | null,
                background: true,
                yielded: true,
                tty: true,
                shell_id: null as string | null,
                description: params.description,
              },
              output: formatted,
            }
          }

          liveOutput.end()
          const metaLines: string[] = ["tty: true (xterm-256color)"]
          if (ptyAborted) metaLines.push("User aborted the command")
          const cleanResult = captureMarker
            ? ShellSessionState.extractAndApply({
                sessionID: ctx.sessionID,
                stdout: liveOutput.result,
                marker: captureMarker,
                baselineEnv: childEnv,
                projectRoot: Instance.directory,
              }).cleanStdout
            : liveOutput.result
          const formatted = shellResultOutput(cleanResult, ptyExitCode, metaLines)
          return {
            title: params.description,
            metadata: {
              refused: false as boolean,
              command: params.command,
              output: bashMetadataOutput(formatted),
              output_bytes: liveOutput.outputBytes,
              exit: ptyExitCode,
              pid: null as number | null,
              process_id: null as string | null,
              background: false,
              yielded: false,
              tty: true,
              shell_id: null as string | null,
              description: params.description,
            },
            output: formatted,
          }
        }

        let fgDeadline: ToolExecutionDeadline | undefined
        let fgObservation: AsyncDisposable | undefined
        let fgAbortHandler: (() => void) | undefined
        try {
          fgDeadline = createToolExecutionDeadline({
            timeoutMs: Math.ceil(timeout + 100),
            settlementMs: ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS,
            signal: ctx.abort,
          })
          fgAbortHandler = () => {
            if (fgDeadline?.signal.reason === fgDeadline?.timeoutReason) {
              ptyTimedOut = true
            } else {
              ptyAborted = true
            }
            void disposePty()
            resolvePtyExited(ptyExitCode)
          }
          fgDeadline.signal.addEventListener("abort", fgAbortHandler, { once: true })
          fgObservation = await observeToolExecutionDeadline(ctx.extra, fgDeadline)
          if (fgDeadline.signal.aborted) fgAbortHandler()
          await ptyExitedPromise
        } finally {
          if (fgAbortHandler) fgDeadline?.signal.removeEventListener("abort", fgAbortHandler)
          await disposePty()
          fgDeadline?.[Symbol.dispose]()
          await fgObservation?.[Symbol.asyncDispose]()
        }
        liveOutput.end()
        const ptyMeta: string[] = ["tty: true (xterm-256color)"]
        if (ptyTimedOut) ptyMeta.push(`bash tool terminated PTY command after exceeding timeout ${timeout} ms`)
        if (ptyAborted) ptyMeta.push("User aborted the command")
        const cleanResult = captureMarker
          ? ShellSessionState.extractAndApply({
              sessionID: ctx.sessionID,
              stdout: liveOutput.result,
              marker: captureMarker,
              baselineEnv: childEnv,
              projectRoot: Instance.directory,
            }).cleanStdout
          : liveOutput.result
        const formatted = shellResultOutput(cleanResult, ptyExitCode, ptyMeta)
        return {
          title: params.description,
          metadata: {
            refused: false as boolean,
            command: params.command,
            output: bashMetadataOutput(formatted),
            output_bytes: liveOutput.outputBytes,
            exit: ptyExitCode,
            pid: null as number | null,
            process_id: null as string | null,
            background: false,
            yielded: false,
            tty: true,
            shell_id: null as string | null,
            description: params.description,
          },
          output: formatted,
        }
      }
      const processOptions = {
        command: effectiveCommand,
        shell,
        env: childEnv,
        stdin: keepStdinAndDescendantsAlive ? ("pipe" as const) : ("ignore" as const),
        terminateChildrenOnRootExit: !keepStdinAndDescendantsAlive,
      }
      const supervisor = await (executionAuthority.kind === "task"
        ? ProcessSupervisor.spawnTaskShell({ taskID: executionAuthority.taskID, cwd }, processOptions)
        : ProcessSupervisor.spawnHostShell({ ...processOptions, cwd })).catch(async (error) => {
        await closeSandboxNetwork().catch(() => undefined)
        log.error("spawn shell failed", { ...spawnDiagnostics, error })
        throw error
      })

      let output = ""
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
      const append = (stream: "stdout" | "stderr", chunk: Buffer) => {
        const text = liveOutput.append(stream, chunk)
        output += text
        backgroundHandle?.append(text)
        outputObserver?.({ stream, chunk: text, output })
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
        })
        backgroundHandle = registration
        if (output) backgroundHandle.append(output)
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
        output = shellResultOutput(liveOutput.result, exited ? exitCode : null, resultMetadata)
        return {
          title: params.description,
          metadata: {
            refused: false as boolean,
            command: params.command,
            output: bashMetadataOutput(output),
            output_bytes: liveOutput.outputBytes,
            exit: exited ? exitCode : null,
            pid: supervisor.pid ?? null,
            process_id: backgroundProcessID as string | null,
            background: true,
            yielded: false,
            tty: false,
            shell_id: null as string | null,
            description: params.description,
          },
          output,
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
          output = shellResultOutput(liveOutput.result, null, yieldMetadata)
          return {
            title: params.description,
            metadata: {
              refused: false as boolean,
              command: params.command,
              output: bashMetadataOutput(output),
              output_bytes: liveOutput.outputBytes,
              exit: null as number | null,
              pid: supervisor.pid ?? null,
              process_id: backgroundProcessID as string | null,
              background: true,
              yielded: true,
              tty: false,
              shell_id: null as string | null,
              description: params.description,
            },
            output,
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
        output += liveOutput.end()
        const resultMetadata: string[] = []
        if (aborted) resultMetadata.push("User aborted the command")
        const finalResult = captureMarker
          ? ShellSessionState.extractAndApply({
              sessionID: ctx.sessionID,
              stdout: liveOutput.result,
              marker: captureMarker,
              baselineEnv: childEnv,
              projectRoot: Instance.directory,
            }).cleanStdout
          : liveOutput.result
        output = shellResultOutput(finalResult, exitCode, resultMetadata)
        return {
          title: params.description,
          metadata: {
            refused: false as boolean,
            command: params.command,
            output: bashMetadataOutput(output),
            output_bytes: liveOutput.outputBytes,
            exit: exitCode,
            pid: null as number | null,
            process_id: null as string | null,
            background: false,
            yielded: false,
            tty: false,
            shell_id: null as string | null,
            description: params.description,
          },
          output,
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
      output += liveOutput.end()

      const resultMetadata: string[] = []

      if (shouldAppendForegroundLifecycleHint && canAppendForegroundLifecycleHint(output)) {
        resultMetadata.push(...foregroundLifecycleHint(timeout))
      }

      if (timedOut) {
        resultMetadata.push(`bash tool terminated command after exceeding timeout ${timeout} ms`)
      }

      if (aborted) {
        resultMetadata.push("User aborted the command")
      }

      const finalResult = captureMarker
        ? ShellSessionState.extractAndApply({
            sessionID: ctx.sessionID,
            stdout: liveOutput.result,
            marker: captureMarker,
            baselineEnv: childEnv,
            projectRoot: Instance.directory,
          }).cleanStdout
        : liveOutput.result

      output = shellResultOutput(finalResult, exitCode, resultMetadata)

      return {
        title: params.description,
        metadata: {
          refused: false as boolean,
          command: params.command,
          output: bashMetadataOutput(output),
          output_bytes: liveOutput.outputBytes,
          exit: exitCode,
          pid: null as number | null,
          process_id: null as string | null,
          background: false,
          yielded: false,
          tty: false,
          shell_id: null as string | null,
          description: params.description,
        },
        output,
      }
    },
  }
})

function disposeSyntaxTree(tree: unknown): void {
  const disposable = tree as { delete?: () => void }
  disposable.delete?.()
}
