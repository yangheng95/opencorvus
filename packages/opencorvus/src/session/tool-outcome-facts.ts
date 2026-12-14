import { copiedCapabilityRevealMetadata } from "@/capability/reveal-receipt"
import { Identifier } from "@/id/id"
import { permissionAttemptIdentity } from "@/permission/ledger-facts"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { resultFromDurable } from "@/permission/execution-result"
import { PermissionExecutionResultTable, PermissionLedgerTable } from "@/permission/permission.sql"
import type { Database } from "@/storage/db"
import { and, eq, inArray } from "drizzle-orm"
import { MessageTable, SessionTable, ToolPartRequestTable, type ToolOutcomePartData } from "./session.sql"
import type { Message } from "./message"
import { normalizeToolResult } from "./tool-result-normalization"

const PERMISSION_RESULT_QUERY_CHUNK_SIZE = 200

export function toolOutcomePartIdentity(requestPartID: string): string {
  return Identifier.deterministic("part", `tool-outcome\0${requestPartID}`)
}

/** File Parts have local owners, even when their canonical bytes are shared. */
export function copiedToolResultBindings(
  tool: string,
  result: Pick<Message.ToolStateCompleted, "metadata" | "attachments">,
  owner: Pick<Message.Info, "sessionID" | "id">,
  messages: ReadonlyMap<string, string>,
  urls?: ReadonlyMap<string, string>,
) {
  return {
    metadata: tool === "capability_search" ? copiedCapabilityRevealMetadata(result.metadata, messages) : result.metadata,
    ...(result.attachments && {
      attachments: result.attachments.map(({ orderKey: _order, ...file }) => ({
        ...file,
        id: Identifier.ascending("part"),
        sessionID: owner.sessionID,
        messageID: owner.id,
        url: urls ? urls.get(file.url)! : file.url,
      })),
    }),
  }
}

function resolveDurableOutcomeOutput(
  stored: { kind?: string; value?: unknown } | undefined,
  attemptID: string,
  describe: () => string,
): string {
  if (!stored) {
    throw new Error(`${describe()} references missing Permission result ${attemptID}`)
  }
  return normalizeToolResult(resultFromDurable(stored)).output
}

/**
 * The canonical string output of a completed tool outcome. A completed outcome
 * either carries its output inline or defers it to a durable Permission result
 * through `resultAttemptID`; every reader that reconstructs persisted tool facts
 * must resolve both, or a deferred output reads as an absent one.
 */
export function completedToolOutcomeOutput(
  db: Database.TxOrDb,
  outcome: ToolOutcomePartData,
  describe: () => string,
): string | undefined {
  if (outcome.outcome !== "completed") return undefined
  if (!("resultAttemptID" in outcome) || !outcome.resultAttemptID) {
    return "output" in outcome ? outcome.output : undefined
  }
  const stored = db
    .select({ result: PermissionExecutionResultTable.result })
    .from(PermissionExecutionResultTable)
    .where(eq(PermissionExecutionResultTable.attempt_id, outcome.resultAttemptID))
    .get()?.result as { kind?: string; value?: unknown } | undefined
  return resolveDurableOutcomeOutput(stored, outcome.resultAttemptID, describe)
}

/** Batch-resolve canonical outputs for many Tool outcomes without per-row Permission lookups. */
export function completedToolOutcomeOutputs(
  db: Database.TxOrDb,
  outcomes: readonly { id: string; data: ToolOutcomePartData }[],
): Map<string, string> {
  const outputs = new Map<string, string>()
  if (outcomes.length === 0) return outputs
  const deferredAttemptIDs = new Set<string>()
  for (const entry of outcomes) {
    if (entry.data.outcome !== "completed") continue
    if ("resultAttemptID" in entry.data && entry.data.resultAttemptID) {
      deferredAttemptIDs.add(entry.data.resultAttemptID)
    } else if ("output" in entry.data && typeof entry.data.output === "string") {
      outputs.set(entry.id, entry.data.output)
    }
  }
  if (deferredAttemptIDs.size === 0) return outputs
  const storedByAttemptID = new Map<string, { kind?: string; value?: unknown }>()
  const attemptIDList = [...deferredAttemptIDs]
  for (let index = 0; index < attemptIDList.length; index += PERMISSION_RESULT_QUERY_CHUNK_SIZE) {
    const chunk = attemptIDList.slice(index, index + PERMISSION_RESULT_QUERY_CHUNK_SIZE)
    const rows = db
      .select({
        attemptID: PermissionExecutionResultTable.attempt_id,
        result: PermissionExecutionResultTable.result,
      })
      .from(PermissionExecutionResultTable)
      .where(inArray(PermissionExecutionResultTable.attempt_id, chunk))
      .all()
    for (const row of rows) {
      storedByAttemptID.set(row.attemptID, row.result as { kind?: string; value?: unknown })
    }
  }
  for (const entry of outcomes) {
    if (entry.data.outcome !== "completed") continue
    if (!("resultAttemptID" in entry.data) || !entry.data.resultAttemptID) continue
    outputs.set(
      entry.id,
      resolveDurableOutcomeOutput(
        storedByAttemptID.get(entry.data.resultAttemptID),
        entry.data.resultAttemptID,
        () => `Tool outcome Part ${entry.id}`,
      ),
    )
  }
  return outputs
}

/** A successful receipt belongs to this exact accepted invocation, even when
 * its authorization continuation has already been retired. */
export function completedToolExecutionResult(db: Database.TxOrDb, part: Message.ToolPart): {
  attemptID: string; projectID: string; completedAt: number; value: unknown
} | undefined {
  const owner = db.select({ projectID: SessionTable.project_id, request: ToolPartRequestTable.data }).from(ToolPartRequestTable)
    .innerJoin(MessageTable, eq(MessageTable.id, ToolPartRequestTable.message_id))
    .innerJoin(SessionTable, eq(SessionTable.id, MessageTable.session_id))
    .where(and(eq(ToolPartRequestTable.id, part.id), eq(MessageTable.id, part.messageID),
      eq(SessionTable.id, part.sessionID))).get()
  if (!owner || owner.request.callID !== part.callID || owner.request.tool !== part.tool) {
    throw new HostProcessingFaultError(`Tool ${part.id} has no accepted invocation owner`)
  }
  const requests = db.selectDistinct({ id: PermissionLedgerTable.request_id }).from(PermissionLedgerTable).where(and(
    eq(PermissionLedgerTable.event_type, "requested"), eq(PermissionLedgerTable.project_id, owner.projectID),
    eq(PermissionLedgerTable.session_id, part.sessionID), eq(PermissionLedgerTable.message_id, part.messageID),
    eq(PermissionLedgerTable.tool_call_id, part.callID), eq(PermissionLedgerTable.tool_name, part.tool),
  )).all()
  const completed = requests.flatMap((request) => {
    const attemptID = permissionAttemptIdentity(request.id)
    const outcome = db.select({ type: PermissionLedgerTable.event_type }).from(PermissionLedgerTable)
      .where(and(eq(PermissionLedgerTable.request_id, request.id), eq(PermissionLedgerTable.outcome_slot, attemptID))).get()
    const receipt = db.select().from(PermissionExecutionResultTable)
      .where(eq(PermissionExecutionResultTable.attempt_id, attemptID)).get()
    if (outcome?.type !== "execution_succeeded" && !receipt) return []
    if (outcome?.type !== "execution_succeeded" || !receipt) {
      throw new HostProcessingFaultError(`Tool ${part.id} Permission success/result pair is incomplete for ${attemptID}`)
    }
    return [{ attemptID, projectID: owner.projectID, completedAt: receipt.time_created, value: resultFromDurable(receipt.result) }]
  })
  if (completed.length > 1) throw new HostProcessingFaultError(`Tool ${part.id} has multiple successful Permission results`)
  return completed[0]
}
