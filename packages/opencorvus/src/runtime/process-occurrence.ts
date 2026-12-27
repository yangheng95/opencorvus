import { randomUUID } from "node:crypto"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import z from "zod"
import { ProcessRecoveryPhysicalEvidence } from "@/engine/process-recovery-fact"
import { Global } from "@/global"

const ProcessOccurrenceEnvelope = z
  .object({
    schema_version: z.literal(2),
    supervisor_observation_id: z.string().min(1),
    process_occurrence_id: z.string().min(1),
    predecessor_process_occurrence_id: z.string().min(1).nullable(),
    predecessor_envelope_path: z.string().min(1).nullable(),
    parent_pid: z.number().int().positive(),
    port: z.number().int().positive().max(65535).nullable(),
    pid: z.number().int().positive().nullable(),
    started_at_ms: z.number().int().positive(),
    executable_path: z.string().min(1),
    build_identity: z.string().min(1),
    sidecar_log_path: z.string().min(1),
    state: z.enum([
      "launching",
      "running",
      "spawn_failed",
      "ownership_failed",
      "occurrence_publish_failed",
      "graceful_exit",
      "shutdown_failed",
      "forced_exit",
      "early_exit",
    ]),
    shutdown_source: z.string().min(1).nullable(),
    shutdown_reason: z.string().min(1).nullable(),
    exit_code: z.number().int().nullable(),
    exit_signal: z.number().int().positive().nullable(),
    terminal_at_ms: z.number().int().positive().nullable(),
  })
  .strict()
  .refine((value) => value.port !== null || (value.state !== "running" && value.state !== "graceful_exit"), {
    path: ["port"],
    message: "A bound process occurrence requires a listener port",
  })

type ProcessOccurrenceEnvelope = z.infer<typeof ProcessOccurrenceEnvelope>
export type ProcessRecoveryPhysicalEvidence = z.infer<typeof ProcessRecoveryPhysicalEvidence>

const UNKNOWN_REASON = "No managed sidecar supervisor occurrence evidence is available for this backend process"

export interface RuntimeProcessOccurrenceInfo {
  pid: number
  processInstanceID: string
  occurrenceID: string
}

export type RuntimeProcessOccurrenceObservation = "exact_live" | "dead_or_reused" | "unknown_live"
export type RuntimeProcessOccurrenceObserver = (
  owner: RuntimeProcessOccurrenceInfo,
) => RuntimeProcessOccurrenceObservation

let runtimeProcessOccurrence: RuntimeProcessOccurrenceInfo | undefined

const DOTNET_EPOCH_OFFSET_TICKS = 504_911_232_000_000_000n
const WINDOWS_SYSTEM_PROCESS_INFORMATION_CLASS = 5
const WINDOWS_STATUS_SUCCESS = 0
const WINDOWS_STATUS_INFO_LENGTH_MISMATCH = -1073741820
const WINDOWS_SPI_INITIAL_BUFFER_BYTES = 512 * 1024
const WINDOWS_SPI_MAX_BUFFER_BYTES = 64 * 1024 * 1024
const WINDOWS_SPI_MAX_ATTEMPTS = 8
// 64-bit Windows (x64 / arm64) SYSTEM_PROCESS_INFORMATION fixed-header offsets:
// NextEntryOffset (+0, u32), NumberOfThreads (+4, u32), CreateTime (+32, u64 FILETIME), UniqueProcessId (+80, u64).
const WINDOWS_SPI_MIN_ENTRY_BYTES = 88
const WINDOWS_SPI_OFFSET_NUMBER_OF_THREADS = 4
const WINDOWS_SPI_OFFSET_CREATE_TIME = 32
const WINDOWS_SPI_OFFSET_UNIQUE_PROCESS_ID = 80

type WindowsNtdllBinding = {
  symbols: {
    NtQuerySystemInformation(
      systemInformationClass: number,
      systemInformation: unknown,
      systemInformationLength: number,
      returnLength: unknown,
    ): number
  }
}

let cachedWindowsNtdll: WindowsNtdllBinding | undefined

function windowsNtdll(): WindowsNtdllBinding {
  if (!cachedWindowsNtdll) {
    const { dlopen, FFIType } = require("bun:ffi") as typeof import("bun:ffi")
    cachedWindowsNtdll = dlopen("ntdll.dll", {
      NtQuerySystemInformation: {
        args: [FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.ptr],
        returns: FFIType.i32,
      },
    }) as unknown as WindowsNtdllBinding
  }
  return cachedWindowsNtdll
}

type WindowsProcessQueryResult =
  | { kind: "live"; identity: string }
  | { kind: "absent" }
  | { kind: "failed"; cause: Error }

function windowsProcessInstanceIDFromFiletime(filetimeTicks: bigint): string {
  return `win32:${filetimeTicks + DOTNET_EPOCH_OFFSET_TICKS}`
}

function linuxProcessInstanceIDFromStat(stat: string): string | undefined {
  const fields = stat
    .slice(stat.lastIndexOf(")") + 2)
    .trim()
    .split(/\s+/)
  const startTicks = fields[19]
  return startTicks ? `linux:${startTicks}` : undefined
}

function posixProcessInstanceIDFromStart(platform: string, started: string): string | undefined {
  const value = started.trim()
  return value ? `${platform}:${value}` : undefined
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

function queryWindowsProcessInstance(pid: number): WindowsProcessQueryResult {
  if (!Number.isInteger(pid) || pid <= 0) return { kind: "absent" }
  if (process.arch !== "x64" && process.arch !== "arm64") {
    return {
      kind: "failed",
      cause: new Error(`Unsupported Windows architecture for SystemProcessInformation: ${process.arch}`),
    }
  }
  try {
    const { ptr } = require("bun:ffi") as typeof import("bun:ffi")
    const ntdll = windowsNtdll()
    const returnLength = Buffer.alloc(4)
    let size = WINDOWS_SPI_INITIAL_BUFFER_BYTES
    let buffer = Buffer.alloc(size)
    let status = WINDOWS_STATUS_INFO_LENGTH_MISMATCH
    for (let attempt = 0; attempt < WINDOWS_SPI_MAX_ATTEMPTS; attempt++) {
      status = ntdll.symbols.NtQuerySystemInformation(
        WINDOWS_SYSTEM_PROCESS_INFORMATION_CLASS,
        ptr(buffer),
        size,
        ptr(returnLength),
      )
      if (status === WINDOWS_STATUS_SUCCESS) break
      if (status !== WINDOWS_STATUS_INFO_LENGTH_MISMATCH) {
        return {
          kind: "failed",
          cause: new Error(`NtQuerySystemInformation(SystemProcessInformation) failed with NTSTATUS ${status}`),
        }
      }
      const hinted = returnLength.readUInt32LE(0)
      const nextSize = Math.max(size * 2, hinted + 65_536)
      if (nextSize > WINDOWS_SPI_MAX_BUFFER_BYTES) {
        return {
          kind: "failed",
          cause: new Error(`NtQuerySystemInformation buffer exceeded ${WINDOWS_SPI_MAX_BUFFER_BYTES} bytes`),
        }
      }
      size = nextSize
      buffer = Buffer.alloc(size)
    }
    if (status !== WINDOWS_STATUS_SUCCESS) {
      return {
        kind: "failed",
        cause: new Error(`NtQuerySystemInformation(SystemProcessInformation) exhausted buffer retries`),
      }
    }
    const target = BigInt(pid)
    let offset = 0
    while (offset + WINDOWS_SPI_MIN_ENTRY_BYTES <= buffer.length) {
      const nextOffset = buffer.readUInt32LE(offset)
      const uniqueProcessID = buffer.readBigUInt64LE(offset + WINDOWS_SPI_OFFSET_UNIQUE_PROCESS_ID)
      if (uniqueProcessID === target) {
        const threadCount = buffer.readUInt32LE(offset + WINDOWS_SPI_OFFSET_NUMBER_OF_THREADS)
        const createTime = buffer.readBigUInt64LE(offset + WINDOWS_SPI_OFFSET_CREATE_TIME)
        if (threadCount === 0 || createTime === 0n) return { kind: "absent" }
        return { kind: "live", identity: windowsProcessInstanceIDFromFiletime(createTime) }
      }
      if (nextOffset === 0) return { kind: "absent" }
      if (nextOffset < WINDOWS_SPI_MIN_ENTRY_BYTES || offset + nextOffset + WINDOWS_SPI_MIN_ENTRY_BYTES > buffer.length) {
        return {
          kind: "failed",
          cause: new Error(`Malformed SYSTEM_PROCESS_INFORMATION NextEntryOffset ${nextOffset} at offset ${offset}`),
        }
      }
      offset += nextOffset
    }
    return { kind: "absent" }
  } catch (error) {
    return { kind: "failed", cause: error instanceof Error ? error : new Error(String(error)) }
  }
}

function windowsProcessInstanceID(pid: number): string | undefined {
  const queried = queryWindowsProcessInstance(pid)
  if (queried.kind === "live") return queried.identity
  if (queried.kind === "failed") throw queried.cause
  return undefined
}

/** Physical containment of this process, never a launcher-name heuristic. */
export function currentWindowsProcessIsInJob(): boolean {
  if (process.platform !== "win32") throw new Error("Windows Job observation requires Windows")
  const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi")
  const kernel32 = dlopen("kernel32.dll", {
    GetCurrentProcess: { args: [], returns: FFIType.ptr },
    IsProcessInJob: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
  })
  try {
    const result = Buffer.alloc(4)
    if (!kernel32.symbols.IsProcessInJob(kernel32.symbols.GetCurrentProcess(), null, ptr(result))) {
      throw new Error("Current Windows process Job containment is unobservable")
    }
    return result.readInt32LE() !== 0
  } finally {
    kernel32.close()
  }
}

function readProcessInstanceID(pid: number): string | undefined {
  if (process.platform === "linux") {
    const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8")
    return linuxProcessInstanceIDFromStat(stat)
  }
  if (process.platform === "win32") return windowsProcessInstanceID(pid)
  const value = execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 4096,
    timeout: 2_000,
  }).trim()
  return posixProcessInstanceIDFromStart(os.platform(), value)
}

function processInstanceID(pid: number): string | undefined {
  try {
    return readProcessInstanceID(pid)
  } catch {
    return undefined
  }
}

export class RuntimeProcessIdentityError extends Error {
  constructor(readonly pid: number, readonly platform: string, cause: unknown) {
    super(
      `Cannot establish runtime process-instance identity for PID ${pid} on ${platform}: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    )
    this.name = "RuntimeProcessIdentityError"
  }
}

function requireProcessInstanceID(pid: number): string {
  try {
    const identity = readProcessInstanceID(pid)
    if (!identity) throw new Error("Platform process reader returned no start identity")
    return identity
  } catch (cause) {
    throw new RuntimeProcessIdentityError(pid, process.platform, cause)
  }
}

export namespace ProcessInstanceIDTestHooks {
  export const windows = windowsProcessInstanceIDFromFiletime
  export const linux = linuxProcessInstanceIDFromStat
  export const posix = posixProcessInstanceIDFromStart
  export const require = requireProcessInstanceID
}

let occurrenceOverrideForTest: string | undefined

/**
 * The occurrence identity every durable owner claim in this process writes.
 *
 * Owner claims are compared across processes — a dispatch lineage names the
 * process that must deliver it, and recovery asks whether that process is
 * still alive — so every writer has to derive its identity from this one
 * accessor. Two sources would let a claim and its liveness check disagree
 * about who "we" are.
 */
export function currentRuntimeOccurrenceID(): string {
  return occurrenceOverrideForTest ?? currentRuntimeProcessOccurrence().occurrenceID
}

/** Stand in for a different runtime process. Tests use it to model a peer
 * backend sharing one database. Returns the prior value. */
export function replaceRuntimeOccurrenceIDForTest(value: string | undefined): string | undefined {
  const prior = occurrenceOverrideForTest
  occurrenceOverrideForTest = value
  return prior
}

/** Exact process-lifetime identity used by durable execution leases and orphan
 * recovery. It is independent of every database path and listener. */
export function currentRuntimeProcessOccurrence(): RuntimeProcessOccurrenceInfo {
  if (!runtimeProcessOccurrence) {
    const instanceID = requireProcessInstanceID(process.pid)
    runtimeProcessOccurrence = {
      pid: process.pid,
      processInstanceID: instanceID,
      occurrenceID: randomUUID(),
    }
  }
  return { ...runtimeProcessOccurrence }
}

/**
 * The occurrence of another process that is alive right now.
 *
 * A supervisor's PID alone is not an identity — the operating system reuses
 * process numbers — so a child that must outlive nothing binds to the
 * fingerprint observed while its host is demonstrably running. A platform
 * that cannot fingerprint returns undefined, and the caller keeps the weaker
 * liveness answer rather than inventing one.
 */
export function observedProcessOccurrence(pid: number): RuntimeProcessOccurrenceInfo | undefined {
  const instanceID = processInstanceID(pid)
  if (!instanceID) return undefined
  return { pid, processInstanceID: instanceID, occurrenceID: randomUUID() }
}

export function observeRuntimeProcessOccurrence(
  owner: RuntimeProcessOccurrenceInfo,
): RuntimeProcessOccurrenceObservation {
  if (process.platform === "win32") {
    const queried = queryWindowsProcessInstance(owner.pid)
    if (queried.kind === "live") {
      return queried.identity === owner.processInstanceID ? "exact_live" : "dead_or_reused"
    }
    if (queried.kind === "absent") return "dead_or_reused"
    return "unknown_live"
  }
  const observedInstanceID = processInstanceID(owner.pid)
  if (observedInstanceID === owner.processInstanceID) return "exact_live"
  if (observedInstanceID !== undefined) return "dead_or_reused"
  return isProcessAlive(owner.pid) ? "unknown_live" : "dead_or_reused"
}

export function cachedRuntimeProcessOccurrenceObserver(
  observe: RuntimeProcessOccurrenceObserver = observeRuntimeProcessOccurrence,
): RuntimeProcessOccurrenceObserver {
  const observations = new Map<string, RuntimeProcessOccurrenceObservation>()
  return (owner) => {
    const key = `${owner.pid}\0${owner.processInstanceID}`
    const cached = observations.get(key)
    if (cached) return cached
    const observation = observe(owner)
    observations.set(key, observation)
    return observation
  }
}

type ProcessOccurrenceEvidenceErrorReason =
  | "path_not_absolute"
  | "outside_managed_occurrence_directory"
  | "physical_path_escape"
  | "not_regular_file"
  | "unreadable_or_invalid_envelope"
  | "identity_mismatch"

export class ProcessOccurrenceEvidenceError extends Error {
  override readonly name = "ProcessOccurrenceEvidenceError"
  readonly code = "PROCESS_OCCURRENCE_EVIDENCE_INVALID"

  constructor(
    readonly reason: ProcessOccurrenceEvidenceErrorReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

function unknownPhysicalEvidence(): ProcessRecoveryPhysicalEvidence {
  return {
    kind: "unmanaged_process_cause_unknown",
    reason: UNKNOWN_REASON,
  }
}

function occurrenceDirectory(): string {
  return path.resolve(Global.Path.data, "process-occurrences")
}

function samePhysicalPath(left: string, right: string): boolean {
  if (process.platform === "win32") return left.toLowerCase() === right.toLowerCase()
  return left === right
}

function readExactEnvelope(file: string): ProcessOccurrenceEnvelope {
  if (!path.isAbsolute(file)) {
    throw new ProcessOccurrenceEvidenceError(
      "path_not_absolute",
      `Supervisor process occurrence path is not absolute: ${file}`,
    )
  }
  const directory = occurrenceDirectory()
  const resolvedFile = path.resolve(file)
  if (!samePhysicalPath(path.dirname(resolvedFile), directory)) {
    throw new ProcessOccurrenceEvidenceError(
      "outside_managed_occurrence_directory",
      `Supervisor process occurrence path is outside the managed occurrence directory: ${file}`,
    )
  }
  try {
    const physicalDirectory = fs.realpathSync.native(directory)
    const physicalFile = fs.realpathSync.native(resolvedFile)
    if (!samePhysicalPath(path.dirname(physicalFile), physicalDirectory)) {
      throw new ProcessOccurrenceEvidenceError(
        "physical_path_escape",
        `Supervisor process occurrence path resolves outside the managed occurrence directory: ${file}`,
      )
    }
    if (!fs.statSync(physicalFile).isFile()) {
      throw new ProcessOccurrenceEvidenceError(
        "not_regular_file",
        `Supervisor process occurrence path is not a regular file: ${file}`,
      )
    }
    return ProcessOccurrenceEnvelope.parse(JSON.parse(fs.readFileSync(physicalFile, "utf8")))
  } catch (error) {
    if (error instanceof ProcessOccurrenceEvidenceError) throw error
    throw new ProcessOccurrenceEvidenceError(
      "unreadable_or_invalid_envelope",
      `Supervisor process occurrence envelope is unreadable or invalid: ${file}`,
      { cause: error },
    )
  }
}

function managedEvidence(file: string, envelope: ProcessOccurrenceEnvelope): ProcessRecoveryPhysicalEvidence {
  return {
    kind: "managed_process_occurrence",
    process_occurrence_id: envelope.process_occurrence_id,
    supervisor_observation_id: envelope.supervisor_observation_id,
    envelope_path: path.resolve(file),
  }
}

export function validateProcessPhysicalEvidence(
  evidence: ProcessRecoveryPhysicalEvidence,
): ProcessRecoveryPhysicalEvidence {
  const parsed = ProcessRecoveryPhysicalEvidence.parse(evidence)
  if (parsed.kind === "unmanaged_process_cause_unknown") return parsed
  const envelope = readExactEnvelope(parsed.envelope_path)
  if (
    envelope.process_occurrence_id !== parsed.process_occurrence_id ||
    envelope.supervisor_observation_id !== parsed.supervisor_observation_id
  ) {
    throw new ProcessOccurrenceEvidenceError(
      "identity_mismatch",
      `Managed process occurrence evidence ${parsed.process_occurrence_id} no longer matches its envelope`,
    )
  }
  return parsed
}

export function currentProcessPhysicalEvidence(): ProcessRecoveryPhysicalEvidence {
  const id = process.env.OPENCORVUS_PROCESS_OCCURRENCE_ID?.trim()
  const file = process.env.OPENCORVUS_PROCESS_OCCURRENCE_PATH?.trim()
  if (!id && !file) return unknownPhysicalEvidence()
  if (!id || !file) throw new Error("Managed backend current process occurrence identity is incomplete")
  const envelope = readExactEnvelope(file)
  if (envelope.process_occurrence_id !== id) {
    throw new Error(
      `Managed backend occurrence ${id} does not match supervisor envelope ${envelope.process_occurrence_id}`,
    )
  }
  if (envelope.pid !== process.pid) {
    throw new Error(`Managed backend occurrence ${id} belongs to process ${envelope.pid ?? "null"}, not ${process.pid}`)
  }
  if (envelope.state !== "running" && envelope.state !== "launching") {
    throw new Error(`Managed backend occurrence ${id} is not running: ${envelope.state}`)
  }
  return managedEvidence(file, envelope)
}

const ProcessShutdownRequest = z
  .object({
    schema_version: z.literal(1),
    process_occurrence_id: z.string().min(1),
    source: z.enum([
      "tauri-supervisor",
      "managed-parent-watchdog",
      "http-client",
      "internal-restart",
      "process-signal",
    ]),
    reason: z.string().min(1),
    requested_at_ms: z.number().int().positive(),
    phase: z.enum(["admitted","settled","failed"]),
  })
  .strict()

export function recordCurrentProcessShutdownRequest(input: {
  phase: z.infer<typeof ProcessShutdownRequest>["phase"]
  requestedAt: number
  source: z.infer<typeof ProcessShutdownRequest>["source"]
  reason: string
  processOccurrenceID?: string
}): void {
  const evidence = currentProcessPhysicalEvidence()
  if (evidence.kind !== "managed_process_occurrence") return
  if (input.processOccurrenceID && input.processOccurrenceID !== evidence.process_occurrence_id) {
    throw new Error(
      `Shutdown request occurrence ${input.processOccurrenceID} does not match ${evidence.process_occurrence_id}`,
    )
  }
  const target = process.env.OPENCORVUS_PROCESS_SHUTDOWN_REQUEST_PATH?.trim()
  if (!target || !path.isAbsolute(target) || path.dirname(path.resolve(target)) !== occurrenceDirectory()) {
    throw new Error("Managed backend shutdown request path is missing or outside the occurrence directory")
  }
  const request = ProcessShutdownRequest.parse({
    schema_version: 1,
    process_occurrence_id: evidence.process_occurrence_id,
    source: input.source,
    reason: input.reason,
    requested_at_ms: input.requestedAt,
    phase: input.phase,
  })
  const temporary = `${target}.${process.pid}.tmp`
  fs.writeFileSync(temporary, JSON.stringify(request, null, 2))
  fs.renameSync(temporary, target)
}
