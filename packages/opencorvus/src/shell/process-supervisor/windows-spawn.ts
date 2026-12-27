import { processSettlementDeadline } from "@opencorvus-ai/util/process"
import { assertWindowsRequestUnicode, windowsTargetTerminalFact } from "@opencorvus-ai/util/process-node"
import fs from "node:fs/promises"
import path from "node:path"
import {
  WindowsReadinessDeadlineError,
  observeWindowsRequest,
  windowsTargetExitCode,
} from "@opencorvus-ai/util/windows-supervisor-receipts"
import { spawn, type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { Filesystem } from "@/util/filesystem"
import { Global } from "@/global"
import { whichAsync } from "@/util/which"
import {
  observeRuntimeProcessOccurrence,
  currentRuntimeProcessOccurrence,
  type RuntimeProcessOccurrenceInfo,
} from "@/runtime/process-occurrence"
import { PassThrough } from "node:stream"
import {
  OwnerSchema,
  type DetachedCommandContext,
  type OwnershipRelease,
  type WindowsSandboxProfile,
  type SpawnOptions,
  type CommandSpawnOptions,
  type Handle,
  TERMINATION_CLEANUP_TIMEOUT_MS,
  type DurableWindowsRequest,
  type WindowsOutputObserver,
  type WindowsRequestObserver,
} from "./contracts"
import {
  errorMessage,
  rethrowWithCleanup,
  ProcessOwnershipConflictError,
  ProcessOwnershipTransferredError,
  ProcessOwnershipUncertainError,
  combineFailures,
} from "./errors"
import { awaitWithTimeout } from "./settlement"
import { resolveWindowsHelper } from "./windows-helper"
import {
  sameOwner,
  parseTransferReceipt,
  recoverPendingTransfer,
  diagnosticTail,
  validateDetachedContext,
  parseDurableWindowsRequest,
  readJsonFile,
  readWindowsHelperMarker,
} from "./windows-transfer"
import { childSpawnFailure, childHandle } from "./child-handle"

interface WindowsHandle extends Handle {
  terminalFact: Promise<ReturnType<typeof windowsTargetTerminalFact>>
}

let windowsOutputObserver: WindowsOutputObserver | undefined
let windowsRequestObserver: WindowsRequestObserver | undefined
export function setWindowsOutputObserverForTest(next: WindowsOutputObserver | undefined) {
  const previous = windowsOutputObserver
  windowsOutputObserver = next
  return () => {
    windowsOutputObserver = previous
  }
}

export function setWindowsRequestObserverForTest(next: WindowsRequestObserver | undefined) {
  const previous = windowsRequestObserver
  windowsRequestObserver = next
  return () => {
    windowsRequestObserver = previous
  }
}

export async function spawnWindowsShell(
  opts: SpawnOptions,
  startGateRuntime?: { executable: string; script: string },
): Promise<WindowsHandle> {
  const env = opts.env ?? process.env
  assertWindowsRequestUnicode([opts.shell, opts.command, opts.cwd, env, startGateRuntime])
  const shell = await resolveWindowsCommandExecutable(opts.shell, env)
  return await spawnWindowsRequest({
    label: opts.command,
    stdin: opts.stdin,
    env,
    signal: opts.signal,
    deadlineAt: opts.deadlineAt,
    request: (readyPath, requestID) => ({
      kind: startGateRuntime ? "gated_shell" : "shell",
      ...(opts.terminateChildrenOnRootExit ? { terminate_children_on_root_exit: true } : {}),
      ...(opts.windowsSandboxProfile ? { sandbox_profile: opts.windowsSandboxProfile } : {}),
      command: opts.command,
      shell,
      ...(startGateRuntime ? {
        start_gate_runtime: { executable: startGateRuntime.executable, script: startGateRuntime.script },
      } : {}),
      cwd: opts.cwd,
      ready_file: readyPath,
      request_id: requestID,
    }),
  })
}

export async function spawnWindowsCommand(opts: CommandSpawnOptions): Promise<WindowsHandle> {
  const env = opts.env ?? process.env
  assertWindowsRequestUnicode([opts.executable, opts.args, opts.cwd, env, opts.detached])
  const executable = await resolveWindowsCommandExecutable(opts.executable, env)
  return await spawnWindowsRequest({
    label: executable,
    stdin: opts.stdin,
    env,
    signal: opts.signal,
    deadlineAt: opts.deadlineAt,
    detached: opts.detached,
    request: (readyPath, requestID) => ({
      kind: "command",
      ...(opts.terminateChildrenOnRootExit ? { terminate_children_on_root_exit: true } : {}),
      ...(opts.windowsSandboxProfile ? { sandbox_profile: opts.windowsSandboxProfile } : {}),
      executable,
      args: opts.args,
      detached: Boolean(opts.detached),
      cwd: opts.cwd,
      ready_file: readyPath,
      request_id: requestID,
    }),
  })
}

async function resolveWindowsCommandExecutable(executable: string, env: NodeJS.ProcessEnv): Promise<string> {
  if (path.isAbsolute(executable) || executable.includes("/") || executable.includes("\\")) return executable
  const resolved = await whichAsync(executable, env)
  if (!resolved) throw new Error(`Windows command executable "${executable}" was not found in PATH`)
  return resolved
}

async function spawnWindowsRequest(opts: {
  label: string
  stdin?: "ignore" | "pipe"
  env: NodeJS.ProcessEnv
  signal?: AbortSignal
  deadlineAt?: number
  detached?: DetachedCommandContext
  request: (readyPath: string, requestID: string) => Record<string, unknown>
}): Promise<WindowsHandle> {
  opts.signal?.throwIfAborted()
  const helper = resolveWindowsHelper()
  if (opts.detached) await validateDetachedContext(opts.detached)
  opts.signal?.throwIfAborted()
  const requestID = opts.detached?.requestID ?? randomUUID()
  const staging = await Global.createTemporaryDirectory(".preparing-supervisor-")
  const requestDir = opts.detached?.root ?? path.resolve(Global.Path.temporary, "supervisor-" + requestID)
  const requestPath = path.join(requestDir, "request.json")
  const readyPath = path.join(requestDir, "ready.json")
  const launchFailedPath = path.join(requestDir, "launch-failed.json")
  const cancelPath = path.join(requestDir, "cancel")
  const settledPath = path.join(requestDir, "settled.json")
  const runtimeOwner = opts.detached?.owner ?? currentRuntimeProcessOccurrence()
  let terminateChildrenOnRootExit = false
  let sandboxProfile: WindowsSandboxProfile | undefined
  try {
    const request = {
      ...opts.request(readyPath, requestID),
      launch_failed_file: launchFailedPath,
      cancel_file: cancelPath,
      settled_file: settledPath,
      owner_pid: runtimeOwner.pid,
      owner_process_instance_id: runtimeOwner.processInstanceID,
      runtime_occurrence_id: runtimeOwner.occurrenceID,
    }
    assertWindowsRequestUnicode(request)
    const encoded = JSON.stringify(request)
    const validated = parseDurableWindowsRequest(JSON.parse(encoded), requestDir)
    terminateChildrenOnRootExit = validated.terminate_children_on_root_exit === true
    sandboxProfile = validated.sandbox_profile
    windowsRequestObserver?.(validated)
    await Filesystem.writeDurableAtomicIfAbsent(path.join(staging, "request.json"), encoded)
    opts.signal?.throwIfAborted()
    await fs.rename(staging, requestDir)
  } catch (error) {
    await rethrowWithCleanup(error, "Windows process supervisor request creation and cleanup failed", [
      () => fs.rm(staging, { recursive: true, force: true }),
    ])
  }
  let proc: ChildProcess
  let diagnostic: fs.FileHandle | undefined
  try {
    if (opts.detached) diagnostic = await fs.open(opts.detached.diagnosticPath, "a")
    opts.signal?.throwIfAborted()
    proc = spawn(helper, ["--request", requestPath, String(TERMINATION_CLEANUP_TIMEOUT_MS)], {
      stdio: diagnostic ? ["ignore", diagnostic.fd, diagnostic.fd] : [opts.stdin ?? "ignore", "pipe", "pipe"],
      env: opts.env,
      detached: true,
      windowsHide: true,
    })
    if (!proc.pid) throw await childSpawnFailure(proc, "Windows process supervisor helper")
  } catch (error) {
    return await rethrowWithCleanup(error, "Windows process supervisor spawn and request cleanup failed", [
      async () => diagnostic?.close(),
      () => fs.rm(requestDir, { recursive: true, force: true }),
    ])
  }
  const helperHandle = childHandle(proc, {})
  const observation = observeWindowsRequest({
    directory: requestDir,
    requestID,
    runtimeOccurrenceID: runtimeOwner.occurrenceID,
    helperPID: helperHandle.pid,
    terminateChildrenOnRootExit,
    sandboxProfile,
    detached: Boolean(opts.detached),
  })
  const requestCancellation = observation.cancel
  const cancelAndSettleHelper = async (deadline: number) => {
    await requestCancellation(deadline)
    await awaitWithTimeout(
      helperHandle.exited,
      Math.max(0, deadline - Date.now()),
      "Windows process supervisor did not publish physical settlement after cancellation",
    )
    await helperHandle.dispose()
  }
  const helperStdout = proc.stdout
  const helperStderr = proc.stderr
  const stdout = helperStdout ? new PassThrough() : null
  const stderr = helperStderr ? new PassThrough() : null
  const outputFailures: Error[] = []
  const observedOutputErrors = new Set<unknown>()
  const recordOutputFailure = (channel: string, error: unknown) => {
    if (observedOutputErrors.has(error)) return
    observedOutputErrors.add(error)
    outputFailures.push(
      new Error(`Windows process supervisor ${channel} stream failed: ${errorMessage(error)}`, { cause: error }),
    )
  }
  const forwardSourceFailure = (channel: string, destination: PassThrough) => (error: unknown) => {
    const failure =
      error instanceof Error
        ? error
        : new Error(`Windows process supervisor ${channel} stream failed: ${errorMessage(error)}`)
    recordOutputFailure(channel, failure)
    destination.destroy(failure)
  }
  stdout?.on("error", (error) => recordOutputFailure("stdout", error))
  stderr?.on("error", (error) => recordOutputFailure("stderr", error))
  if (stdout) helperStdout!.on("error", forwardSourceFailure("stdout", stdout))
  if (stderr) helperStderr!.on("error", forwardSourceFailure("stderr", stderr))
  const startupStdout: Buffer[] = []
  const startupStderr: Buffer[] = []
  const captureStdout = (chunk: Buffer | string) => {
    startupStdout.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const captureStderr = (chunk: Buffer | string) => {
    startupStderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  }
  const detachStartupCapture = () => {
    helperStdout?.removeListener("data", captureStdout)
    helperStderr?.removeListener("data", captureStderr)
  }
  const startupDetails = () =>
    opts.detached
      ? diagnosticTail(opts.detached.diagnosticPath)
      : [Buffer.concat(startupStderr).toString().trim(), Buffer.concat(startupStdout).toString().trim()]
          .filter(Boolean)
          .join("\n")
  const prepare = async () => {
    helperStdout?.on("data", captureStdout)
    helperStderr?.on("data", captureStderr)
    if (stdout) helperStdout!.pipe(stdout)
    if (stderr) helperStderr!.pipe(stderr)
    if (diagnostic) await diagnostic.close()
  }
  let observed = false
  return observation
    .admit(
      {
        prepare,
        exited: helperHandle.exited,
        signal: opts.signal,
        deadlineAt: opts.deadlineAt,
        stopHelper: (deadline) =>
          awaitWithTimeout(helperHandle.dispose(), Math.max(0, deadline - Date.now()), "Helper termination unresolved"),
        drain: () => {
          stdout?.resume()
          stderr?.resume()
        },
        details: startupDetails,
        checkOutput() {
          if (!opts.detached && (!helperStdout || !helperStderr))
            throw new Error("Windows supervisor pipes unavailable")
          if (!observed && helperStdout && helperStderr) {
            observed = true
            windowsOutputObserver?.(helperStdout, helperStderr)
          }
          if (outputFailures.length) throw combineFailures("Windows supervisor startup stream failure", outputFailures)
        },
      },
      async (ready): Promise<WindowsHandle> => {
        const pid = ready.target_pid
        let helperExited = false
        let ownershipRelease: OwnershipRelease | undefined
        const detachedRequest: DurableWindowsRequest | undefined = opts.detached
          ? parseDurableWindowsRequest(await readJsonFile(requestPath), requestDir)
          : undefined
        const detachedHelper = opts.detached ? await readWindowsHelperMarker(requestDir, detachedRequest!) : undefined
        if (
          opts.detached &&
          (!detachedHelper ||
            detachedHelper.helper_pid !== helperHandle.pid ||
            !detachedRequest?.detached ||
            detachedRequest.request_id !== requestID ||
            detachedRequest.owner_pid !== runtimeOwner.pid ||
            detachedRequest.owner_process_instance_id !== runtimeOwner.processInstanceID ||
            detachedRequest.runtime_occurrence_id !== runtimeOwner.occurrenceID)
        ) {
          throw new Error("Detached admission requires the exact request and helper occurrence")
        }
        opts.signal?.throwIfAborted()
        if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt)
          throw new WindowsReadinessDeadlineError(requestID, requestDir, opts.deadlineAt)
        const observeTransfer = async () => {
          if (ownershipRelease || !opts.detached) return ownershipRelease
          const value = await readJsonFile(path.join(requestDir, "transfer-receipt.json"))
          if (value === undefined) {
            if (helperExited && detachedHelper && !(await observation.readSettlement())) {
              const recovered = await recoverPendingTransfer(
                requestDir,
                detachedRequest!,
                ready,
                detachedHelper,
                observeRuntimeProcessOccurrence,
              )
              if (recovered?.kind === "committed")
                ownershipRelease = { kind: "native_transfer", receipt: recovered.receipt }
            }
            return ownershipRelease
          }
          if (!detachedHelper) throw new Error("Detached request helper identity is unavailable")
          ownershipRelease = {
            kind: "native_transfer",
            receipt: parseTransferReceipt(
              value,
              detachedRequest!,
              ready,
              detachedHelper,
              await readJsonFile(path.join(requestDir, "restart-ready.json")),
            ),
          }
          return ownershipRelease
        }
        const assertOwned = async () => {
          const release = await observeTransfer()
          if (release) throw new ProcessOwnershipTransferredError(release)
        }
        const physical = helperHandle.exited
          .finally(() => {
            helperExited = true
          })
          .then(() => observation.waitForSettlement())
        const exited = physical.then(windowsTargetExitCode)
        const outputSettled = helperHandle.outputSettled.then(() => {
          if (outputFailures.length === 1) throw outputFailures[0]
          if (outputFailures.length > 1) {
            throw new AggregateError(outputFailures, "Windows process supervisor output streams failed")
          }
        })
        // Consumers still observe the original rejected promise; this attachment
        // prevents an early process or stream rejection from becoming unhandled.
        void exited.catch(() => undefined)
        void outputSettled.catch(() => undefined)

        const cleanupRequestDirectory = observation.retire
        let termination: Promise<void> | undefined
        const terminate = (deadline = processSettlementDeadline()) => {
          if (termination) return termination
          const attempt = (async () => {
            await assertOwned()
            if (helperExited) return
            await requestCancellation(deadline)
          })()
          termination = attempt
          void attempt.catch(() => {
            if (termination === attempt) termination = undefined
          })
          return attempt
        }

        let disposal: Promise<void> | undefined
        const dispose = (deadline = processSettlementDeadline()) => {
          if (disposal) return disposal
          const attempt = (async () => {
            await assertOwned()
            if (opts.detached) {
              await requestCancellation(deadline)
              while (!helperExited) {
                await assertOwned()
                if (Date.now() >= deadline) throw new ProcessOwnershipUncertainError(opts.detached)
                await Bun.sleep(20)
              }
              await assertOwned()
            }
            const helperResult = await Promise.allSettled([
              helperExited ? helperHandle.dispose() : cancelAndSettleHelper(deadline),
            ]).then(([result]) => result!)
            const physicalResult = await Promise.allSettled([physical]).then(([result]) => result!)
            const cleanupResult =
              physicalResult.status === "fulfilled"
                ? await Promise.allSettled([cleanupRequestDirectory()]).then(([result]) => result!)
                : undefined
            const failures = [
              ...(helperResult.status === "rejected" ? [helperResult.reason] : []),
              ...(physicalResult.status === "rejected" ? [physicalResult.reason] : []),
              ...(cleanupResult?.status === "rejected" ? [cleanupResult.reason] : []),
            ]
            if (failures.length === 1) throw failures[0]
            if (failures.length > 1) {
              throw new AggregateError(failures, "Windows process supervisor disposal and request cleanup failed")
            }
          })()
          disposal = attempt
          void attempt.catch(() => {
            if (disposal === attempt) disposal = undefined
          })
          return attempt
        }

        const settled = (async () => {
          const [tree, terminal, output] = await Promise.allSettled([physical, exited, outputSettled])
          const cleanup =
            tree.status === "fulfilled" && !opts.detached
              ? await Promise.allSettled([cleanupRequestDirectory()]).then(([result]) => result!)
              : undefined
          const failures = [
            ...(terminal.status === "rejected" ? [terminal.reason] : []),
            ...(output.status === "rejected" ? [output.reason] : []),
            ...(cleanup?.status === "rejected" ? [cleanup.reason] : []),
          ]
          if (failures.length > 0) throw combineFailures("Windows process supervisor settlement failed", failures)
        })()
        void settled.catch(() => undefined)
        const terminalFact = observation.rootTermination(physical).then(async (exitCode) => {
          // The root marker can precede job settlement by the lifetime of a
          // descendant. Only the native settlement attests root cancellation.
          const receipt = termination || disposal || helperExited ? await physical : await observation.readSettlement()
          return receipt ? windowsTargetTerminalFact(receipt) : { exitCode, signal: null }
        })
        void terminalFact.catch(() => undefined)

        return {
          ...helperHandle,
          pid,
          stdout,
          stderr,
          exited,
          terminalFact,
          outputSettled,
          settled,
          terminate,
          dispose,
          ...(opts.detached
            ? {
                transferOwnership: async (successor: RuntimeProcessOccurrenceInfo): Promise<OwnershipRelease> => {
                  if (
                    successor.pid !== pid ||
                    successor.processInstanceID !== ready.target_process_instance_id ||
                    !successor.occurrenceID
                  ) {
                    throw new ProcessOwnershipConflictError(
                      "Detached successor identity does not match its native target",
                    )
                  }
                  const existing = await observeTransfer()
                  if (existing) {
                    if (existing.kind !== "native_transfer" || !sameOwner(existing.receipt.successor, successor))
                      throw new ProcessOwnershipConflictError("Detached successor conflicts with committed transfer")
                    return existing
                  }
                  const intent = {
                    protocol: 1,
                    request_id: requestID,
                    expected_owner: OwnerSchema.parse(runtimeOwner),
                    successor: OwnerSchema.parse(successor),
                  }
                  const intentPath = path.join(requestDir, "transfer-request.json")
                  assertWindowsRequestUnicode([intentPath, intent])
                  await Filesystem.writeDurableAtomicIfAbsent(intentPath, JSON.stringify(intent))
                  if (JSON.stringify(await readJsonFile(intentPath)) !== JSON.stringify(intent))
                    throw new ProcessOwnershipConflictError("Detached transfer request conflicts with existing intent")
                  const deadline = Date.now() + TERMINATION_CLEANUP_TIMEOUT_MS
                  while (Date.now() < deadline) {
                    const release = await observeTransfer()
                    if (release) return release
                    if (helperExited) {
                      const recovered = await observeTransfer()
                      if (recovered) return recovered
                      await exited
                      throw new Error("Detached target settled before ownership transfer")
                    }
                    await Bun.sleep(20)
                  }
                  try {
                    await dispose()
                  } catch (error) {
                    if (error instanceof ProcessOwnershipTransferredError) return error.release
                    throw new ProcessOwnershipUncertainError(opts.detached!, { cause: error })
                  }
                  throw new Error("Detached target settled after transfer timeout")
                },
              }
            : {}),
        }
      },
    )
    .finally(detachStartupCapture)
}
