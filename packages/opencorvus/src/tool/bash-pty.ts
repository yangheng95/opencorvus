import path from "path"
import { randomUUID } from "node:crypto"
import { shellResultOutput, type ShellTermination } from "@opencorvus-ai/util/shell-result"
import { Instance } from "@/project/instance"
import { PtyHost } from "@/pty/host"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { ShellOutputAccumulator, shellMetadataOutput } from "@/shell/output"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { BASH_BACKGROUND_READINESS_MAX_MS, DEFAULT_BASH_BACKGROUND_LEASE_MS } from "@/shell/timeout"
import { ProcessOutput } from "@/shell/process-output"
import type { Tool } from "./tool"
import {
  createToolExecutionDeadline,
  observeToolExecutionDeadline,
  type ToolExecutionDeadline,
} from "./execution-deadline"

export interface ExecuteBashPtyInput {
  ctx: Tool.Context
  shell: string
  cwd: string
  command: string
  effectiveCommand: string
  description: string
  timeout: number
  background?: boolean
  leaseTimeout?: number
  yieldTimeMs?: number
  cols?: number
  rows?: number
  childEnv: NodeJS.ProcessEnv
  closeSandboxNetwork: () => Promise<void>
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

/**
 * Dedicated Pseudo-Terminal (PTY) driver for `BashTool` (`tty: true`).
 * Supports interactive foreground execution, `yield_time_ms` live handoff to
 * `BackgroundProcessRegistry`, and explicit `background: true` PTY sessions
 * controllable via `ProcessTool`.
 */
export async function executeBashPty(input: ExecuteBashPtyInput) {
  const {
    ctx,
    shell,
    cwd,
    command,
    effectiveCommand,
    description,
    timeout,
    background,
    leaseTimeout,
    yieldTimeMs,
    cols,
    rows,
    childEnv,
    closeSandboxNetwork,
  } = input

  const canYieldToBackground = !background && yieldTimeMs !== undefined
  const liveOutput = new ShellOutputAccumulator()
  ctx.metadata({ metadata: liveOutput.metadata(description) })
  const outputObserver =
    typeof ctx.extra?.bashOutputObserver === "function"
      ? (ctx.extra.bashOutputObserver as (ev: { stream: "stdout" | "stderr"; chunk: string; output: string }) => void)
      : undefined

  let ptyBackgroundHandle: ReturnType<typeof BackgroundProcessRegistry.register> | undefined
  const processOutput = background || canYieldToBackground || outputObserver ? new ProcessOutput() : undefined
  let handedOffToBackground = false
  let ptyExited = false
  let ptyExitCode: number | null = null
  let termination: ShellTermination | undefined
  let resolvePtyExited!: (code: number | null) => void
  const ptyExitedPromise = new Promise<number | null>((resolve) => {
    resolvePtyExited = resolve
  })

  const appendPty = (chunkText: string) => {
    const text = handedOffToBackground ? chunkText : liveOutput.append("stdout", Buffer.from(chunkText, "utf8"))
    processOutput?.append(text)
    if (handedOffToBackground) return
    outputObserver?.({ stream: "stdout", chunk: text, output: processOutput!.text() })
    const metadata = liveOutput.takeProgress(description)
    if (metadata) ctx.metadata({ metadata })
  }

  const ptyInfo = await PtyHost.startPrepared({
    command: {
      command: shell,
      args: shellArgsForCommand(shell, effectiveCommand),
      cwd,
      directory: Instance.directory,
      env: envRecordFromProcessEnv(childEnv),
    },
    cols: cols ?? 120,
    rows: rows ?? 40,
    title: description,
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

  const invocationDirectory = Instance.directory
  const attachPtyToBackgroundRegistry = (targetID: string) => {
    const registration = BackgroundProcessRegistry.register({
      id: targetID,
      output: processOutput,
      sessionID: ctx.sessionID,
      pid: ptyInfo.pid ?? null,
      command,
      description,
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
      onExited: event => handedOffToBackground
        ? BackgroundWakeup.notifyProcessSettled({ directory: invocationDirectory, originMessageID: ctx.messageID, event })
        : undefined,
    })
    ptyBackgroundHandle = registration
    const backgroundLease = leaseTimeout ?? DEFAULT_BASH_BACKGROUND_LEASE_MS
    let leaseTimer: ReturnType<typeof setTimeout> | undefined
    void ptyExitedPromise.then((code) => {
      registration.markExited(code)
      if (leaseTimer) clearTimeout(leaseTimer)
      void disposePty()
    })
    if (!ptyExited) {
      leaseTimer = setTimeout(() => {
        if (!ptyExited) termination ??= "timeout"
        void registration.stop("lease timeout")
      }, backgroundLease)
      leaseTimer.unref?.()
    } else {
      registration.markExited(ptyExitCode)
    }
    return { registration, backgroundLease }
  }

  if (background) {
    const bgID = `bg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
    const { registration, backgroundLease } = attachPtyToBackgroundRegistry(bgID)
    const onAbort = () => {
      if (!ptyExited) termination ??= "cancelled"
      void registration.stop("abort")
    }
    if (ctx.abort.aborted) {
      if (!ptyExited) termination ??= "cancelled"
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
      if (ptyExited || termination) {
        await disposePty()
      }
    } finally {
      ctx.abort.removeEventListener("abort", onAbort)
    }
    if (ptyExited) liveOutput.end()
    const capturedResult = liveOutput.result
    const capturedBytes = liveOutput.outputBytes
    if (!ptyExited) {
      handedOffToBackground = true
      liveOutput.detach()
    }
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
    if (termination === "timeout") metaLines.push("background PTY exceeded lease before readiness window")
    if (termination === "cancelled") metaLines.push("background PTY aborted before readiness window")
    const formatted = shellResultOutput(capturedResult, ptyExited ? ptyExitCode : null, metaLines)
    return {
      title: description,
      metadata: {
        refused: false as boolean,
        command,
        output: shellMetadataOutput(formatted),
        output_bytes: capturedBytes,
        exit: ptyExited ? ptyExitCode : null,
        ...(termination && { termination }),
        pid: ptyInfo.pid ?? null,
        process_id: bgID as string | null,
        background: true,
        yielded: false,
        tty: true,
        shell_id: null as string | null,
        description,
      },
      output: formatted,
    }
  }

  if (canYieldToBackground) {
    const yieldMs = yieldTimeMs!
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
        if (!ptyExited) termination ??= "cancelled"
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
      handedOffToBackground = true
      const { backgroundLease } = attachPtyToBackgroundRegistry(bgID)
      const yieldMeta = [
        `background process_id: ${bgID}`,
        `tty: true (xterm-256color)`,
        `PTY command yielded to background after ${yieldMs} ms and continues running (pid=${ptyInfo.pid ?? "unknown"}, stdin_open=true)`,
        `background process lease timeout: ${backgroundLease} ms`,
        `use the 'process' tool with action='output' (wait_ms), action='input' (stdin/keystrokes), or action='stop' and process_id='${bgID}'`,
      ]
      const capturedResult = liveOutput.result
      const capturedBytes = liveOutput.outputBytes
      liveOutput.detach()
      const formatted = shellResultOutput(capturedResult, null, yieldMeta)
      return {
        title: description,
        metadata: {
          refused: false as boolean,
          command,
          output: shellMetadataOutput(formatted),
          output_bytes: capturedBytes,
          exit: null as number | null,
          pid: ptyInfo.pid ?? null,
          process_id: bgID as string | null,
          background: true,
          yielded: true,
          tty: true,
          shell_id: null as string | null,
          description,
        },
        output: formatted,
      }
    }

    liveOutput.end()
    const metaLines: string[] = ["tty: true (xterm-256color)"]
    if (termination === "cancelled") metaLines.push("User aborted the command")
    const formatted = shellResultOutput(liveOutput.result, ptyExitCode, metaLines)
    return {
      title: description,
      metadata: {
        refused: false as boolean,
        command,
        output: shellMetadataOutput(formatted),
        output_bytes: liveOutput.outputBytes,
        exit: ptyExitCode,
        ...(termination && { termination }),
        pid: null as number | null,
        process_id: null as string | null,
        background: false,
        yielded: false,
        tty: true,
        shell_id: null as string | null,
        description,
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
      if (!ptyExited) termination ??= fgDeadline?.signal.reason === fgDeadline?.timeoutReason ? "timeout" : "cancelled"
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
  if (termination === "timeout") ptyMeta.push(`bash tool terminated PTY command after exceeding timeout ${timeout} ms`)
  if (termination === "cancelled") ptyMeta.push("User aborted the command")
  const formatted = shellResultOutput(liveOutput.result, ptyExitCode, ptyMeta)
  return {
    title: description,
    metadata: {
      refused: false as boolean,
      command,
      output: shellMetadataOutput(formatted),
      output_bytes: liveOutput.outputBytes,
      exit: ptyExitCode,
      ...(termination && { termination }),
      pid: null as number | null,
      process_id: null as string | null,
      background: false,
      yielded: false,
      tty: true,
      shell_id: null as string | null,
      description,
    },
    output: formatted,
  }
}
