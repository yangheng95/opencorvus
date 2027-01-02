import { createSignal } from "solid-js"
import { apiPrincipal, onAuthChange, sameConnectionIdentity } from "./api-state"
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
  GlobalAutomationsFiresResponses,
  GlobalAutomationsListResponses,
  GlobalAutomationsRunResponses,
  GlobalAutomationsRunsResponses,
  GlobalAutomationsUpdateData,
} from "@opencorvus-ai/sdk"

export type AutomationView = GlobalAutomationsListResponses[200][number]
export type AutomationTarget = AutomationView["target"]
export type AutomationScope = AutomationTarget["scope"]
export type AutomationStatus = AutomationView["status"]
export type AutomationExecutionMode = AutomationView["executionMode"]
export type AutomationFireView = GlobalAutomationsFiresResponses[200][number]
export type AutomationRunView = GlobalAutomationsRunResponses[200][number]
export type AutomationRunSession = NonNullable<AutomationRunView["session"]>
type AutomationInput = GlobalAutomationsCreateData["body"]
type AutomationUpdate = GlobalAutomationsUpdateData["body"]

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

const settledManualReceipts = new Map<string, { requestID: string; runs: AutomationRunView[] }>()

const [manualRunSettlementRevision, setManualRunSettlementRevision] = createSignal(0)
export { manualRunSettlementRevision }
onAuthChange(() => settledManualReceipts.clear())

function isValidManualRunReceipt(id: string, runs: AutomationRunView[]): boolean {
  const fireID = Array.isArray(runs) ? runs[0]?.fireId : undefined
  return Boolean(fireID) && runs.every((run) => run?.automationId === id && run.fireId === fireID && Boolean(run.id))
}

interface ManualRunRequest {
  requestID: string
  expectedRevisionId?: string
}

export function createManualRunReceipts(storage: ManualRunStorage, identity = manualRunIdentity) {
  function keys(id: string) {
    const { server, principal, origin, path } = identity()
    const current = JSON.stringify(["opencorvus.automation-manual-run.v3", server, principal, id])
    const previous = JSON.stringify(["opencorvus.automation-manual-run.v2", server, principal, id])
    const pending = storage.getItem(previous)
    if (pending && storage.getItem(current) === null) {
      storage.setItem(current, JSON.stringify({ requestID: pending }))
      storage.removeItem(previous)
    }
    return {
      current,
      legacy: JSON.stringify(["opencorvus.automation-manual-run.v1", origin, path, id]),
    }
  }
  function read(key: string): ManualRunRequest | null {
    const raw = storage.getItem(key)
    if (raw === null) return null
    const value = JSON.parse(raw)
    if (typeof value?.requestID !== "string" || !value.requestID ||
        (value.expectedRevisionId !== undefined && typeof value.expectedRevisionId !== "string")) {
      throw new Error("Invalid manual run receipt")
    }
    return value
  }
  function retire(key: string, requestID: string) {
    if (read(key)?.requestID === requestID) storage.removeItem(key)
    if (settledManualReceipts.get(key)?.requestID === requestID) settledManualReceipts.delete(key)
  }
  return {
    storageKey(id: string) {
      return keys(id).current
    },
    pending(id: string) {
      return storage.getItem(keys(id).current) !== null
    },
    pendingRequestID(id: string) {
      return read(keys(id).current)?.requestID ?? null
    },
    retireExact(id: string, requestID: string) {
      retire(keys(id).current, requestID)
    },
    async acquire(id: string, revisionId: string, confirmOwner?: () => Promise<boolean>) {
      const { current, legacy } = keys(id)
      const pending = read(current)
      // v1 did not record a principal. Only migrate on explicit ownership confirmation.
      const previous = pending ? null : storage.getItem(legacy)
      if (previous) {
        if (!confirmOwner || !await confirmOwner() || keys(id).current !== current ||
            storage.getItem(legacy) !== previous || storage.getItem(current) !== null)
          throw new DOMException("Manual receipt ownership unconfirmed", "AbortError")
      }
      const requestID = pending?.requestID ?? previous ?? randomUUID()
      const expectedRevisionId = pending?.expectedRevisionId ?? revisionId
      if (pending?.expectedRevisionId === undefined) {
        storage.setItem(current, JSON.stringify({ requestID, expectedRevisionId }))
        if (previous) storage.removeItem(legacy)
      }
      return {
        key: current,
        requestID,
        expectedRevisionId,
        retire() {
          // An acquired receipt owns its captured principal's key across switches.
          retire(current, requestID)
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

/**
 * Reconcile a locally pending manual run receipt when the operator returns to
 * the automation surface after the original HTTP call already settled with an
 * authoritative server receipt for the exact same requestID and connection.
 */
export function reconcilePendingAutomationRun(
  id: string,
  receipts = manualReceipts(),
): AutomationRunView[] | undefined {
  try {
    const key = receipts.storageKey(id)
    const pendingID = receipts.pendingRequestID(id)
    const settled = settledManualReceipts.get(key)
    if (!settled) return undefined
    if (!pendingID || settled.requestID !== pendingID) {
      settledManualReceipts.delete(key)
      return undefined
    }
    receipts.retireExact(id, pendingID)
    return settled.runs
  } catch {
    return undefined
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
  { id, revisionId }: Pick<AutomationView, "id" | "revisionId">,
  signal?: AbortSignal,
  receipts = manualReceipts(),
  confirmOwner?: () => Promise<boolean>,
): Promise<AutomationRunView[]> {
  const authority = captureApiAuthority()
  signal?.throwIfAborted()
  const { key, requestID, expectedRevisionId, retire } = await receipts.acquire(id, revisionId, confirmOwner)
  if (settledManualReceipts.get(key)?.requestID !== requestID) settledManualReceipts.delete(key)
  const response = apiJson<AutomationRunView[]>(automationPath(`/${encodeURIComponent(id)}/run`), serverSettledRequest({
    authority,
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ requestID, expectedRevisionId }),
  }))
  try {
    const runs = await waitForManualReceipt(response, signal)
    signal?.throwIfAborted()
    if (!isValidManualRunReceipt(id, runs)) {
      throw new Error(`Automation ${id} returned an unreadable run receipt.`)
    }
    retire()
    return runs
  } catch (error) {
    if (signal?.aborted) {
      // Attach after cancellation so a reply racing the local abort is also observed.
      void response.then((runs) => {
        if (!isApiAuthorityCurrent(authority) || !isValidManualRunReceipt(id, runs)) return
        if (receipts.storageKey(id) !== key || receipts.pendingRequestID(id) !== requestID) return
        settledManualReceipts.set(key, { requestID, runs })
        setManualRunSettlementRevision(value => value + 1)
      }).catch(() => undefined)
    } else {
      const failure = manualRunFailure(error)
      if (isApiAuthorityCurrent(authority) && (failure === "failed" || failure === "conflict")) retire()
    }
    throw error
  }
}

export function listAutomationFires(
  id: string, signal?: AbortSignal, authority?: ApiAuthority,
): Promise<AutomationFireView[]> {
  return apiJson(automationPath(`/${encodeURIComponent(id)}/fires`), { signal, authority })
}

export function listAutomationRuns(
  id: string, signal?: AbortSignal, authority?: ApiAuthority,
): Promise<GlobalAutomationsRunsResponses[200]> {
  return apiJson(automationPath(`/${encodeURIComponent(id)}/runs`), { signal, authority })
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

/**
 * Determine whether a scheduled run history row should render a separate
 * "Target started ..." timestamp alongside the fire timestamp. Multi-target
 * child rows always display their target start; single-target heading rows only
 * show it when the formatted second-precision timestamp differs from the fire.
 */
export function shouldShowAutomationTargetStart(input: {
  heading: boolean
  fireStartedAt: number
  targetStartedAt: number | null | undefined
  formatTimestamp: (value: number) => string
}): boolean {
  if (typeof input.targetStartedAt !== "number" || !Number.isFinite(input.targetStartedAt)) {
    return false
  }
  if (!input.heading) return true
  if (input.targetStartedAt === input.fireStartedAt) return false
  return input.formatTimestamp(input.targetStartedAt) !== input.formatTimestamp(input.fireStartedAt)
}
