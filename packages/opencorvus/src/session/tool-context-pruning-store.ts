import { Bus } from "@/bus"
import type { Config } from "@/config/config"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { Database, eq } from "@/storage/db"
import { timelineMessageOrderKey, timelinePartOrderKey } from "@/timeline/order"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import { Message } from "./message"
import { SessionPromptOwner } from "./prompt/owner"
import { MessageTable, ToolContextPruningTable, ToolPartRequestTable } from "./session.sql"
import { ToolContextPruning } from "./tool-context-pruning"
import { projectToolPartInTransaction } from "./tool-part-facts"

/** Accept a model-facing projection decision without rewriting the Tool request or its outcome. */
export async function pruneToolContext(input: {
  sessionID: string
  sourceMessageID: string
  toolResults: Awaited<ReturnType<typeof Message.toModelProjection>>["toolResults"]
  model: Provider.Model
  config: Config.Info
  abort: AbortSignal
}): Promise<Message.ToolPart[]> {
  if (input.config.compaction?.prune === false) return []
  input.abort.throwIfAborted()
  const owner = SessionPromptOwner.current(input.sessionID)
  const process = currentRuntimeProcessOccurrence()
  if (
    !owner ||
    owner.project_id !== Instance.project.id ||
    owner.owner_pid !== process.pid ||
    owner.owner_process_instance_id !== process.processInstanceID ||
    owner.owner_occurrence_id !== process.occurrenceID
  ) {
    throw new HostProcessingFaultError(`Tool context pruning requires the current Prompt owner for ${input.sessionID}`)
  }
  const policy = ToolContextPruning.Policy.parse(ToolContextPruning.resolve(input.config.compaction?.tool_result))
  const candidates = [...input.toolResults.values()].flatMap(({ part, result }) => {
    if (part.contextPruning) return []
    const projected = ToolContextPruning.project(result.output, policy)
    if (projected.charsAfter === projected.charsBefore) return []
    return [
      {
        part,
        decision: ToolContextPruning.Decision.parse({
          version: 1,
          actor: "orchestrator",
          policy,
          providerID: input.model.providerID,
          modelID: input.model.id,
          charsBefore: projected.charsBefore,
          charsAfter: projected.charsAfter,
          timeCreated: Date.now(),
        }),
      },
    ]
  })
  if (candidates.length === 0) return []
  input.abort.throwIfAborted()
  return Database.immediateTransaction((db) => {
    input.abort.throwIfAborted()
    assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
    const current = SessionPromptOwner.currentInTransaction(db, input.sessionID)
    if (current?.generation !== owner.generation) {
      throw new HostProcessingFaultError(`Tool context pruning Prompt owner changed for ${input.sessionID}`)
    }
    const source = db.select().from(MessageTable).where(eq(MessageTable.id, input.sourceMessageID)).get()
    if (source?.session_id !== input.sessionID || source.data.role !== "user") {
      throw new HostProcessingFaultError(
        `Tool context pruning source ${input.sourceMessageID} is not this Session's input`,
      )
    }
    const accepted: Message.ToolPart[] = []
    for (const { part, decision } of candidates) {
      const request = db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, part.id)).get()
      const canonical = request ? projectToolPartInTransaction(db, request) : undefined
      if (
        !canonical ||
        canonical.sessionID !== input.sessionID ||
        canonical.messageID !== part.messageID ||
        canonical.callID !== part.callID ||
        canonical.tool !== part.tool ||
        (canonical.state.status !== "completed" && canonical.state.status !== "error")
      ) {
        throw new HostProcessingFaultError(`Tool context pruning requires an exact terminal Tool Part ${part.id}`)
      }
      if (canonical.contextPruning) continue
      db.insert(ToolContextPruningTable)
        .values({
          request_part_id: part.id,
          source_message_id: input.sourceMessageID,
          prompt_generation: owner.generation,
          data: decision,
        })
        .run()
      const updated = {
        ...projectToolPartInTransaction(db, request!)!,
        orderKey: timelinePartOrderKey({ id: request!.id, timeCreated: request!.time_created }),
      }
      const message = db.select().from(MessageTable).where(eq(MessageTable.id, request!.message_id)).get()!
      Bus.publishOwnedInTransaction(Message.Event.PartUpdated, {
        orderKey: timelineMessageOrderKey({ info: { id: message.id, time: { created: message.time_created } } }),
        part: updated,
      })
      accepted.push(updated)
    }
    return accepted
  })
}
