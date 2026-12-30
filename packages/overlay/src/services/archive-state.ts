import type { SessionDeleteResult } from "@opencorvus-ai/sdk"
import { apiJson, serverSettledRequest, type ApiAuthority } from "./api"
import { settleMutationReceipt } from "./mutation-receipt"

export class ArchiveStateUnconfirmedError extends AggregateError {
  override readonly name = "ArchiveStateUnconfirmedError"

  constructor(receiptError: unknown, verificationError: unknown) {
    super([receiptError, verificationError], "The requested archive state could not be confirmed.")
  }
}

export function matchesArchiveState(archivedAt: unknown, archived: boolean): boolean {
  return archived ? typeof archivedAt === "number" && Number.isFinite(archivedAt) : archivedAt === undefined
}

/**
 * Decide whether a backend connection recovery transition should automatically
 * retry a failed Archive page read. Only read failures ("initial" | "refresh")
 * are retried; mutations ("restore" | "delete") are never replayed.
 */
export function shouldAutoRetryArchiveOnReconnect(input: {
  previousStatus?: string
  nextStatus: string
  failureOperation?: "initial" | "append" | "refresh" | "restore" | "delete"
}): boolean {
  return (
    input.nextStatus === "online" &&
    input.previousStatus !== undefined &&
    input.previousStatus !== "online" &&
    (input.failureOperation === "initial" || input.failureOperation === "refresh")
  )
}

export function settleArchiveState<T>(input: {
  authority: ApiAuthority
  write: () => Promise<T>
  verify: () => Promise<T>
}): Promise<T> {
  return settleMutationReceipt({
    ...input,
    UnconfirmedError: ArchiveStateUnconfirmedError,
  })
}

export type ArchiveDeletionOptions = { expectedArchivedAt?: number; requestID?: string }

/** All deletion routes already carry a project query. Only Task and Mission accept provenance. */
export function requestDeletion(path: string, authority: ApiAuthority, options: ArchiveDeletionOptions): Promise<SessionDeleteResult>
export function requestDeletion(path: string, authority: ApiAuthority, options: ArchiveDeletionOptions, provenance: object): Promise<boolean>
export function requestDeletion(
  path: string,
  authority: ApiAuthority,
  { expectedArchivedAt, requestID }: ArchiveDeletionOptions,
  provenance?: object,
) {
  if (expectedArchivedAt !== undefined) {
    if (!Number.isSafeInteger(expectedArchivedAt) || expectedArchivedAt < 0) throw new Error("Invalid archive timestamp")
    path += `&expectedArchivedAt=${expectedArchivedAt}`
  }
  return apiJson<SessionDeleteResult | boolean>(path, serverSettledRequest({
    authority,
    method: "DELETE",
    headers: {
      ...(provenance ? { "Content-Type": "application/json" } : {}),
      ...(requestID ? { "x-opencorvus-request-id": requestID } : {}),
    },
    body: provenance ? JSON.stringify({ ...provenance, expectedArchivedAt }) : undefined,
  }))
}
