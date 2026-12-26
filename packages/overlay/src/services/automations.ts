import { apiPrincipal, sameConnectionIdentity } from "./api-state"
import { appStore } from "../store/app"
import {
  ApiError,
  apiJson,
  captureApiAuthority,
  getServerUrl,
  isApiAuthorityCurrent,
  serverSettledRequest,
  type ApiAuthority,
} from "./api"
import { isUncertainMutationReceipt, settleMutationReceipt } from "./mutation-receipt"
import { directoryScopedPath } from "./task-path"
import { randomUUID } from "../utils/random-id"
import type {
  GlobalAutomationsCreateData,
  GlobalAutomationsCreateResponse,
  GlobalAutomationsDeleteData,
  GlobalAutomationsDeleteResponses,
  GlobalAutomationsListResponses,
  GlobalAutomationsRunResponses,
  GlobalAutomationsUpdateData,
} from "@opencorvus-ai/sdk"

export type AutomationView = GlobalAutomationsListResponses[200][number]
export type AutomationTarget = AutomationView["target"]
export type AutomationScope = AutomationTarget["scope"]
export type AutomationStatus = AutomationView["status"]
export type AutomationExecutionMode = AutomationView["executionMode"]
export type AutomationRunView = GlobalAutomationsRunResponses[200][number]
export type AutomationRunSession = NonNullable<AutomationRunView["session"]>
export type AutomationInput = GlobalAutomationsCreateData["body"]
export type AutomationUpdate = GlobalAutomationsUpdateData["body"]

const jsonHeaders = { "Content-Type": "application/json" }

function automationPath(suffix = ""): string {
  return `/global/automations${suffix}`
}

export function listAutomations(signal?: AbortSignal, authority?: ApiAuthority): Promise<AutomationView[]> {
  return apiJson<AutomationView[]>(automationPath(), { signal, authority })
}

export class AutomationWriteUnconfirmedError extends AggregateError {
  override readonly name = "AutomationWriteUnconfirmedError"

  constructor(cause: unknown) {
    super([cause], "The scheduled task write receipt could not be confirmed.")
  }
}

async function confirmAutomationWrite<T>(authority: ApiAuthority, write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (cause) {
    if (!isApiAuthorityCurrent(authority) || !isUncertainMutationReceipt(cause)) throw cause
    throw new AutomationWriteUnconfirmedError(cause)
  }
}

export function createAutomation(
  input: AutomationInput,
  authority = captureApiAuthority(),
): Promise<GlobalAutomationsCreateResponse> {
  return confirmAutomationWrite(authority, async () => {
    const receipt = await apiJson<GlobalAutomationsCreateResponse>(automationPath(), {
      authority,
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify(input),
    })
    if (
      typeof receipt?.id !== "string" || !receipt.id.trim() ||
      receipt.revisionId !== receipt.id || receipt.name !== input.name ||
      (receipt.nextRun !== null && !Number.isFinite(receipt.nextRun))
    ) {
      throw new Error("The scheduled task creation receipt is invalid.")
    }
    return receipt
  })
}

function updateAutomation(id: string, input: AutomationUpdate, authority: ApiAuthority): Promise<AutomationView> {
  return apiJson(automationPath(`/${encodeURIComponent(id)}`), {
    authority,
    method: "PATCH",
    headers: jsonHeaders,
    body: JSON.stringify(input),
  })
}

export function editAutomation(
  id: string,
  input: AutomationUpdate & { requestID: string },
  authority = captureApiAuthority(),
): Promise<AutomationView> {
  return confirmAutomationWrite(authority, async () => {
    const receipt = await updateAutomation(id, input, authority)
    if (
      receipt?.id !== id || typeof receipt.revisionId !== "string" || !receipt.revisionId.trim() ||
      receipt.revisionId === input.expectedRevisionId || (input.name !== undefined && receipt.name !== input.name)
    ) {
      throw new Error("The scheduled task edit receipt is invalid.")
    }
    return receipt
  })
}

export class AutomationStatusUnconfirmedError extends AggregateError {
  override readonly name = "AutomationStatusUnconfirmedError"

  constructor(receiptError: unknown, verificationError: unknown) {
    super([receiptError, verificationError], "The requested scheduled task status could not be confirmed.")
  }
}

export function changeAutomationStatus(
  id: string,
  expectedRevisionId: string,
  status: AutomationStatus,
  authority = captureApiAuthority(),
): Promise<AutomationView> {
  const confirm = (row: AutomationView | undefined) => {
    if (
      row?.id !== id || row.status !== status ||
      typeof row.revisionId !== "string" || !row.revisionId.trim() || row.revisionId === expectedRevisionId
    ) {
      throw new Error("The current scheduled task does not confirm the requested status and revision.")
    }
    return row
  }
  return settleMutationReceipt({
    authority,
    write: async () => confirm(await updateAutomation(id, { status, expectedRevisionId }, authority)),
    verify: async () => confirm((await listAutomations(undefined, authority)).find((row) => row.id === id)),
    UnconfirmedError: AutomationStatusUnconfirmedError,
  })
}

export function automationErrorName(error: unknown): unknown {
  return error instanceof ApiError && error.body && typeof error.body === "object"
    ? (error.body as { name?: unknown }).name
    : undefined
}

export function manualRunFailure(error: unknown): "pending" | "conflict" | "unconfirmed" | "failed" {
  const name = automationErrorName(error)
  if (name === "AutomationRunningConflictError") return "conflict"
  if (name === "AutomationManualRunPendingError") return "pending"
  if (name === "AutomationManualRunReceiptUnavailableError") return "failed"
  return isUncertainMutationReceipt(error) ? "unconfirmed" : "failed"
}

interface ManualRunStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

function manualRunIdentity() {
  captureApiAuthority()
  const url = new URL(getServerUrl())
  const database = appStore.enginePaths?.database
  const server = appStore.serverPid && database ? ["managed", database] : [url.origin, url.pathname, database]
  return { server, principal: apiPrincipal(), origin: url.origin, path: url.pathname }
}

export function createManualRunReceipts(storage: ManualRunStorage, identity = manualRunIdentity) {
  function keys(id: string) {
    const { server, principal, origin, path } = identity()
    return {
      current: JSON.stringify(["opencorvus.automation-manual-run.v2", server, principal, id]),
      legacy: JSON.stringify(["opencorvus.automation-manual-run.v1", origin, path, id]),
    }
  }
  return {
    pending(id: string) {
      return storage.getItem(keys(id).current) !== null
    },
    async acquire(id: string, confirmOwner?: () => Promise<boolean>) {
      const { current, legacy } = keys(id)
      let requestID = storage.getItem(current)
      // v1 did not record a principal. Only migrate on explicit ownership confirmation.
      const previous = storage.getItem(legacy)
      if (!requestID && previous) {
        if (!confirmOwner || !await confirmOwner() || keys(id).current !== current ||
            storage.getItem(legacy) !== previous || storage.getItem(current) !== null)
          throw new DOMException("Manual receipt ownership unconfirmed", "AbortError")
        requestID = previous
        storage.setItem(current, previous)
        storage.removeItem(legacy)
      }
      if (!requestID) {
        requestID = randomUUID()
        storage.setItem(current, requestID)
      }
      const receipt = requestID
      return {
        requestID: receipt,
        retire() {
          if (storage.getItem(current) === receipt) storage.removeItem(current)
        },
      }
    },
  }
}

function manualReceipts() {
  return createManualRunReceipts(window.sessionStorage)
}

export function hasPendingAutomationRun(id: string): boolean {
  try {
    return manualReceipts().pending(id)
  } catch {
    return false
  }
}

// The server uses the HTTP disconnect signal for execution. Only cancel
// the local wait. A late reply cannot consume the key retained for replay.
function waitForManualReceipt<T>(response: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return response
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    signal.addEventListener("abort", cancel, { once: true })
    response.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel))
    if (signal.aborted) cancel()
  })
}

export async function runAutomationNow(
  id: string,
  signal?: AbortSignal,
  receipts = manualReceipts(),
  confirmOwner?: () => Promise<boolean>,
): Promise<AutomationRunView[]> {
  const authority = captureApiAuthority()
  signal?.throwIfAborted()
  const { requestID, retire } = await receipts.acquire(id, confirmOwner)
  try {
    const response = apiJson<AutomationRunView[]>(automationPath(`/${encodeURIComponent(id)}/run`), serverSettledRequest({
      authority,
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ requestID }),
    }))
    const runs = await waitForManualReceipt(response, signal)
    signal?.throwIfAborted()
    const fireID = Array.isArray(runs) ? runs[0]?.fireId : undefined
    if (!fireID || !runs.every((run) => run?.automationId === id && run.fireId === fireID && Boolean(run.id))) {
      throw new Error(`Automation ${id} returned an unreadable run receipt.`)
    }
    retire()
    return runs
  } catch (error) {
    const failure = manualRunFailure(error)
    if (!signal?.aborted && isApiAuthorityCurrent(authority) && (failure === "failed" || failure === "conflict")) retire()
    throw error
  }
}

export function listAutomationRuns(id: string, signal?: AbortSignal): Promise<AutomationRunView[]> {
  return apiJson(automationPath(`/${encodeURIComponent(id)}/runs`), { signal })
}

export function deleteAutomation(
  { id, revisionId, name }: Pick<AutomationView, "id" | "revisionId" | "name">,
  requestID: string,
  authority = captureApiAuthority(),
): Promise<GlobalAutomationsDeleteResponses[200]> {
  const input = { expectedRevisionId: revisionId, requestID } satisfies GlobalAutomationsDeleteData["query"]
  const query = new URLSearchParams(input)
  return confirmAutomationWrite(authority, async () => {
    const receipt = await apiJson<GlobalAutomationsDeleteResponses[200]>(
      `${automationPath(`/${encodeURIComponent(id)}`)}?${query}`,
      { method: "DELETE", authority },
    )
    if (receipt?.id !== id || receipt.name !== name) throw new Error("The scheduled task deletion receipt is invalid.")
    return receipt
  })
}

export async function resolveAutomationProjectID(directory: string): Promise<string> {
  const project = await apiJson<{ id: string }>(directoryScopedPath("project/current", directory, "automationProject"))
  return project.id
}

type PendingDefinition = {
  authority: ApiAuthority
  draft: string
  write: { kind: "create"; input: AutomationInput } |
    { kind: "edit"; id: string; input: AutomationUpdate & { requestID: string } }
}

// The unresolved occurrence outlives the editor. Replacement must name the exact
// occurrence that was presented for confirmation, even after an async target read.
let unresolved: PendingDefinition | undefined

export const automationDefinitionSubmission = {
  pending() {
    if (unresolved && !sameConnectionIdentity(unresolved.authority)) unresolved = undefined
    return unresolved
  },
  async submit(next: PendingDefinition, expected: PendingDefinition | undefined) {
    if (automationDefinitionSubmission.pending() !== expected) throw new Error("The pending scheduled task changed during preparation")
    const occurrence: PendingDefinition = { ...next, write: structuredClone(next.write) }
    const { write, authority } = occurrence
    unresolved = occurrence
    try {
      const receipt = write.kind === "edit"
        ? await editAutomation(write.id, write.input, authority)
        : await createAutomation(write.input, authority)
      if (unresolved === occurrence) unresolved = undefined
      return receipt.id
    } catch (cause) {
      if (unresolved === occurrence && !(cause instanceof AutomationWriteUnconfirmedError) &&
          isApiAuthorityCurrent(authority)) unresolved = undefined
      throw cause
    }
  },
}
