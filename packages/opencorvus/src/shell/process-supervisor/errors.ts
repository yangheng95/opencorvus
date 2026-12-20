import { type DetachedCommandContext, type OwnershipRelease } from "./contracts"

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === "string" ? code : undefined
}

export async function rethrowWithCleanup(
  primaryError: unknown,
  message: string,
  cleanup: Array<() => Promise<unknown>>,
): Promise<never> {
  const results = await Promise.allSettled(cleanup.map((operation) => Promise.resolve().then(operation)))
  const errors = [primaryError, ...results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []))]
  if (errors.length > 1) throw new AggregateError(errors, message)
  throw primaryError
}
export class ProcessOwnershipConflictError extends Error {
  override readonly name = "ProcessOwnershipConflictError"
}
export class ProcessOwnershipTransferredError extends Error {
  override readonly name = "ProcessOwnershipTransferredError"
  constructor(readonly release: OwnershipRelease) {
    super("Process ownership has transferred to the successor")
  }
}
export class ProcessOwnershipUncertainError extends Error {
  override readonly name = "ProcessOwnershipUncertainError"
  constructor(
    readonly context: DetachedCommandContext,
    options?: ErrorOptions,
  ) {
    super(`Detached process ownership is uncertain for request ${context.requestID}`, options)
  }
}
export class DetachedCommandAvailabilityError extends Error {
  override readonly name = "DetachedCommandAvailabilityError"
  constructor(
    readonly reason: "containing_job" | "ownership_unobservable" | "helper_protocol_unavailable",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}
export function combineFailures(message: string, failures: readonly unknown[]): unknown {
  const flattened = failures.flatMap((failure) =>
    failure instanceof AggregateError ? Array.from(failure.errors) : [failure],
  )
  const unique = Array.from(new Set(flattened))
  if (unique.length === 0) return new Error(message)
  if (unique.length === 1) return unique[0]
  return new AggregateError(unique, `${message}: ${unique.map(errorMessage).join("; ")}`)
}

export class WindowsOrphanRequestArtifactUnknownError extends Error {
  override readonly name = "WindowsOrphanRequestArtifactUnknownError"
  constructor(
    readonly requestDirectory: string,
    cause: unknown,
    readonly disposition: "retained" | "quarantined" | "quarantine_failed",
    readonly quarantineFailure?: unknown,
  ) {
    super(`Windows supervisor request artifact cannot be reconciled: ${requestDirectory}: ${errorMessage(cause)}`, {
      cause,
    })
  }
}

const DIAGNOSTIC_COMMAND_PREVIEW_CHARS = 200

export function summarizeCommandForDiagnostic(command: string): string {
  const normalized = command.replace(/\s+/g, " ").trim()
  if (normalized.length <= DIAGNOSTIC_COMMAND_PREVIEW_CHARS && !/[\r\n]/.test(command)) {
    return command
  }
  let end = Math.min(normalized.length, DIAGNOSTIC_COMMAND_PREVIEW_CHARS)
  if (end > 0 && end < normalized.length) {
    const code = normalized.charCodeAt(end - 1)
    if (code >= 0xd800 && code <= 0xdbff) end--
  }
  const preview = normalized.slice(0, end)
  return end < normalized.length ? `${preview}... (${command.length} chars)` : `${preview} (${command.length} chars)`
}
