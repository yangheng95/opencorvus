export type ProcessOwnership = "owned_tree" | "owned_process" | "detached"

export type ProcessStdio = "ignore" | "pipe" | "inherit"

export type ProcessTerminalReason =
  | "exited"
  | "terminated"
  | "aborted"
  | "deadline_exceeded"
  | "inactivity_timeout"
  | "output_limit"

export type ProcessCommand = Readonly<{ executable: string; args: readonly string[] }>

export type ProcessEnvironment = Readonly<Record<string, string | undefined>>

/** Host-neutral byte source. A facade handle has one output consumer. */
export interface ProcessByteSource extends AsyncIterable<Uint8Array> {}

/** Host-neutral, backpressure-aware input sink. */
export interface ProcessByteSink {
  write(chunk: Uint8Array): Promise<void>
  close(): Promise<void>
}

export interface ProcessSpawnRequest {
  command: ProcessCommand
  cwd?: string
  env?: ProcessEnvironment
  stdin?: "ignore" | "pipe"
  stdout?: ProcessStdio
  stderr?: ProcessStdio
  ownership?: ProcessOwnership
  terminateChildrenOnRootExit?: boolean
  windowsHide?: boolean
  /** On Windows the caller supplies pre-encoded arguments, including quotes.
   * Applies to both direct and owned_tree launches. */
  windowsVerbatimArguments?: boolean
  signal?: AbortSignal
  deadlineAt?: number
  gracefulTerminationMs?: number
  occurrenceID?: string
}

export interface ProcessTerminalReceipt {
  occurrenceID: string
  pid: number
  reason: ProcessTerminalReason
  exitCode: number | null
  signal: string | null
}

export interface ProcessSpawnedHandle {
  readonly occurrenceID: string
  readonly pid: number
  readonly stdin: ProcessByteSink | null
  readonly stdout: ProcessByteSource | null
  readonly stderr: ProcessByteSource | null
  readonly terminal: Promise<ProcessTerminalReceipt>
  readonly outputSettled: Promise<void>
  readonly settled: Promise<ProcessTerminalReceipt>
  terminate(reason?: Exclude<ProcessTerminalReason, "exited">): Promise<ProcessTerminalReceipt>
  dispose(): Promise<ProcessTerminalReceipt>
  unref(): void
}

export interface ProcessHandle extends ProcessSpawnedHandle {
  /** Release request signal/deadline ownership after a phased admission succeeds. */
  releaseControls(): "released" | "aborted" | "deadline_exceeded"
}

export interface ProcessRunRequest extends ProcessSpawnRequest {
  onStdout?: (chunk: Uint8Array) => void
  onStderr?: (chunk: Uint8Array) => void
  input?: Uint8Array | string | AsyncIterable<Uint8Array>
  nothrow?: boolean
  inactivityTimeoutMs?: number
  inactivityTimeoutMessage?: string
  timeoutMs?: number
  maxOutputBytes?: number
  onSpawned?: (handle: ProcessHandle) => void | Promise<void>
}

export interface ProcessRunResult {
  receipt: ProcessTerminalReceipt
  stdout: Uint8Array
  stderr: Uint8Array
}

export type ProcessSpawnerRequest = Omit<ProcessSpawnRequest, "signal" | "deadlineAt"> & {
  occurrenceID: string
  controlSignal: AbortSignal
  /** First cleanup or terminal observation starts the shared deadline. */
  settlementDeadline(): number
  settlementTimeoutMs: number
}

export type ProcessSpawner = (request: ProcessSpawnerRequest) => Promise<ProcessSpawnedHandle>

export interface ProcessFacade {
  spawn(request: ProcessSpawnRequest): Promise<ProcessHandle>
  run(request: ProcessRunRequest): Promise<ProcessRunResult>
}

export type ProcessFacadeOptions = Readonly<{ settlementTimeoutMs?: number }>

export type ResolvedProcessFacadeOptions = Pick<ProcessSpawnerRequest, "settlementDeadline" | "settlementTimeoutMs">
