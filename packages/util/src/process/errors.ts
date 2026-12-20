import { type ProcessRunResult, type ProcessCommand, type ProcessTerminalReceipt } from "./contracts.js"
import { asError, formatCommand } from "./shared.js"

export class ProcessAbortedError extends Error {
  override readonly name = "ProcessAbortedError"
  constructor(
    message: string,
    readonly result?: ProcessRunResult,
  ) {
    super(message)
  }
}

export class ProcessDeadlineExceededError extends Error {
  override readonly name = "ProcessDeadlineExceededError"
  constructor(
    message: string,
    readonly result?: ProcessRunResult,
  ) {
    super(message)
  }
}

export class ProcessSettlementUncertainError extends Error {
  override readonly name = "ProcessSettlementUncertainError"
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
  }
}

export class ProcessOutputObserverError extends Error {
  override readonly name = "ProcessOutputObserverError"
  constructor(
    readonly result: ProcessRunResult,
    cause: unknown,
  ) {
    super(`Process output observer failed: ${asError(cause).message}`, { cause })
  }
}

/** Execution failed before a complete physical/output receipt was available. */
export class ProcessExecutionError extends Error {
  override readonly name = "ProcessExecutionError"
  constructor(
    cause: unknown,
    readonly stdout: Uint8Array,
    readonly stderr: Uint8Array,
    readonly stage: "output" | "execution" | "settlement" = "execution",
  ) {
    super(`Process execution failed: ${asError(cause).message}`, { cause })
  }
}

export class ProcessInactivityTimeoutError extends Error {
  override readonly name = "ProcessInactivityTimeoutError"
  constructor(
    message: string,
    readonly result: ProcessRunResult,
  ) {
    super(message)
  }
}

export class ProcessOutputLimitError extends Error {
  override readonly name = "ProcessOutputLimitError"
  constructor(
    message: string,
    readonly result: ProcessRunResult,
  ) {
    super(message)
  }
}

export class ProcessRunFailedError extends Error {
  override readonly name = "ProcessRunFailedError"
  constructor(
    readonly command: ProcessCommand,
    readonly receipt: ProcessTerminalReceipt,
    readonly stdout: Uint8Array,
    readonly stderr: Uint8Array,
  ) {
    const detail = new TextDecoder().decode(stderr).trim()
    super(
      `Command failed with code ${receipt.exitCode ?? "null"}: ${formatCommand(command)}${detail ? `\n${detail}` : ""}`,
    )
  }
}
