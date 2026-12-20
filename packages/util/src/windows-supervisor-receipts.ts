import { readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { z } from "zod"
import { PROCESS_SETTLEMENT_TIMEOUT_MS } from "./process.js"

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
const settlement = z.discriminatedUnion("stage", [
  target.extend({
    stage: z.literal("target_created_before_ready"),
    target_process_instance_id: z.string().min(1).nullable(),
    terminal: failure,
  }),
  target.extend({
    stage: z.literal("target_ready"),
    target_process_instance_id: z.string().min(1),
    terminal: z.discriminatedUnion("kind", [
      failure,
      z.strictObject({
        kind: z.literal("target_exit"),
      }),
    ]),
  }),
])
type Marker = z.infer<typeof settlement>
export type WindowsSettlementMarker =
  | Extract<Marker, { stage: "target_created_before_ready" }>
  | (Omit<Extract<Marker, { stage: "target_ready" }>, "terminal"> & {
      terminal: z.infer<typeof failure> | { kind: "target_exit"; exit_code: number }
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
          : "Windows supervisor admission failed") + detail,
    )
  }
}

export function windowsTargetExitCode(receipt: WindowsPhysicalSettlement): number {
  if (receipt.stage !== "target_ready" || receipt.terminal.kind !== "target_exit")
    throw new WindowsSupervisorFailure(receipt)
  return receipt.terminal.exit_code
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
        (marker.terminal.operation !== "identity" && marker.terminal.operation !== "ready") ||
        (marker.target_process_instance_id === null) !== (marker.terminal.operation === "identity")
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
      if (marker.terminal.kind === "target_exit") {
        const exit_code = await readRootExit()
        if (exit_code === undefined) return
        return (proof = { ...marker, terminal: { kind: "target_exit", exit_code } })
      }
      return (proof = { ...marker, terminal: marker.terminal })
    }
    return (proof = marker)
  }

  async function waitForSettlement(deadline = Date.now() + PROCESS_SETTLEMENT_TIMEOUT_MS) {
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
  function cancel() {
    if (!cancellation) {
      cancellation = writeFile(path.join(input.directory, "cancel"), input.requestID, "utf8")
      void cancellation.catch(() => {
        cancellation = undefined
      })
    }
    return cancellation
  }
  function retireAfterOwnerDeath(committedTransfer: boolean) {
    if (!proof && incompleteTarget) throw new Error("Windows target settlement lacks correlated root or ready evidence")
    if (!proof && input.detached && !committedTransfer) throw new Error("Detached target settlement unresolved")
    return removeEvidence()
  }
  function retire() {
    if (!proof) throw new Error("Windows supervisor evidence remains unresolved at " + input.directory)
    return removeEvidence()
  }
  function removeEvidence() {
    if (!retirement) {
      retirement = rm(input.directory, { recursive: true, force: true })
      void retirement.catch(() => {
        retirement = undefined
      })
    }
    return retirement
  }
  async function admit(options: {
    exited: Promise<unknown>
    signal?: AbortSignal
    deadlineAt?: number
    checkOutput?: () => void
    details?: () => string
    drain?: () => void
    stopHelper: () => Promise<void>
  }) {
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
    try {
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
            Math.min(Date.now() + PROCESS_SETTLEMENT_TIMEOUT_MS, options.deadlineAt ?? Infinity),
          )
          checkAdmission()
          if (receipt.stage === "target_ready" && admitted) return admitted
          throw new WindowsSupervisorFailure(receipt, "\n" + (options.details?.() ?? ""))
        }
        await delay(Math.min(20, Math.max(1, (options.deadlineAt ?? Infinity) - Date.now())))
      }
    } catch (primary) {
      options.drain?.()
      const deadline = Date.now() + PROCESS_SETTLEMENT_TIMEOUT_MS
      try {
        if (!ended) {
          try {
            await cancel()
            while (!ended && Date.now() < deadline) await delay(20)
          } finally {
            if (!ended) await options.stopHelper()
          }
          if (!ended) throw new Error("Windows helper exit remains unproven after cancellation")
        }
        await options.exited
        const receipt = await waitForSettlement(deadline)
        await retire()
        if (primary instanceof WindowsReadinessDeadlineError) primary.cleanup = { kind: "settled", receipt }
      } catch (error) {
        if (primary instanceof WindowsReadinessDeadlineError) primary.cleanup = { kind: "unresolved", error }
        else
          throw new AggregateError(
            [primary, error],
            "Windows supervisor admission and cleanup failed at " + input.directory,
          )
      }
      throw primary
    }
  }
  return { admit, readReady, rootTermination, readSettlement, waitForSettlement, retire, retireAfterOwnerDeath, cancel }
}
