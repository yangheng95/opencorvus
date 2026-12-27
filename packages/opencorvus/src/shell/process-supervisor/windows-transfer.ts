import fs from "node:fs/promises"
import path from "node:path"
import z from "zod"
import { isWindowsSandboxProfile, type WindowsReadyMarker } from "@opencorvus-ai/util/windows-supervisor-receipts"
import { randomUUID } from "node:crypto"
import { openSync, closeSync, readSync, fstatSync } from "node:fs"
import { Filesystem } from "@/util/filesystem"
import { Global } from "@/global"
import { currentRuntimeProcessOccurrence, type RuntimeProcessOccurrenceInfo } from "@/runtime/process-occurrence"
import { assertWindowsRequestUnicode, NodeProcess } from "@opencorvus-ai/util/process-node"
import {
  type DetachedCommandContext,
  OwnerSchema,
  TransferReceiptSchema,
  type DurableWindowsRequest,
  type WindowsHelperMarker,
} from "./contracts"
import { errorMessage, errorCode, DetachedCommandAvailabilityError } from "./errors"
import { resolveWindowsHelper } from "./windows-helper"

const detachedContexts = new WeakSet<DetachedCommandContext>()
export function sameOwner(left: RuntimeProcessOccurrenceInfo, right: RuntimeProcessOccurrenceInfo) {
  return (
    left.pid === right.pid &&
    left.processInstanceID === right.processInstanceID &&
    left.occurrenceID === right.occurrenceID
  )
}
export function parseTransferReceipt(
  value: unknown,
  request: DurableWindowsRequest,
  ready: WindowsReadyMarker,
  helper: WindowsHelperMarker,
  applicationReady: unknown,
) {
  assertWindowsRequestUnicode([value, applicationReady])
  const receipt = TransferReceiptSchema.parse(value)
  const application = z
    .object({ protocol: z.literal(1), request_id: z.string(), successor: OwnerSchema, url: z.string().min(1) })
    .strict()
    .parse(applicationReady)
  if (
    request.detached !== true ||
    !ready.detached ||
    ready.helper_pid !== helper.helper_pid ||
    ready.request_id !== request.request_id ||
    ready.runtime_occurrence_id !== request.runtime_occurrence_id ||
    helper.request_id !== request.request_id ||
    helper.runtime_occurrence_id !== request.runtime_occurrence_id ||
    receipt.request_id !== request.request_id ||
    !sameOwner(receipt.previous_owner, {
      pid: request.owner_pid,
      processInstanceID: request.owner_process_instance_id,
      occurrenceID: request.runtime_occurrence_id,
    }) ||
    receipt.successor.pid !== ready.target_pid ||
    receipt.successor.processInstanceID !== ready.target_process_instance_id ||
    receipt.helper.pid !== helper.helper_pid ||
    receipt.helper.processInstanceID !== helper.helper_process_instance_id ||
    application.request_id !== request.request_id ||
    !sameOwner(application.successor, receipt.successor)
  ) {
    throw new Error("Native transfer receipt does not match its exact request/helper/target")
  }
  return receipt
}
/** Only the exact helper's death permits another process to finish its publication. */
export async function recoverPendingTransfer(
  root: string,
  request: DurableWindowsRequest,
  ready: WindowsReadyMarker,
  helper: WindowsHelperMarker,
  observe: import("@/runtime/process-occurrence").RuntimeProcessOccurrenceObserver,
) {
  assertWindowsRequestUnicode(root)
  const raw = await readJsonFile(path.join(root, "transfer-pending.json"))
  if (raw === undefined) return
  const pending = TransferReceiptSchema.extend({ outcome: z.literal("pending") }).parse(raw)
  const application = await readJsonFile(path.join(root, "restart-ready.json"))
  const receipt = parseTransferReceipt({ ...pending, outcome: "committed" }, request, ready, helper, application)
  const intent = z
    .object({
      protocol: z.literal(1),
      request_id: z.string(),
      expected_owner: OwnerSchema,
      successor: OwnerSchema,
    })
    .strict()
    .parse(await readJsonFile(path.join(root, "transfer-request.json")))
  if (
    intent.request_id !== request.request_id ||
    !sameOwner(intent.expected_owner, receipt.previous_owner) ||
    !sameOwner(intent.successor, receipt.successor)
  )
    throw new Error("Transfer intent differs from native preparation")
  if (observe({ ...receipt.helper, occurrenceID: request.runtime_occurrence_id }) !== "dead_or_reused") return
  const state = observe(receipt.successor)
  if (state === "unknown_live") throw new Error("Pending transfer successor identity remains unresolved")
  // Both possible lifetime references have closed. The Job retains kill-on-close
  // on either side of the interrupted handoff.
  if (state === "dead_or_reused") return { kind: "job_closed" } as const
  const destination = path.join(root, "transfer-receipt.json")
  await Filesystem.writeDurableAtomicIfAbsent(destination, JSON.stringify(receipt))
  const committed = parseTransferReceipt(await readJsonFile(destination), request, ready, helper, application)
  return { kind: "committed", receipt: committed } as const
}

export function diagnosticTail(file: string) {
  let fd: number | undefined
  try {
    fd = openSync(file, "r")
    const size = fstatSync(fd).size
    const bytes = Buffer.alloc(Math.min(8192, size))
    readSync(fd, bytes, 0, bytes.length, Math.max(0, size - bytes.length))
    return bytes.toString("utf8")
  } catch {
    return "Detached diagnostic log unavailable"
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
export async function createDetachedCommandContext(): Promise<DetachedCommandContext> {
  if (process.platform === "win32") assertWindowsRequestUnicode([Global.Path.temporary, Global.Path.log])
  const requestID = randomUUID()
  await fs.mkdir(Global.Path.log, { recursive: true })
  const context = Object.freeze({
    requestID,
    root:
      process.platform === "win32"
        ? path.resolve(Global.Path.temporary, "supervisor-" + requestID)
        : await Global.createTemporaryDirectory("supervisor-"),
    owner: Object.freeze({ ...currentRuntimeProcessOccurrence() }),
    diagnosticPath: path.join(Global.Path.log, `restart-${requestID}.log`),
  })
  detachedContexts.add(context)
  return context
}
export async function assertDetachedCommandAvailable(): Promise<void> {
  if (process.platform !== "win32") return
  const helper = resolveWindowsHelper()
  const result = await NodeProcess.run({
    command: { executable: helper, args: ["--detached-capability"] },
    ownership: "detached",
    timeoutMs: 15_000,
    maxOutputBytes: 4096,
    nothrow: true,
  }).catch((cause) => {
    throw new DetachedCommandAvailabilityError(
      "ownership_unobservable",
      "Detached helper capability could not be observed",
      { cause },
    )
  })
  if (result.receipt.exitCode !== 0)
    throw new DetachedCommandAvailabilityError(
      "helper_protocol_unavailable",
      `Windows process supervisor detached capability exited with code ${result.receipt.exitCode}`,
    )
  const capability = (() => {
    try {
      return z
        .object({ protocol: z.literal(3), containment: z.enum(["independent", "contained", "unobservable"]) })
        .strict()
        .parse(JSON.parse(new TextDecoder().decode(result.stdout)))
    } catch (cause) {
      throw new DetachedCommandAvailabilityError(
        "helper_protocol_unavailable",
        "Windows process supervisor protocol 3 detached capability is required",
        { cause },
      )
    }
  })()
  if (capability.containment === "contained")
    throw new DetachedCommandAvailabilityError(
      "containing_job",
      "Restart this backend through its containing process owner",
    )
  if (capability.containment === "unobservable")
    throw new DetachedCommandAvailabilityError(
      "ownership_unobservable",
      "Detached helper inherited containment could not be observed",
    )
}
export async function validateDetachedContext(context: DetachedCommandContext) {
  assertWindowsRequestUnicode(context)
  if (
    !detachedContexts.has(context) ||
    context.owner.pid !== process.pid ||
    context.owner.occurrenceID !== currentRuntimeProcessOccurrence().occurrenceID ||
    path.dirname(context.root) !== path.resolve(Global.Path.temporary) ||
    (process.platform !== "win32" &&
      path.dirname(await fs.realpath(context.root)) !== (await fs.realpath(Global.Path.temporary)))
  ) {
    throw new Error("Detached command context does not belong to this physical runtime")
  }
  detachedContexts.delete(context)
}
export function parseDurableWindowsRequest(value: unknown, requestDir: string): DurableWindowsRequest {
  assertWindowsRequestUnicode([requestDir, value])
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Windows supervisor request is not an object: ${requestDir}`)
  }
  const request = value as Record<string, unknown>
  const kind = request.kind
  const required = [
    "cancel_file",
    "cwd",
    "kind",
    "launch_failed_file",
    "owner_pid",
    "owner_process_instance_id",
    "ready_file",
    "request_id",
    "runtime_occurrence_id",
    ...(Object.hasOwn(request, "sandbox_profile") ? ["sandbox_profile"] : []),
    "settled_file",
    ...(Object.hasOwn(request, "terminate_children_on_root_exit") ? ["terminate_children_on_root_exit"] : []),
    ...(kind === "shell" || kind === "gated_shell"
      ? ["command", "shell"]
      : kind === "command"
        ? ["args", "detached", "executable"]
        : []),
    ...(kind === "gated_shell" ? ["start_gate_runtime"] : []),
  ].filter((key) => key !== "cwd" || Object.hasOwn(request, "cwd"))
  const keys = Object.keys(request).sort()
  required.sort()
  if (kind !== "shell" && kind !== "gated_shell" && kind !== "command") {
    throw new Error(`Windows supervisor request has unsupported kind: ${requestDir}`)
  }
  if (
    Object.hasOwn(request, "terminate_children_on_root_exit") &&
    typeof request.terminate_children_on_root_exit !== "boolean"
  ) {
    throw new Error(`Windows supervisor request has invalid foreground lifetime: ${requestDir}`)
  }
  if (Object.hasOwn(request, "sandbox_profile") && !isWindowsSandboxProfile(request.sandbox_profile)) {
    throw new Error(`Windows supervisor request has invalid sandbox profile: ${requestDir}`)
  }
  if (keys.length !== required.length || keys.some((key, index) => key !== required[index])) {
    throw new Error(`Windows supervisor request has unexpected fields: ${requestDir}`)
  }
  if (kind === "command" &&
      (typeof request.detached !== "boolean" || typeof request.executable !== "string" ||
       !Array.isArray(request.args) || !request.args.every((arg: unknown) => typeof arg === "string"))) {
    throw new TypeError(`Windows supervisor request requires executable, string arguments and boolean detached: ${requestDir}`)
  }
  if (kind !== "command" && (typeof request.shell !== "string" || typeof request.command !== "string"))
    throw new TypeError(`Windows supervisor request requires shell and command: ${requestDir}`)
  if (request.cwd != null && typeof request.cwd !== "string")
    throw new TypeError(`Windows supervisor request has invalid cwd: ${requestDir}`)
  if (kind === "gated_shell") {
    const runtime = request.start_gate_runtime
    if (!runtime || typeof runtime !== "object" || Array.isArray(runtime)) {
      throw new Error(`Windows supervisor request has invalid gated runtime: ${requestDir}`)
    }
    const plan = runtime as Record<string, unknown>
    if (
      Object.keys(plan).length !== 2 ||
      typeof plan.executable !== "string" ||
      plan.executable.length === 0 ||
      typeof plan.script !== "string" ||
      plan.script.length === 0
    ) {
      throw new Error(`Windows supervisor request has invalid gated runtime: ${requestDir}`)
    }
  }
  if (
    typeof request.request_id !== "string" ||
    request.request_id.length === 0 ||
    typeof request.owner_process_instance_id !== "string" ||
    request.owner_process_instance_id.trim().length === 0 ||
    typeof request.runtime_occurrence_id !== "string" ||
    request.runtime_occurrence_id.trim().length === 0 ||
    !Number.isInteger(request.owner_pid) ||
    Number(request.owner_pid) <= 0 ||
    Number(request.owner_pid) > 0xffff_ffff
  ) {
    throw new Error(`Windows supervisor request has invalid owner identity: ${requestDir}`)
  }
  const expectedPaths = {
    ready_file: path.join(requestDir, "ready.json"),
    launch_failed_file: path.join(requestDir, "launch-failed.json"),
    cancel_file: path.join(requestDir, "cancel"),
    settled_file: path.join(requestDir, "settled.json"),
  }
  for (const [field, expected] of Object.entries(expectedPaths)) {
    const actual = request[field]
    if (typeof actual !== "string" || normalizeCwd(actual) !== normalizeCwd(expected)) {
      throw new Error(`Windows supervisor request ${field} is outside its exact request root: ${requestDir}`)
    }
  }
  return request as DurableWindowsRequest
}

export async function readJsonFile(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"))
  } catch (error) {
    if (errorCode(error) === "ENOENT") return undefined
    throw error
  }
}

export async function readWindowsHelperMarker(
  requestDir: string,
  request: DurableWindowsRequest,
): Promise<WindowsHelperMarker | undefined> {
  const raw = await readJsonFile(path.join(requestDir, "helper.json"))
  if (raw === undefined) return undefined
  return parseWindowsHelperMarker({
    text: JSON.stringify(raw),
    requestID: request.request_id,
    runtimeOccurrenceID: request.runtime_occurrence_id,
  })
}

export function normalizeCwd(cwd: string) {
  return path.resolve(Filesystem.windowsPath(cwd))
}

function parseWindowsHelperMarker(input: {
  text: string
  requestID: string
  runtimeOccurrenceID: string
}): WindowsHelperMarker {
  let value: unknown
  try {
    value = JSON.parse(input.text)
  } catch (error) {
    throw new Error(`Windows process supervisor helper marker is not valid JSON: ${errorMessage(error)}`)
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Windows process supervisor helper marker must be an object")
  }
  const marker = value as Record<string, unknown>
  const keys = Object.keys(marker).sort()
  const expectedKeys = ["helper_pid", "helper_process_instance_id", "protocol", "request_id", "runtime_occurrence_id"]
  if (keys.length !== expectedKeys.length || keys.some((key, index) => key !== expectedKeys[index])) {
    throw new Error("Windows process supervisor helper marker has unexpected fields")
  }
  if (marker.protocol !== 1) throw new Error("Windows process supervisor helper marker has invalid protocol")
  if (marker.request_id !== input.requestID) {
    throw new Error("Windows process supervisor helper marker request identity does not match")
  }
  if (marker.runtime_occurrence_id !== input.runtimeOccurrenceID) {
    throw new Error("Windows process supervisor helper marker runtime occurrence does not match")
  }
  if (!Number.isInteger(marker.helper_pid) || (marker.helper_pid as number) <= 0) {
    throw new Error("Windows process supervisor helper marker has invalid helper process id")
  }
  if (typeof marker.helper_process_instance_id !== "string" || marker.helper_process_instance_id.length === 0) {
    throw new Error("Windows process supervisor helper marker has invalid helper process instance identity")
  }
  return marker as WindowsHelperMarker
}
