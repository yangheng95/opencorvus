import fs from "node:fs/promises"
import path from "node:path"
import { observeWindowsRequest } from "@opencorvus-ai/util/windows-supervisor-receipts"
import { Global } from "@/global"
import {
  cachedRuntimeProcessOccurrenceObserver,
  type RuntimeProcessOccurrenceObserver,
  type RuntimeProcessOccurrenceInfo,
} from "@/runtime/process-occurrence"
import { TERMINATION_CLEANUP_TIMEOUT_MS } from "./contracts"
import { errorCode, WindowsOrphanRequestArtifactUnknownError } from "./errors"
import {
  parseTransferReceipt,
  recoverPendingTransfer,
  parseDurableWindowsRequest,
  readJsonFile,
  readWindowsHelperMarker,
} from "./windows-transfer"

export type WindowsOrphanRequestRecoveryResult = {
  inspected: number
  removed: number
  retainedCurrent: number
  retainedLive: number
  /** Unreconcilable artifacts that also could not be quarantined; left in place. */
  retainedUnknown: number
  /** Unreconcilable artifacts moved aside so they can never gate a startup again. */
  quarantined: number
  unreconciled: WindowsOrphanRequestArtifactUnknownError[]
}

const ORPHAN_RECOVERY_TOTAL_BUDGET_MS = 10_000
const RECOVERY_QUARANTINE_DIRECTORY = "quarantine"

async function quarantineRequestArtifact(requestDir: string): Promise<void> {
  const root = path.join(Global.Path.temporary, RECOVERY_QUARANTINE_DIRECTORY)
  await fs.mkdir(root, { recursive: true })
  await fs.rename(requestDir, path.join(root, `${path.basename(requestDir)}-${Date.now()}`))
}

export async function recoverOrphanedWindowsRequests(input: {
  currentOccurrenceID: string
  timeoutMilliseconds?: number
  totalBudgetMilliseconds?: number
  observeProcessOccurrence?: RuntimeProcessOccurrenceObserver
}): Promise<WindowsOrphanRequestRecoveryResult> {
  const result: WindowsOrphanRequestRecoveryResult = {
    inspected: 0,
    removed: 0,
    retainedCurrent: 0,
    retainedLive: 0,
    retainedUnknown: 0,
    quarantined: 0,
    unreconciled: [],
  }
  if (process.platform !== "win32") return result
  const observeProcessOccurrence = input.observeProcessOccurrence ?? cachedRuntimeProcessOccurrenceObserver()
  function retain(owner: RuntimeProcessOccurrenceInfo) {
    if (owner.occurrenceID === input.currentOccurrenceID) {
      result.retainedCurrent++
      return true
    }
    const state = observeProcessOccurrence(owner)
    if (state === "dead_or_reused") return false
    if (state === "unknown_live") result.retainedUnknown++
    else result.retainedLive++
    return true
  }
  const budgetDeadline = Date.now() + (input.totalBudgetMilliseconds ?? ORPHAN_RECOVERY_TOTAL_BUDGET_MS)
  const entries = await fs.readdir(Global.Path.temporary, { withFileTypes: true }).catch((error) => {
    if (errorCode(error) === "ENOENT") return []
    throw error
  })
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("supervisor-")) continue
    const requestDir = path.join(Global.Path.temporary, entry.name)
    let mayBeTransferring = false
    result.inspected += 1
    try {
      const raw = await readJsonFile(path.join(requestDir, "request.json"))
      if (raw === undefined) throw new Error("request.json is missing")
      const request = parseDurableWindowsRequest(raw, requestDir)

      mayBeTransferring = request.detached === true
      const owner = {
        pid: request.owner_pid,
        processInstanceID: request.owner_process_instance_id,
        occurrenceID: request.runtime_occurrence_id,
      }
      const transferValue = await readJsonFile(path.join(requestDir, "transfer-receipt.json"))
      const pending =
        request.detached &&
        transferValue === undefined &&
        (await readJsonFile(path.join(requestDir, "transfer-pending.json"))) !== undefined
      if (transferValue === undefined && !pending && retain(owner)) continue
      const helper = await readWindowsHelperMarker(requestDir, request)
      const observation = observeWindowsRequest({
        directory: requestDir,
        requestID: request.request_id,
        runtimeOccurrenceID: request.runtime_occurrence_id,
        helperPID: helper?.helper_pid,
        detached: Boolean(request.detached),
        terminateChildrenOnRootExit: request.terminate_children_on_root_exit,
        sandboxProfile: request.sandbox_profile,
      })
      if (transferValue !== undefined) {
        const ready = await observation.readReady()
        if (!helper || !ready) throw new Error("Transferred request is missing helper or target identity")
        const transfer = parseTransferReceipt(
          transferValue,
          request,
          ready,
          helper,
          await readJsonFile(path.join(requestDir, "restart-ready.json")),
        )
        if (retain(transfer.successor)) continue
      }
      const helperDead =
        helper &&
        observeProcessOccurrence({
          pid: helper.helper_pid,
          processInstanceID: helper.helper_process_instance_id,
          occurrenceID: request.runtime_occurrence_id,
        }) === "dead_or_reused"
      if (pending && !helperDead && retain(owner)) continue
      if (await observation.readSettlement()) {
        await observation.retire()
      } else if (helperDead) {
        if (request.detached && transferValue === undefined) {
          const ready = await observation.readReady()
          const recovered =
            ready && (await recoverPendingTransfer(requestDir, request, ready, helper, observeProcessOccurrence))
          if (recovered?.kind === "committed") {
            if (retain(recovered.receipt.successor)) continue
          }
          if (recovered) {
            await observation.retireAfterOwnerDeath(recovered.kind)
            result.removed++
            continue
          }
          result.retainedUnknown++
          result.unreconciled.push(
            new WindowsOrphanRequestArtifactUnknownError(
              requestDir,
              new Error("Detached target settlement or committed transfer is unproven"),
              "retained",
            ),
          )
          continue
        }
        // Exact dead helper plus kill-on-close, or committed transfer plus exact dead successor.
        await observation.retireAfterOwnerDeath(transferValue !== undefined ? "committed" : "helper_only")
      } else {
        const deadline = Math.min(
          Date.now() + (input.timeoutMilliseconds ?? TERMINATION_CLEANUP_TIMEOUT_MS),
          budgetDeadline,
        )
        if (transferValue === undefined) await observation.cancel(deadline)
        await observation.waitForSettlement(deadline)
        await observation.retire()
      }
      result.removed++
    } catch (error) {
      // A detached helper may commit while an orphan scan is observing
      // cancellation. Its directory remains the successor's handoff channel.
      if (mayBeTransferring) {
        result.unreconciled.push(new WindowsOrphanRequestArtifactUnknownError(requestDir, error, "retained"))
        result.retainedUnknown++
        continue
      }
      try {
        await quarantineRequestArtifact(requestDir)
        result.unreconciled.push(new WindowsOrphanRequestArtifactUnknownError(requestDir, error, "quarantined"))
        result.quarantined += 1
      } catch (quarantineError) {
        result.unreconciled.push(
          new WindowsOrphanRequestArtifactUnknownError(requestDir, error, "quarantine_failed", quarantineError),
        )
        result.retainedUnknown += 1
      }
    }
  }
  return result
}
