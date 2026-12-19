import { Flag } from "@/flag/flag"
import type { Config } from "@/config/config"
import { Sandbox, type SandboxMode } from "@/sandbox"
import { lazy } from "@opencorvus-ai/util/lazy"
import { Filesystem } from "@/util/filesystem"
import path from "path"
import { which } from "@/util/which"
import { PidGuard } from "./pid-guard"
import { ProcessSupervisor } from "./process-supervisor"
import { awaitWithAbort } from "@/util/abort"

const MAX_TIMER_DELAY_MS = 2_147_483_647

/** Arm a wall-clock deadline timer without 32-bit setTimeout overflow. */
export function armDeadlineTimer(deadlineAt: number, onExpire: () => void, unref = false): () => void {
  let active = true
  let timer: ReturnType<typeof setTimeout> | undefined
  const arm = () => {
    if (!active) return
    const remaining = deadlineAt - Date.now()
    if (remaining <= MAX_TIMER_DELAY_MS) {
      timer = setTimeout(() => {
        if (!active) return
        active = false
        timer = undefined
        onExpire()
      }, Math.max(0, remaining))
    } else {
      timer = setTimeout(arm, MAX_TIMER_DELAY_MS)
    }
    if (unref) timer.unref?.()
  }
  arm()
  return () => {
    active = false
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }
}

export namespace Shell {
  export interface RunOptions {
    cwd?: string
    env?: NodeJS.ProcessEnv
    /** Hard wall-clock timeout (ms). Process killed after this regardless of activity. */
    timeoutMs?: number
    /** Shared absolute deadline for setup, execution, drain, and cleanup. */
    deadlineAt?: number
    abort?: AbortSignal
  }

  export interface RunResult {
    exitCode: number
    stdout: string
    stderr: string
    /** Exact child-process bytes, preserved across arbitrary UTF-8 chunk boundaries. */
    stdoutBytes: Uint8Array
    stderrBytes: Uint8Array
    /** True when hard wall-clock timeoutMs was reached. */
    timedOut: boolean
    aborted: boolean
    /** Diagnostic PID of the supervised shell root. Cleanup is owned by the
     * process supervisor, not by later PID-tree commands. */
    pid?: number
  }

  function firstExisting(paths: Array<string | null | undefined>) {
    for (const item of paths) {
      if (!item) continue
      if (Filesystem.stat(item)?.size) return item
    }
  }

  function gitBashCandidates() {
    const fromGit = (() => {
      const git = which("git")
      if (!git) return []
      const gitDir = path.dirname(git)
      return [path.resolve(gitDir, "..", "bin", "bash.exe"), path.resolve(gitDir, "..", "usr", "bin", "bash.exe")]
    })()

    const installRoots = [
      process.env.ProgramW6432,
      process.env.ProgramFiles,
      process.env["ProgramFiles(x86)"],
      process.env.LocalAppData,
      process.env.ChocolateyInstall,
    ].filter((value): value is string => Boolean(value))

    const fromCommonInstalls = installRoots.flatMap((root) => [
      path.join(root, "Git", "bin", "bash.exe"),
      path.join(root, "Git", "usr", "bin", "bash.exe"),
    ])

    const genericBash = [which("bash.exe"), which("bash")].filter((item): item is string => {
      if (!item) return false
      return !item.toLowerCase().endsWith("\\windows\\system32\\bash.exe")
    })

    return [...fromGit, ...fromCommonInstalls, ...genericBash]
  }

  type ShellSpawner = (options: ProcessSupervisor.SpawnOptions) => Promise<ProcessSupervisor.Handle>

  async function runWithSpawner(command: string, opts: RunOptions, spawnShell: ShellSpawner): Promise<RunResult> {
    const timeoutMs = typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) ? opts.timeoutMs : undefined
    const deadlineAt = Math.min(
      opts.deadlineAt ?? Number.POSITIVE_INFINITY,
      timeoutMs !== undefined ? Date.now() + Math.max(0, timeoutMs) : Number.POSITIVE_INFINITY,
    )
    const cleanupDeadlineAt = Number.isFinite(deadlineAt)
      ? deadlineAt + ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS
      : undefined
    const controller = new AbortController()
    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let timedOut = false
    let aborted = false
    const abortFromCaller = () => {
      aborted = true
      controller.abort(opts.abort?.reason)
    }
    if (opts.abort?.aborted) abortFromCaller()
    else opts.abort?.addEventListener("abort", abortFromCaller, { once: true })
    const cancelTimer = Number.isFinite(deadlineAt)
      ? armDeadlineTimer(deadlineAt, () => {
          timedOut = true
          controller.abort(new DOMException("Shell.run deadline exceeded", "TimeoutError"))
        })
      : undefined

    let supervisor: ProcessSupervisor.Handle | undefined
    let primaryError: unknown
    try {
      const shell = acceptable()
      const guardEnv = await awaitWithAbort(PidGuard.env(shell), controller.signal)
      supervisor = await spawnShell({
        command,
        terminateChildrenOnRootExit: true,
        shell,
        cwd: opts.cwd,
        env: { ...process.env, ...opts.env, ...guardEnv },
        signal: controller.signal,
        deadlineAt,
      })

      let terminationPromise: Promise<number> | undefined
      let resolveTerminationRequested: ((promise: Promise<number>) => void) | undefined
      const terminationRequested = new Promise<Promise<number>>((resolve) => {
        resolveTerminationRequested = resolve
      })
      const requestTermination = (reason: string) => {
        if (!terminationPromise) {
          terminationPromise = ProcessSupervisor.terminateAndWaitForExit(supervisor!, `Shell.run ${reason}`, {
            deadlineAt: cleanupDeadlineAt,
          })
          terminationPromise.catch(() => undefined)
          resolveTerminationRequested?.(terminationPromise)
        }
        return terminationPromise
      }

      supervisor.stdout?.on("data", (chunk) => {
        stdoutChunks.push(Buffer.from(chunk))
      })
      supervisor.stderr?.on("data", (chunk) => {
        stderrChunks.push(Buffer.from(chunk))
      })

      const abortHandler = () => requestTermination(timedOut ? "timeout" : "abort")
      controller.signal.addEventListener("abort", abortHandler, { once: true })
      if (controller.signal.aborted) abortHandler()
      const exitCode = await Promise.race([supervisor.exited, terminationRequested.then((cleanup) => cleanup)])
      if (terminationPromise) {
        await terminationPromise
      }
      if (cleanupDeadlineAt === undefined) {
        await supervisor.outputSettled
      } else {
        await ProcessSupervisor.awaitWithTimeout(
          supervisor.outputSettled,
          Math.max(1, cleanupDeadlineAt - Date.now()),
          "Shell.run output did not settle before the absolute cleanup deadline",
        )
      }
      controller.signal.removeEventListener("abort", abortHandler)
      const stdoutBytes = Buffer.concat(stdoutChunks)
      const stderrBytes = Buffer.concat(stderrChunks)
      return {
        exitCode,
        stdout: stdoutBytes.toString("utf8"),
        stderr: stderrBytes.toString("utf8"),
        stdoutBytes,
        stderrBytes,
        timedOut,
        aborted,
        pid: supervisor.pid,
      }
    } catch (error) {
      primaryError = error
      throw error
    } finally {
      cancelTimer?.()
      opts.abort?.removeEventListener("abort", abortFromCaller)
      if (supervisor) {
        try {
          await ProcessSupervisor.disposeAndWaitForExit(supervisor, "Shell.run", { deadlineAt: cleanupDeadlineAt })
        } catch (error) {
          if (primaryError) {
            throw ProcessSupervisor.combineFailures("Shell.run execution and disposal failed", [primaryError, error])
          }
          throw error
        }
      }
    }
  }

  export function runHost(command: string, opts: RunOptions = {}): Promise<RunResult> {
    return runWithSpawner(command, opts, ProcessSupervisor.spawnHostShell)
  }

  export function runTask(
    identity: ProcessSupervisor.TaskProcessIdentity,
    command: string,
    opts: Omit<RunOptions, "cwd"> = {},
  ): Promise<RunResult> {
    return runWithSpawner(command, { ...opts, cwd: identity.cwd }, (spawnOptions) => {
      const { cwd: _cwd, ...taskOptions } = spawnOptions
      return ProcessSupervisor.spawnTaskShell(identity, taskOptions)
    })
  }

  export interface LaunchResult {
    pid: number
    address?: string
    initialOutput: string
    exited: Promise<void>
  }

  /**
   * Launch a long-running process in the background.
   *
   * Spawns the process, collects initial output for `outputSniffMs` to detect
   * the address/port, then unrefs the supervisor so it keeps running under the
   * same ownership boundary. Returns the diagnostic PID and detected address.
   */
  export interface LaunchOptions {
    cwd?: string
    env?: NodeJS.ProcessEnv
    outputSniffMs?: number
    leaseMs?: number
    /** Shared absolute deadline for setup and the background process lease. */
    deadlineAt?: number
    abort?: AbortSignal
  }

  async function launchWithSpawner(
    command: string,
    opts: LaunchOptions,
    spawnShell: ShellSpawner,
  ): Promise<LaunchResult> {
    const { cwd, env, outputSniffMs = 8000, leaseMs } = opts
    const deadlineAt = Math.min(
      opts.deadlineAt ?? Number.POSITIVE_INFINITY,
      typeof leaseMs === "number" && Number.isFinite(leaseMs) ? Date.now() + Math.max(0, leaseMs) : Number.POSITIVE_INFINITY,
    )
    const controller = new AbortController()
    const abortFromCaller = () => controller.abort(opts.abort?.reason)
    if (opts.abort?.aborted) abortFromCaller()
    else opts.abort?.addEventListener("abort", abortFromCaller, { once: true })
    const cancelLeaseTimer = Number.isFinite(deadlineAt)
      ? armDeadlineTimer(deadlineAt, () =>
          controller.abort(new DOMException("Shell.launch deadline exceeded", "TimeoutError")),
        )
      : undefined
    const shell = acceptable()
    let supervisor: ProcessSupervisor.Handle
    try {
      const guardEnv = await awaitWithAbort(PidGuard.env(shell), controller.signal)
      supervisor = await spawnShell({
        command,
        shell,
        cwd,
        env: { ...process.env, ...env, ...guardEnv },
        signal: controller.signal,
        deadlineAt,
      })
    } catch (error) {
      cancelLeaseTimer?.()
      opts.abort?.removeEventListener("abort", abortFromCaller)
      throw error
    }

    let initialOutput = ""
    let processSettled = false
    let finishSniff: (() => void) | undefined
    supervisor.stdout?.on("data", (chunk: Buffer) => {
      initialOutput += chunk.toString()
    })
    supervisor.stderr?.on("data", (chunk: Buffer) => {
      initialOutput += chunk.toString()
    })
    const processOutcome = supervisor.exited.then(
      (code) => {
        processSettled = true
        finishSniff?.()
        return { code } as const
      },
      (error) => {
        processSettled = true
        finishSniff?.()
        return { error } as const
      },
    )

    let disposePromise: Promise<number> | undefined
    let disposeReason: string | undefined
    let resolveDisposeRequested: (() => void) | undefined
    const disposeRequested = new Promise<void>((resolve) => {
      resolveDisposeRequested = resolve
    })
    const requestDispose = (reason: string) => {
      if (!disposePromise) {
        disposeReason = reason
        disposePromise = ProcessSupervisor.disposeAndWaitForExit(supervisor, `Shell.launch ${reason}`, {
          deadlineAt: Number.isFinite(deadlineAt)
            ? deadlineAt + ProcessSupervisor.TERMINATION_CLEANUP_TIMEOUT_MS
            : undefined,
        })
        void disposePromise.catch(() => undefined)
        resolveDisposeRequested?.()
      }
      return disposePromise
    }

    let aborted = false
    const abortHandler = () => {
      aborted = true
      requestDispose("abort")
      finishSniff?.()
    }
    controller.signal.addEventListener("abort", abortHandler, { once: true })
    if (controller.signal.aborted) abortHandler()

    await new Promise<void>((resolve) => {
      let finished = false
      const timer = setTimeout(
        () => finishSniff?.(),
        Math.max(0, Math.min(outputSniffMs, deadlineAt - Date.now())),
      )
      const done = () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        resolve()
      }
      finishSniff = done
      if (processSettled || aborted) done()
    })
    finishSniff = undefined

    const throwAfterDispose = async (primary: unknown, reason: string): Promise<never> => {
      try {
        await requestDispose(reason)
      } catch (cleanupError) {
        throw ProcessSupervisor.combineFailures(`Shell.launch ${reason} and disposal failed`, [primary, cleanupError])
      }
      throw primary
    }

    if (aborted) {
      controller.signal.removeEventListener("abort", abortHandler)
      cancelLeaseTimer?.()
      opts.abort?.removeEventListener("abort", abortFromCaller)
      await throwAfterDispose(new Error(`Process launch aborted. Output:\n${initialOutput.slice(0, 1000)}`), "abort")
    }

    if (processSettled) {
      controller.signal.removeEventListener("abort", abortHandler)
      cancelLeaseTimer?.()
      opts.abort?.removeEventListener("abort", abortFromCaller)
      const outcome = await processOutcome
      const immediate = new Error(`Process exited immediately after launch. Output:\n${initialOutput.slice(0, 1000)}`)
      const primary =
        "error" in outcome
          ? ProcessSupervisor.combineFailures("Shell.launch process failed immediately", [immediate, outcome.error])
          : immediate
      await throwAfterDispose(primary, "immediate exit")
    }

    const lifecyclePromise = (async () => {
      await Promise.race([processOutcome.then(() => undefined), disposeRequested])
      await requestDispose(disposeReason ?? "natural exit")
    })().finally(() => {
      cancelLeaseTimer?.()
      controller.signal.removeEventListener("abort", abortHandler)
      opts.abort?.removeEventListener("abort", abortFromCaller)
    })
    void lifecyclePromise.catch(() => undefined)
    supervisor.unref()

    const address = detectLaunchAddress(initialOutput)
    return { pid: supervisor.pid, address, initialOutput: initialOutput.slice(0, 2000), exited: lifecyclePromise }
  }

  export function launchHost(command: string, opts: LaunchOptions = {}): Promise<LaunchResult> {
    return launchWithSpawner(command, opts, ProcessSupervisor.spawnHostShell)
  }

  export function launchTask(
    identity: ProcessSupervisor.TaskProcessIdentity,
    command: string,
    opts: Omit<LaunchOptions, "cwd"> = {},
  ): Promise<LaunchResult> {
    return launchWithSpawner(command, { ...opts, cwd: identity.cwd }, (spawnOptions) => {
      const { cwd: _cwd, ...taskOptions } = spawnOptions
      return ProcessSupervisor.spawnTaskShell(identity, taskOptions)
    })
  }

  export function detectLaunchAddress(output: string): string | undefined {
    const urlMatch = output.match(/https?:\/\/[^\s\n"'><,]+/)
    if (urlMatch) {
      const candidate = urlMatch[0].replace(/[).,;:!?]+$/, "").replace(/\/$/, "")
      try {
        const parsed = new URL(candidate)
        if (parsed.protocol === "http:" || parsed.protocol === "https:") return candidate
      } catch {}
    }
    const hostPortMatch = output.match(/(?:localhost|0\.0\.0\.0|127\.0\.0\.1):(\d{1,5})\b/)
    if (hostPortMatch) {
      const port = Number(hostPortMatch[1])
      if (port >= 1 && port <= 65535) return `http://${hostPortMatch[0]}`
    }
    return undefined
  }

  const BLACKLIST = new Set(["fish", "nu"])

  export function isBlacklistedShell(shell: string, platform: NodeJS.Platform = process.platform): boolean {
    const base = (platform === "win32" ? path.win32.basename(shell) : path.basename(shell))
      .replace(/\.exe$/i, "")
      .toLowerCase()
    return BLACKLIST.has(base)
  }

  function platformDefault() {
    if (process.platform === "win32") {
      const bash = firstExisting([Flag.OPENCORVUS_GIT_BASH_PATH, ...gitBashCandidates()])
      if (bash) return bash
      return process.env.COMSPEC || "cmd.exe"
    }
    if (process.platform === "darwin") {
      const zsh = which("zsh")
      if (zsh) return zsh
      return "/bin/zsh"
    }
    const bash = which("bash")
    if (bash) return bash
    const sh = which("sh")
    if (sh) return sh
    return "/bin/sh"
  }

  export function fromEnv(shell: string | undefined, platform: NodeJS.Platform): string | undefined {
    if (!shell) return undefined
    if (platform === "win32") {
      const base = path.win32.basename(shell).toLowerCase()
      if (base === "powershell.exe" || base === "pwsh.exe" || base === "cmd.exe") return undefined
    }
    return shell
  }

  /** A low-integrity MSYS process cannot join the object directory of an
   * ordinary Git Bash process from the same installation. Select a native
   * shell before rendering the tool or parsing its command, never on retry. */
  export function forTool(workspaceRoot: string, config?: Pick<Config.Info, "sandbox" | "security_preset">) {
    return forPolicy(Sandbox.resolvePolicy(workspaceRoot, {
      config: config?.sandbox,
      securityPreset: config?.security_preset,
    }).mode)
  }

  export function forPolicy(mode: SandboxMode) {
    if (process.platform !== "win32" || mode !== "read-only") {
      return { shell: acceptable(), supportsTty: process.platform !== "win32" || mode === "full-access" }
    }
    const windows = process.env.SystemRoot
    if (!windows) throw new Error("SystemRoot is required for the Windows read-only shell")
    return { shell: path.join(windows, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"), supportsTty: false }
  }

  export const preferred = lazy(() => {
    const s = fromEnv(process.env.SHELL, process.platform)
    if (s) return s
    return platformDefault()
  })

  export const acceptable = lazy(() => {
    const s = fromEnv(process.env.SHELL, process.platform)
    if (s && !isBlacklistedShell(s, process.platform)) return s
    return platformDefault()
  })
}
