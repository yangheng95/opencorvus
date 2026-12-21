import z from "zod"
import { PROCESS_SETTLEMENT_TIMEOUT_MS } from "@opencorvus-ai/util/process"
import { type RuntimeProcessOccurrenceInfo } from "@/runtime/process-occurrence"

export type DetachedCommandContext = Readonly<{
  requestID: string
  root: string
  owner: RuntimeProcessOccurrenceInfo
  diagnosticPath: string
}>
export const OwnerSchema = z
  .object({ occurrenceID: z.string().min(1), pid: z.number().int().positive(), processInstanceID: z.string().min(1) })
  .strict()
export const TransferReceiptSchema = z
  .object({
    protocol: z.literal(1),
    request_id: z.string().min(1),
    outcome: z.literal("committed"),
    previous_owner: OwnerSchema,
    successor: OwnerSchema,
    helper: z.object({ pid: z.number().int().positive(), processInstanceID: z.string().min(1) }).strict(),
  })
  .strict()
export type NativeTransferReceipt = z.infer<typeof TransferReceiptSchema>
export type OwnershipRelease =
  | { kind: "native_transfer"; receipt: NativeTransferReceipt }
  | {
      kind: "local_detached_release"
      previousOwner: RuntimeProcessOccurrenceInfo
      successor: RuntimeProcessOccurrenceInfo
    }
export type TaskCancellationRole = "mandatory" | "auxiliary"
export type WindowsSandboxProfile = import("@opencorvus-ai/util/windows-supervisor-receipts").WindowsSandboxProfile

export interface SpawnOptions {
  command: string
  shell: string
  cwd?: string
  env?: NodeJS.ProcessEnv
  stdin?: "ignore" | "pipe"
  gracefulTerminationMs?: number
  owner?: string
  taskCancellationRole?: TaskCancellationRole
  signal?: AbortSignal
  deadlineAt?: number
  /** Foreground commands reclaim their owned descendants when the root command exits. */
  terminateChildrenOnRootExit?: boolean
  /** Windows native kernel sandbox token + Job UI restriction profile enforced by opencorvus-process-supervisor. */
  windowsSandboxProfile?: WindowsSandboxProfile
}

export interface CommandSpawnOptions {
  executable: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  stdin?: "ignore" | "pipe"
  gracefulTerminationMs?: number
  owner?: string
  taskCancellationRole?: TaskCancellationRole
  signal?: AbortSignal
  deadlineAt?: number
  /** Launch a replacement process outside the current supervisor's native cleanup job. */
  detached?: DetachedCommandContext
  terminateChildrenOnRootExit?: boolean
  /** Windows native kernel sandbox token + Job UI restriction profile enforced by opencorvus-process-supervisor. */
  windowsSandboxProfile?: WindowsSandboxProfile
}

export type TaskProcessIdentity = Readonly<{ taskID: string; cwd: string }>
export type ShellStartAdmission = (handle: Handle) => Promise<void>

export interface Handle {
  pid: number
  stdin: NodeJS.WritableStream | null
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  /** Owned-tree settlement with the immutable root code. Output closure is independent. */
  exited: Promise<number>
  readonly cleanupFailures?: readonly unknown[]
  /** Original host exit fact when the adapter can distinguish exit code and signal. */
  terminalFact: Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>
  /** Completion of stdout/stderr delivery after physical exit. */
  outputSettled: Promise<void>
  /** One authoritative settlement: physical exit, output closure, and
   * supervisor-owned request cleanup. */
  settled: Promise<void>
  terminate(deadlineAt?: number): Promise<void>
  dispose(deadlineAt?: number): Promise<void>
  unref(): void
  transferOwnership?(successor: RuntimeProcessOccurrenceInfo): Promise<OwnershipRelease>
}

export const TERMINATION_CLEANUP_TIMEOUT_MS = PROCESS_SETTLEMENT_TIMEOUT_MS
export const TERMINATION_EXIT_TIMEOUT_MS = PROCESS_SETTLEMENT_TIMEOUT_MS

export type Factory = (opts: SpawnOptions) => Promise<Handle>
export type CommandFactory = (opts: CommandSpawnOptions) => Promise<Handle>
export type WindowsOutputObserver = (stdout: NodeJS.ReadableStream, stderr: NodeJS.ReadableStream) => void
export type WindowsRequestObserver = (request: Readonly<Record<string, unknown>>) => void
export type DurableWindowsRequest = {
  kind: "shell" | "gated_shell" | "command"
  detached?: boolean
  terminate_children_on_root_exit?: boolean
  sandbox_profile?: WindowsSandboxProfile
  request_id: string
  ready_file: string
  launch_failed_file: string
  cancel_file: string
  settled_file: string
  owner_pid: number
  owner_process_instance_id: string
  runtime_occurrence_id: string
}

export type WindowsHelperMarker = {
  protocol: 1
  request_id: string
  helper_pid: number
  helper_process_instance_id: string
  runtime_occurrence_id: string
}
