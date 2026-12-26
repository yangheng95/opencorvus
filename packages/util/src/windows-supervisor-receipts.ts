import { statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { readFile, rename, rm, unlink, writeFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { processSettlementDeadline } from "./process.js"

/** Both adapters select only prepared artifacts. An explicit override is authoritative. */
export function resolveWindowsProcessSupervisor(preparedDirectory?: () => string | undefined): string {
  const configured = process.env.OPENCORVUS_PROCESS_SUPERVISOR
  const exe = "opencorvus-process-supervisor.exe"
  const exec = path.dirname(process.execPath)
  const here = path.dirname(fileURLToPath(import.meta.url))
  const candidates = configured
    ? [configured]
    : [
        path.join(here, exe),
        path.join(exec, exe),
        path.join(exec, "bin", exe),
        path.join(exec, "..", exe),
        path.join(exec, "..", "bin", exe),
        path.resolve(here, "../../opencorvus/native/process-supervisor/target/debug", exe),
      ]
  for (const candidate of candidates) {
    const stat = statSync(candidate, { throwIfNoEntry: false })
    if (stat?.isFile() && stat.size > 0) return candidate
  }
  if (!configured && preparedDirectory) {
    const directory = preparedDirectory()
    if (directory) {
      const prepared = path.join(directory, exe)
      const stat = statSync(prepared, { throwIfNoEntry: false })
      if (stat?.isFile() && stat.size > 0) return prepared
      candidates.push(prepared)
    }
  }
  throw new Error(
    "Prepare opencorvus-process-supervisor.exe and set OPENCORVUS_PROCESS_SUPERVISOR. Checked " + candidates.join(", "),
  )
}

export type WindowsSandboxProfile = "restricted_token" | "low_integrity_read_only"

export function isWindowsSandboxProfile(value: unknown): value is WindowsSandboxProfile {
  return value === "restricted_token" || value === "low_integrity_read_only"
}

export type WindowsReadyMarker = {
  protocol: 3
  detached: boolean
  request_id: string
  helper_pid: number
  target_pid: number
  target_process_instance_id: string
  terminate_children_on_root_exit?: boolean
  sandbox_profile?: WindowsSandboxProfile
  runtime_occurrence_id: string
}

export type WindowsPreTargetSettlementMarker = {
  protocol: 1
  request_id: string
  helper_pid: number
  stage: "target_not_created"
  active_processes: 0
  runtime_occurrence_id: string
}

export function parseWindowsPreTargetSettlementMarker(input: {
  text: string
  requestID: string
  runtimeOccurrenceID: string
  helperPID?: number
}): WindowsPreTargetSettlementMarker {
  let value: unknown
  try {
    value = JSON.parse(input.text)
  } catch (error) {
    throw new Error(
      `Windows process supervisor pre-target settlement marker is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Windows process supervisor pre-target settlement marker must be an object")
  }
  const marker = value as Record<string, unknown>
  const keys = Object.keys(marker).sort()
  const expectedKeys = ["active_processes", "helper_pid", "protocol", "request_id", "runtime_occurrence_id", "stage"]
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
    throw new Error("Windows process supervisor pre-target settlement marker has unexpected fields")
  }
  if (
    marker.protocol !== 1 ||
    marker.request_id !== input.requestID ||
    marker.runtime_occurrence_id !== input.runtimeOccurrenceID ||
    marker.stage !== "target_not_created" ||
    marker.active_processes !== 0
  ) {
    throw new Error("Windows process supervisor pre-target settlement marker identity does not match")
  }
  if (!Number.isInteger(marker.helper_pid) || (marker.helper_pid as number) <= 0) {
    throw new Error("Windows process supervisor pre-target settlement marker has invalid helper process id")
  }
  if (input.helperPID !== undefined && marker.helper_pid !== input.helperPID) {
    throw new Error("Windows process supervisor pre-target settlement marker helper process identity does not match")
  }
  return marker as WindowsPreTargetSettlementMarker
}

export function parseWindowsReadyMarker(input: {
  text: string
  requestID: string
  runtimeOccurrenceID: string
  helperPID?: number
  detached?: boolean
}): WindowsReadyMarker {
  let value: unknown
  try {
    value = JSON.parse(input.text)
  } catch (error) {
    throw new Error(
      `Windows process supervisor ready marker is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Windows process supervisor ready marker must be an object")
  }
  const marker = value as Record<string, unknown>
  const keys = Object.keys(marker).sort()
  const expectedKeys = [
    "detached",
    "helper_pid",
    "protocol",
    "request_id",
    "runtime_occurrence_id",
    ...(Object.hasOwn(marker, "sandbox_profile") ? ["sandbox_profile"] : []),
    "target_pid",
    "target_process_instance_id",
    ...(Object.hasOwn(marker, "terminate_children_on_root_exit") ? ["terminate_children_on_root_exit"] : []),
  ].sort()
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
    throw new Error("Windows process supervisor ready marker has unexpected fields")
  }
  if (marker.protocol !== 3 || typeof marker.detached !== "boolean")
    throw new Error("Windows process supervisor ready marker requires protocol 3 and detached acknowledgement")
  if (input.detached !== undefined && input.detached !== marker.detached)
    throw new Error("Windows process supervisor detached status does not match")
  if (
    Object.hasOwn(marker, "terminate_children_on_root_exit") &&
    typeof marker.terminate_children_on_root_exit !== "boolean"
  ) {
    throw new Error("Windows process supervisor ready marker has invalid foreground capability")
  }
  if (Object.hasOwn(marker, "sandbox_profile") && !isWindowsSandboxProfile(marker.sandbox_profile)) {
    throw new Error("Windows process supervisor ready marker has invalid sandbox profile")
  }
  if (marker.request_id !== input.requestID) {
    throw new Error("Windows process supervisor ready marker request identity does not match")
  }
  if (marker.runtime_occurrence_id !== input.runtimeOccurrenceID) {
    throw new Error("Windows process supervisor ready marker runtime occurrence does not match")
  }
  if (!Number.isInteger(marker.helper_pid) || (marker.helper_pid as number) <= 0) {
    throw new Error("Windows process supervisor ready marker has invalid helper process id")
  }
  if (input.helperPID !== undefined && marker.helper_pid !== input.helperPID) {
    throw new Error("Windows process supervisor ready marker helper process identity does not match")
  }
  if (!Number.isInteger(marker.target_pid) || (marker.target_pid as number) <= 0) {
    throw new Error("Windows process supervisor ready marker has invalid target process id")
  }
  if (typeof marker.target_process_instance_id !== "string" || marker.target_process_instance_id.length === 0) {
    throw new Error("Windows process supervisor ready marker has invalid target process instance identity")
  }
  return marker as WindowsReadyMarker
}

const failure = z.strictObject({
  kind: z.literal("supervisor_failure"),
  operation: z.enum([
    "identity",
    "ready",
    "resume",
    "wait",
    "owner",
    "cancel",
    "transfer",
    "exit_code",
    "root_exit",
    "terminate",
    "membership",
  ]),
  message: z.string().min(1),
})
const target = z.strictObject({
  protocol: z.literal(2),
  request_id: z.string().min(1),
  runtime_occurrence_id: z.string().min(1),
  helper_pid: z.number().int().positive(),
  target_pid: z.number().int().positive(),
  active_processes: z.literal(0),
})
const rootExit = target.omit({ active_processes: true }).extend({
  target_process_instance_id: z.string().min(1),
  exit_code: z.number().int().min(0).max(0xffffffff),
})
const cancelled = z.strictObject({
  kind: z.literal("cancelled_before_execution"),
  reason: z.enum(["cancel_requested", "owner_exited"]),
})
const settlement = z.discriminatedUnion("stage", [
  target.extend({
    stage: z.literal("target_created_before_ready"),
    target_process_instance_id: z.string().min(1).nullable(),
    terminal: z.discriminatedUnion("kind", [failure, cancelled]),
  }),
  target.extend({
    stage: z.literal("target_ready"),
    target_process_instance_id: z.string().min(1),
    terminal: z.discriminatedUnion("kind", [
      failure,
      cancelled,
      z.strictObject({
        kind: z.literal("target_exit"),
        cancellation_reason: z.enum(["cancel_requested", "owner_exited"]).optional(),
      }),
    ]),
  }),
])
type Marker = z.infer<typeof settlement>
export type WindowsSettlementMarker =
  | Extract<Marker, { stage: "target_created_before_ready" }>
  | (Omit<Extract<Marker, { stage: "target_ready" }>, "terminal"> & {
      terminal:
        | z.infer<typeof failure>
        | z.infer<typeof cancelled>
        | { kind: "target_exit"; exit_code: number; cancellation_reason?: "cancel_requested" | "owner_exited" }
    })
export type WindowsPhysicalSettlement = WindowsPreTargetSettlementMarker | WindowsSettlementMarker

export class WindowsSupervisorFailure extends Error {
  override readonly name = "WindowsSupervisorFailure"
  constructor(
    readonly receipt: WindowsPhysicalSettlement,
    detail = "",
  ) {
    super(
      (receipt.stage === "target_not_created"
        ? "Windows process supervisor failed before target creation"
        : receipt.terminal.kind === "supervisor_failure"
          ? receipt.terminal.operation + ": " + receipt.terminal.message
          : receipt.terminal.kind === "cancelled_before_execution"
            ? "Windows target cancelled before execution: " + receipt.terminal.reason
            : "Windows supervisor admission failed") + detail,
    )
  }
}

export function windowsTargetExitCode(receipt: WindowsPhysicalSettlement): number {
  if (receipt.stage !== "target_ready" || receipt.terminal.kind !== "target_exit")
    throw new WindowsSupervisorFailure(receipt)
  return receipt.terminal.exit_code
}

export class WindowsAdmissionError extends Error {
  override readonly name = "WindowsAdmissionError"
  constructor(
    cause: unknown,
    readonly cleanup: { kind: "settled"; receipt: WindowsPhysicalSettlement } | { kind: "unresolved"; error: unknown },
  ) {
    super("Windows supervisor admission failed: " + String(cause), { cause })
  }
}

export class WindowsReadinessDeadlineError extends Error {
  override readonly name = "WindowsReadinessDeadlineError"
  readonly code = "deadline_exceeded"
  cleanup?: { kind: "settled"; receipt: WindowsPhysicalSettlement } | { kind: "unresolved"; error: unknown }
  constructor(
    readonly requestID: string,
    readonly directory: string,
    readonly deadlineAt: number,
  ) {
    super("Windows supervisor readiness deadline exceeded for request " + requestID)
  }
}

type Observation = {
  directory: string
  requestID: string
  runtimeOccurrenceID: string
  helperPID?: number
  detached: boolean
  terminateChildrenOnRootExit?: boolean
  sandboxProfile?: WindowsSandboxProfile
}

async function readMarker(directory: string, name: string) {
  try {
    return await readFile(path.join(directory, name), "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    return undefined
  }
}

/** One observation owns the admitted identity, physical proof and evidence directory. */
export function observeWindowsRequest(input: Observation) {
  let admitted: WindowsReadyMarker | undefined
  let proof: WindowsPhysicalSettlement | undefined
  let retirement: Promise<void> | undefined
  let cancellation: Promise<void> | undefined
  let settlementDeadline: number | undefined

  async function readReady() {
    const text = await readMarker(input.directory, "ready.json")
    if (text === undefined) return
    if ((await readMarker(input.directory, "launch-failed.json")) !== undefined)
      throw new Error("Windows ready and pre-target receipts conflict")
    const ready = parseWindowsReadyMarker({ ...input, text })
    if (
      Boolean(ready.terminate_children_on_root_exit) !== Boolean(input.terminateChildrenOnRootExit) ||
      ready.sandbox_profile !== input.sandboxProfile
    )
      throw new Error("Windows supervisor capability acknowledgement mismatch")
    if (
      admitted &&
      (admitted.target_pid !== ready.target_pid ||
        admitted.helper_pid !== ready.helper_pid ||
        admitted.target_process_instance_id !== ready.target_process_instance_id)
    )
      throw new Error("Windows supervisor target occurrence changed after readiness")
    return (admitted = ready)
  }

  let rootCode: number | undefined
  async function readRootExit() {
    if (rootCode !== undefined) return rootCode
    const text = await readMarker(input.directory, "root-exit.json")
    if (text === undefined) return
    const value = rootExit.parse(JSON.parse(text))
    if (
      !admitted ||
      value.request_id !== input.requestID ||
      value.runtime_occurrence_id !== input.runtimeOccurrenceID ||
      value.helper_pid !== admitted.helper_pid ||
      value.target_pid !== admitted.target_pid ||
      value.target_process_instance_id !== admitted.target_process_instance_id
    )
      throw new Error("Windows root exit does not match the admitted target")
    return (rootCode = value.exit_code)
  }

  function rootTermination(physical: Promise<WindowsPhysicalSettlement>): Promise<number> {
    // Final settlement wakes the observer immediately. A detached successor
    // must not keep the predecessor alive solely to poll its root receipt.
    const controller = new AbortController()
    const terminal = physical.then(windowsTargetExitCode)
    const observe = async () => {
      for (;;) {
        const code = await readRootExit()
        if (code !== undefined) return code
        await delay(100, undefined, { ref: false, signal: controller.signal })
      }
    }
    return Promise.race([terminal, observe()]).finally(() => controller.abort())
  }

  let incompleteTarget = false
  async function readSettlement(): Promise<WindowsPhysicalSettlement | undefined> {
    if (proof) return proof
    const [pre, final] = await Promise.all(
      ["launch-failed.json", "settled.json"].map((name) => readMarker(input.directory, name)),
    )
    if (pre === undefined && final === undefined) return
    if (pre !== undefined) {
      if (
        admitted ||
        final !== undefined ||
        (await readMarker(input.directory, "ready.json")) !== undefined ||
        (await readMarker(input.directory, "root-exit.json")) !== undefined
      )
        throw new Error("Windows pre-target proof conflicts with target process markers")
      return (proof = parseWindowsPreTargetSettlementMarker({ ...input, text: pre }))
    }
    const ready = await readReady()
    const marker = settlement.parse(JSON.parse(final!))
    incompleteTarget = true
    if (
      marker.request_id !== input.requestID ||
      marker.runtime_occurrence_id !== input.runtimeOccurrenceID ||
      (input.helperPID !== undefined && marker.helper_pid !== input.helperPID)
    )
      throw new Error("Windows supervisor settlement occurrence mismatch")
    if (marker.stage === "target_created_before_ready") {
      if (
        admitted ||
        (await readMarker(input.directory, "root-exit.json")) !== undefined ||
        (marker.terminal.kind === "supervisor_failure" &&
          !["identity", "ready", "owner"].includes(marker.terminal.operation)) ||
        (marker.target_process_instance_id === null) !==
          (marker.terminal.kind === "supervisor_failure" && marker.terminal.operation === "identity")
      )
        throw new Error("Windows pre-ready proof conflicts with target identity")
    } else {
      if (!ready) return
      if (
        marker.helper_pid !== ready.helper_pid ||
        marker.target_pid !== ready.target_pid ||
        marker.target_process_instance_id !== ready.target_process_instance_id
      )
        throw new Error("Windows settlement does not match the ready target occurrence")
      if (
        marker.terminal.kind === "cancelled_before_execution" &&
        (await readMarker(input.directory, "root-exit.json")) !== undefined
      )
        throw new Error("Suspended cancellation conflicts with a root exit")
      if (marker.terminal.kind === "target_exit") {
        const exit_code = await readRootExit()
        if (exit_code === undefined) return
        return (proof = {
          ...marker,
          terminal: {
            kind: "target_exit",
            exit_code,
            ...(marker.terminal.cancellation_reason
              ? { cancellation_reason: marker.terminal.cancellation_reason }
              : {}),
          },
        })
      }
      return (proof = { ...marker, terminal: marker.terminal })
    }
    return (proof = marker)
  }

  async function waitForSettlement(deadline = settlementDeadline ?? processSettlementDeadline()) {
    for (;;) {
      const result = await readSettlement()
      if (result) return result
      if (Date.now() >= deadline)
        throw new Error(
          "Windows process supervisor exited without a physical settlement marker for request " + input.requestID,
        )
      await delay(20)
    }
  }
  function cancel(deadlineAt = processSettlementDeadline()) {
    if (proof || retirement) return Promise.resolve()
    if (!cancellation) {
      settlementDeadline = deadlineAt
      const temporary = path.join(input.directory, "cancel." + crypto.randomUUID() + ".tmp")
      const attempt = writeFile(temporary, String(deadlineAt), { flag: "wx", flush: true })
        .then(() => rename(temporary, path.join(input.directory, "cancel")))
        .catch(async (error) => {
          await unlink(temporary).catch(() => undefined)
          if (proof || retirement) return
          throw error
        })
      cancellation = attempt
      void attempt.catch(() => {
        if (cancellation === attempt) cancellation = undefined
      })
    }
    return cancellation
  }
  function retireAfterOwnerDeath(proofKind: "committed" | "job_closed" | "helper_only") {
    if (!proof && incompleteTarget) throw new Error("Windows target settlement lacks correlated root or ready evidence")
    if (!proof && input.detached && proofKind === "helper_only")
      throw new Error("Detached target settlement unresolved")
    return removeEvidence()
  }
  function retire() {
    if (!proof) throw new Error("Windows supervisor evidence remains unresolved at " + input.directory)
    return removeEvidence()
  }
  function removeEvidence() {
    if (!retirement) {
      const pendingCancellation = cancellation
      retirement = Promise.allSettled(pendingCancellation ? [pendingCancellation] : []).then(() =>
        rm(input.directory, { recursive: true, force: true }),
      )
      void retirement.catch(() => {
        retirement = undefined
      })
    }
    return retirement
  }
  type AdmissionOptions = {
    exited: Promise<unknown>
    signal?: AbortSignal
    deadlineAt?: number
    checkOutput?: () => void
    details?: () => string
    drain?: () => void
    stopHelper: (deadline: number) => Promise<void>
    prepare?: () => Promise<void>
    settlementDeadline?: () => number
  }
  function admit(options: AdmissionOptions): Promise<WindowsReadyMarker>
  function admit<T>(options: AdmissionOptions, construct: (ready: WindowsReadyMarker) => Promise<T>): Promise<T>
  async function admit<T>(options: AdmissionOptions, construct?: (ready: WindowsReadyMarker) => Promise<T>) {
    let ended = false
    void options.exited.then(
      () => {
        ended = true
      },
      () => {
        ended = true
      },
    )
    function checkAdmission() {
      options.signal?.throwIfAborted()
      if (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt)
        throw new WindowsReadinessDeadlineError(input.requestID, input.directory, options.deadlineAt)
      options.checkOutput?.()
    }
    async function acquire() {
      await options.prepare?.()
      for (;;) {
        checkAdmission()
        const ready = await readReady()
        checkAdmission()
        if (ready) return ready
        if (ended) {
          await options.exited
          // An exit can race the preceding read. Reconcile the final disk image.
          const final = await readReady()
          checkAdmission()
          if (final) return final
          const receipt = await waitForSettlement(
            Math.min(options.settlementDeadline?.() ?? processSettlementDeadline(), options.deadlineAt ?? Infinity),
          )
          checkAdmission()
          if (receipt.stage === "target_ready" && admitted) return admitted
          throw new WindowsSupervisorFailure(receipt, "\n" + (options.details?.() ?? ""))
        }
        await delay(Math.min(20, Math.max(1, (options.deadlineAt ?? Infinity) - Date.now())))
      }
    }
    try {
      const ready = await acquire()
      return construct ? await construct(ready) : ready
    } catch (primary) {
      options.drain?.()
      const deadline = options.settlementDeadline?.() ?? processSettlementDeadline()
      try {
        if (!ended) {
          try {
            await cancel(deadline)
            while (!ended && Date.now() < deadline) await delay(20)
          } finally {
            if (!ended) await options.stopHelper(deadline)
          }
          if (!ended) throw new Error("Windows helper exit remains unproven after cancellation")
        }
        await options.exited
        const receipt = await waitForSettlement(deadline)
        await retire()
        if (primary instanceof WindowsReadinessDeadlineError) primary.cleanup = { kind: "settled", receipt }
        else if (
          !(primary instanceof WindowsSupervisorFailure) &&
          (input.detached || primary !== options.signal?.reason)
        ) {
          primary = new WindowsAdmissionError(primary, { kind: "settled", receipt })
        }
      } catch (error) {
        if (primary instanceof WindowsReadinessDeadlineError) primary.cleanup = { kind: "unresolved", error }
        else throw new WindowsAdmissionError(primary, { kind: "unresolved", error })
      }
      throw primary
    }
  }
  return { admit, readReady, rootTermination, readSettlement, waitForSettlement, retire, retireAfterOwnerDeath, cancel }
}
