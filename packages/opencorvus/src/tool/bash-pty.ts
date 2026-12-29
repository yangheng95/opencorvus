import path from "path"
import { randomUUID } from "node:crypto"
import { shellResultOutput, type ShellTermination } from "@opencorvus-ai/util/shell-result"
import { Instance } from "@/project/instance"
import { Log } from "@/util/log"
import { PtyHost } from "@/pty/host"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { DEFAULT_SHELL_OUTPUT_SPILL_LIMIT_BYTES, ShellOutputAccumulator, shellMetadataOutput } from "@/shell/output"
import { waitForBackgroundReadiness } from "@/shell/timeout"
import { ProcessOutput } from "@/shell/process-output"
import type { Tool } from "./tool"
import type { ToolExecutionDeadline } from "./execution-deadline"
import { prepareShellToolOutput } from "./bash-command"

export interface ExecuteBashPtyInput {
  deadline: ToolExecutionDeadline
  ctx: Tool.Context
  shell: string
  cwd: string
  command: string
  effectiveCommand: string
  description: string
  timeout: number
  background?: boolean
  backgroundLease: number
  handoffMs?: number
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

async function cleanupPty(input: {
  id?: string
  closeSandboxNetwork: () => Promise<void>
  cause?: unknown
  termination?: ShellTermination
}) {
  const failures: unknown[] = []
  if (input.id) {
    try {
      await PtyHost.remove({ id: input.id })
    } catch (error) {
      failures.push(error)
    }
  }
  try {
    await input.closeSandboxNetwork()
  } catch (error) {
    failures.push(error)
  }
  if (!failures.length) return
  const reason = [input.termination, input.cause].filter(Boolean).join(" ")
  const message = `PTY cleanup failed${reason ? " after " + reason : ""}: ${failures.map(String).join(", ")}`
  throw Object.assign(new AggregateError(failures, message, { cause: input.cause }), { termination: input.termination })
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
    deadline,
    shell,
    cwd,
    command,
    effectiveCommand,
    description,
    timeout,
    background,
    backgroundLease,
    handoffMs,
    cols,
    rows,
    childEnv,
    closeSandboxNetwork,
  } = input

  const liveOutput = new ShellOutputAccumulator(undefined, {
    maxSpillBytes: DEFAULT_SHELL_OUTPUT_SPILL_LIMIT_BYTES,
  })
  ctx.metadata({ metadata: liveOutput.metadata(description) })
  const outputObserver =
    typeof ctx.extra?.bashOutputObserver === "function"
      ? (ctx.extra.bashOutputObserver as (ev: { stream: "stdout" | "stderr"; chunk: string; output: string }) => void)
      : undefined

  let ptyBackgroundHandle: ReturnType<typeof BackgroundProcessRegistry.register> | undefined
  const processOutput = handoffMs !== undefined || outputObserver ? new ProcessOutput() : undefined
  let handedOffToBackground = false
  const onExited = handoffMs === undefined
    ? undefined
    : BackgroundWakeup.bindProcessSettlement(ctx, () => handedOffToBackground)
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
    signal: deadline.signal,
    command: {
      command: shell,
      args: shellArgsForCommand(shell, effectiveCommand),
      cwd,
      directory: Instance.directory,
      env: childEnv,
    },
    cols: cols ?? 120,
    rows: rows ?? 40,
    title: description,
    onData: (_id, chunk) => appendPty(chunk),
    onExit: (_id, event) => {
      ptyExited = true
      ptyExitCode = event.exitCode
      ptyBackgroundHandle?.markExited(event.exitCode)
      resolvePtyExited(event.exitCode)
    },
  }).catch(async (error) => {
    await cleanupPty({ closeSandboxNetwork, cause: error })
    throw error
  })

  const ptyID = ptyInfo.id
  if (!ptyID) {
    const cause = new Error("PTY session failed to allocate an identifier")
    await cleanupPty({ closeSandboxNetwork, cause })
    throw cause
  }
  if (ptyInfo.status === "exited" && !ptyExited) {
    ptyExited = true
    ptyExitCode = ptyInfo.exitCode
    resolvePtyExited(ptyInfo.exitCode)
  }

  let ptyCleanupPromise: Promise<number | null> | undefined
  const disposePty = (reason?: string) => {
    if (!ptyCleanupPromise) {
      let attempt: Promise<number | null> | undefined
      attempt = (async () => {
        try {
          await cleanupPty({
            id: ptyID,
            closeSandboxNetwork,
            termination: termination ?? ptyBackgroundHandle?.termination,
            cause: deadline.signal.reason ?? reason,
          })
          return ptyExitCode
        } catch (error) {
          if (ptyCleanupPromise === attempt) ptyCleanupPromise = undefined
          throw error
        }
      })()
      ptyCleanupPromise = attempt
    }
    return ptyCleanupPromise
  }

  const attachPtyToBackgroundRegistry = (targetID: string) => {
    const registration = BackgroundProcessRegistry.register({
      id: targetID,
      leaseMs: backgroundLease,
      output: processOutput,
      sessionID: ctx.sessionID,
      pid: ptyInfo.pid ?? null,
      command,
      description,
      cwd: ptyInfo.cwd,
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
      stop: disposePty,
      onExited,
    })
    ptyBackgroundHandle = registration
    if (ptyExited) registration.markExited(ptyExitCode)
    void ptyExitedPromise.then(() => disposePty()).catch((error) => {
      Log.Default.error("background PTY cleanup failed", { processID: targetID, error: String(error) })
    })
    return registration
  }

  if (background) {
    const bgID = `bg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
    const registration = attachPtyToBackgroundRegistry(bgID)
    await waitForBackgroundReadiness(ptyExitedPromise, handoffMs!, deadline.signal)
    termination = registration.termination
    if (deadline.signal.aborted && !ptyExited) {
      termination ??= deadline.signal.reason === deadline.timeoutReason ? "timeout" : "cancelled"
      await registration.stop("abort")
    }
    if (ptyExited || termination) await disposePty()
    if (ptyExited) liveOutput.end()
    const capturedStreams = liveOutput.streamsResult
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
    const prepared = prepareShellToolOutput({
      stdout: capturedStreams.stdout,
      stderr: capturedStreams.stderr,
      exitCode: ptyExited ? ptyExitCode : null,
      details: metaLines,
    })
    return {
      title: description,
      metadata: {
        refused: false as boolean,
        command,
        output: shellMetadataOutput(prepared.output),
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
      output: prepared.output,
      logicalLines: prepared.logicalLines,
      summarize: prepared.summarize,
    }
  }

  if (handoffMs !== undefined) {
    const yieldMs = handoffMs
    await waitForBackgroundReadiness(ptyExitedPromise, yieldMs, deadline.signal)
    if (!ptyExited && !deadline.signal.aborted) {
      const bgID = `bg_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
      handedOffToBackground = true
      attachPtyToBackgroundRegistry(bgID)
      const yieldMeta = [
        `background process_id: ${bgID}`,
        `tty: true (xterm-256color)`,
        `PTY command yielded to background after ${yieldMs} ms and continues running (pid=${ptyInfo.pid ?? "unknown"}, stdin_open=true)`,
        `background process lease timeout: ${backgroundLease} ms`,
        `use the 'process' tool with action='output' (wait_ms), action='input' (stdin/keystrokes), or action='stop' and process_id='${bgID}'`,
      ]
      const capturedStreams = liveOutput.streamsResult
      const capturedBytes = liveOutput.outputBytes
      liveOutput.detach()
      const prepared = prepareShellToolOutput({
        stdout: capturedStreams.stdout,
        stderr: capturedStreams.stderr,
        exitCode: null,
        details: yieldMeta,
      })
      return {
        title: description,
        metadata: {
          refused: false as boolean,
          command,
          output: shellMetadataOutput(prepared.output),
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
        output: prepared.output,
        logicalLines: prepared.logicalLines,
        summarize: prepared.summarize,
      }
    }

    if (!ptyExited) termination = deadline.signal.reason === deadline.timeoutReason ? "timeout" : "cancelled"
    await disposePty()
    liveOutput.end()
    const captured = await liveOutput.readFullStreams()
    const metaLines: string[] = ["tty: true (xterm-256color)"]
    if (termination === "timeout") metaLines.push("PTY command exceeded its deadline before handoff")
    if (termination === "cancelled") metaLines.push("User aborted the command")
    const prepared = prepareShellToolOutput({
      stdout: captured.stdout,
      stderr: captured.stderr,
      exitCode: ptyExitCode,
      details: metaLines,
      earlierDroppedBytes: captured.droppedBytes > 0 ? captured.droppedBytes : undefined,
    })
    return {
      title: description,
      metadata: {
        refused: false as boolean,
        command,
        output: shellMetadataOutput(prepared.output),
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
      ...(captured.droppedBytes > 0 ? { earlierDroppedBytes: captured.droppedBytes } : {}),
      output: prepared.output,
      logicalLines: prepared.logicalLines,
      summarize: prepared.summarize,
    }
  }

  let fgAbortHandler: (() => void) | undefined
  try {
    fgAbortHandler = () => {
      if (!ptyExited) termination ??= deadline.signal.reason === deadline.timeoutReason ? "timeout" : "cancelled"
      resolvePtyExited(ptyExitCode)
    }
    deadline.signal.addEventListener("abort", fgAbortHandler, { once: true })
    if (deadline.signal.aborted) fgAbortHandler()
    await ptyExitedPromise
  } finally {
    if (fgAbortHandler) deadline.signal.removeEventListener("abort", fgAbortHandler)
    await disposePty()
  }
  liveOutput.end()
  const captured = await liveOutput.readFullStreams()
  const ptyMeta: string[] = ["tty: true (xterm-256color)"]
  if (termination === "timeout") ptyMeta.push(`bash tool terminated PTY command after exceeding timeout ${timeout} ms`)
  if (termination === "cancelled") ptyMeta.push("User aborted the command")
  const prepared = prepareShellToolOutput({
    stdout: captured.stdout,
    stderr: captured.stderr,
    exitCode: ptyExitCode,
    details: ptyMeta,
    earlierDroppedBytes: captured.droppedBytes > 0 ? captured.droppedBytes : undefined,
  })
  return {
    title: description,
    metadata: {
      refused: false as boolean,
      command,
      output: shellMetadataOutput(prepared.output),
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
    ...(captured.droppedBytes > 0 ? { earlierDroppedBytes: captured.droppedBytes } : {}),
    output: prepared.output,
    logicalLines: prepared.logicalLines,
    summarize: prepared.summarize,
  }
}
