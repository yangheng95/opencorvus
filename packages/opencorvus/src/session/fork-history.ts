import { Identifier } from "../id/id"
import { Database, eq, and, asc, desc, inArray, or, sql } from "../storage/db"
import { SessionEventTable, TodoTable } from "./session.sql"
import { Project } from "../project/project"
import { Message } from "./message"
import { MessageCopyEvidence } from "./copy-evidence"
import { requireTimelineEntityOrderKey } from "@/timeline/order"
import { copiedMcpAppMetadata, prepareInteractiveArtifactCopies } from "@/interactive-artifact/copy"
import { copyMessageInteractiveArtifactsInTransaction } from "@/interactive-artifact/persist"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { SESSION_GENOME_PIN_CONTROL_KIND, SessionEventLog } from "./event-log"
import { SessionObservationMicroCompactor } from "./observation-micro-compaction"
import { MessageStore } from "./message-store"
import { SessionRuntimeContext } from "./runtime-context"
import { SystemPrompt } from "./system"
import { FileTime } from "@/file/time"
import { Instance } from "../project/instance"
import { CompactionCoverage } from "./compaction-coverage"
import { HostProcessingFaultError } from "@/llm/host-fault"
import { type CopiedToolFacts } from "./tool-part-facts"
import { copiedToolResultBindings } from "./tool-outcome-facts"
import { ToolContextPruning } from "./tool-context-pruning"
import { sideChatIdentity } from "@/chat/side-chat-identity"
import { redactInlinePayloads } from "@/util/inline-base64"
import { Todo } from "./todo"
import { TodoStore } from "./todo-store"
import { ForkIsolationMode, SessionForkPurpose } from "./fork-lineage"
import { Info } from "./session-model"
import { latestOrchestrator } from "./session-queries"

export type ForkWriter = {
  writeMessageContent(
    db: Database.TxOrDb,
    message: Pick<Message.WithParts, "info" | "parts">,
    options: {
      publish: false
      copiedTools: ReadonlyMap<string, CopiedToolFacts>
      copiedPartTimes?: ReadonlyMap<string, number>
    },
  ): void
}

export function readInheritedPin(db: Database.TxOrDb, sessionID: string) {
  return db.select({ payload: SessionEventTable.payload }).from(SessionEventTable)
    .where(and(
      eq(SessionEventTable.session_id, sessionID),
      eq(SessionEventTable.kind, "session_control"),
      sql`json_extract(${SessionEventTable.payload}, '$.control_kind') = ${SESSION_GENOME_PIN_CONTROL_KIND}`,
    ))
    .orderBy(desc(SessionEventTable.seq)).limit(1).get()?.payload ?? null
}

export function readForkHistory(db: Database.TxOrDb, original: Info, purpose: SessionForkPurpose,
  requestedIsolation: ForkIsolationMode, input: { throughMessageID?: string; messageID?: string; settledOnly?: boolean }) {
  const side = purpose === "side-chat"
  const transcriptSession =
    side && original.kind === "root" ? (latestOrchestrator(db, original.id) ?? original) : original
  const { messages, tools } = MessageStore.forkSnapshot(db, transcriptSession.id)
  // Take context and messages from one read snapshot. Parent activity
  // while the fork is being prepared must not change the inherited window.
  const inheritPrefix =
    purpose === "fork" &&
    requestedIsolation === "shared" &&
    original.kind === "assistant" &&
    !original.parentID &&
    !sideChatIdentity(original.metadata)
  const controls: string[] = [
    SessionRuntimeContext.CALENDAR_BASELINE,
    SessionRuntimeContext.MEMORY_BASELINE,
    SessionRuntimeContext.SKILL_BASELINE_CONTROL_KIND,
    ToolContextPruning.CONTROL_KIND,
  ]
  if (inheritPrefix) controls.push(SystemPrompt.ACTIVE_PREFIX_CONTROL_KIND)
  const sourceEvents = db
    .select({
      kind: SessionEventTable.kind,
      ref_id: SessionEventTable.ref_id,
      payload: SessionEventTable.payload,
    })
    .from(SessionEventTable)
    .where(
      and(
        eq(SessionEventTable.session_id, transcriptSession.id),
        or(
          eq(SessionEventTable.kind, "compaction_checkpoint"),
          and(
            eq(SessionEventTable.kind, "session_control"),
            inArray(sql<string>`json_extract(${SessionEventTable.payload}, '$.control_kind')`, controls),
          ),
          inheritPrefix
            ? and(
                eq(SessionEventTable.kind, "assistant_turn"),
                sql`json_extract(${SessionEventTable.payload}, '$.completed_at') IS NOT NULL`,
              )
            : undefined,
        ),
      ),
    )
    .orderBy(asc(SessionEventTable.seq))
    .all()
  const todos = !side && !input.throughMessageID && !input.messageID && !input.settledOnly
    ? db
      .select()
      .from(TodoTable)
      .where(eq(TodoTable.session_id, original.id))
      .orderBy(asc(TodoTable.position))
      .all()
      .map((row) =>
        Todo.Info.parse({
          content: redactInlinePayloads(row.content),
          status: row.status,
          priority: row.priority,
        }),
      )
    : []
  return {
    inheritedPin: readInheritedPin(db, transcriptSession.id),
    transcriptSession,
    sourceEvents,
    todos,
    messages: SessionObservationMicroCompactor.projectLatchedReceipts(transcriptSession.id, messages),
    tools,
    inheritFileObservations: FileTime.prepareFork(transcriptSession),
  }
}

type Snapshot = ReturnType<typeof readForkHistory>

export function prepareForkCopies(snapshot: Snapshot, msgs: Snapshot["messages"], prepared: Info, side: boolean) {
  const idMap = new Map(msgs.map((msg) => [msg.info.id, Identifier.ascending("message")]))
  const allPartIDMap = new Map<string, string>()
  const copiedTools = new Map<string, CopiedToolFacts>()
  const copiedMessageID = (messageID: string, owner: string) => {
    const copied = idMap.get(messageID)
    if (!copied) {
      throw new HostProcessingFaultError(`${owner} references Message ${messageID} outside the copied history`)
    }
    return copied
  }
  const clones: { info: Message.Info; parts: Message.Part[]; partTimes: Map<string, number> }[] = []
  const artifactCopies: { sourceMessageID: string; messageID: string; artifacts: ReadonlyMap<string, string> }[] =
    []

  for (const msg of msgs) {
    const newID = idMap.get(msg.info.id)!
    const artifacts = prepareInteractiveArtifactCopies(
      msg.parts.flatMap((part) => (part.type === "interactive-artifact" ? [part.artifactID] : [])),
    )
    const rebind = <T extends Record<string, unknown> | null | undefined>(metadata: T) =>
      copiedMcpAppMetadata(metadata, artifacts)
    const partIDs = new Map<string, string>()
    for (const part of msg.parts) {
      const id = Identifier.ascending("part")
      partIDs.set(part.id, id)
      allPartIDMap.set(part.id, id)
      const tool = snapshot.tools.get(part.id)
      if (tool)
        copiedTools.set(
          id,
          !artifacts.size
            ? tool
            : {
                request: { ...tool.request, metadata: rebind(tool.request.metadata) },
                progress: tool.progress.map((row) => ({ ...row, metadata: rebind(row.metadata) })),
                ...(tool.failure && { failure: { ...tool.failure, metadata: rebind(tool.failure.metadata) } }),
              },
        )
    }
    if (artifacts.size) artifactCopies.push({ sourceMessageID: msg.info.id, messageID: newID, artifacts })

    const parentID =
      msg.info.role === "assistant" ? copiedMessageID(msg.info.parentID, `Message ${msg.info.id}`) : undefined
    const { orderKey: _clonedMessageOrderKey, ...messageInfo } = msg.info
    let clonedInfo = {
      ...messageInfo,
      sessionID: prepared.id,
      id: newID,
      copySources: MessageCopyEvidence.copy(msg, partIDs),
      ...(parentID && { parentID }),
      ...(msg.info.role === "assistant" && msg.info.acceptedInputMessageIDs
        ? {
            acceptedInputMessageIDs: msg.info.acceptedInputMessageIDs.map((id) =>
              copiedMessageID(id, `Message ${msg.info.id}`),
            ),
          }
        : {}),
    } as Message.Info
    if (clonedInfo.role === "user") {
      delete clonedInfo.pendingDelivery
      if (clonedInfo.extra) {
        const {
          task_root_message: _taskRootMessage,
          orchestrator_control_ingress: _orchestratorControlIngress,
          controlRequest: _controlRequest,
          ...restExtra
        } = clonedInfo.extra
        if (Object.keys(restExtra).length > 0) {
          clonedInfo.extra = restExtra
        } else {
          delete clonedInfo.extra
        }
      }
    } else if (clonedInfo.role === "assistant") {
      delete clonedInfo.activationID
      clonedInfo = AssistantDiagnostics.rebind(clonedInfo, AssistantDiagnostics.identity(clonedInfo))
    }
    const copiedPartTimes = new Map<string, number>()
    const clonedParts = msg.parts.map((part) => {
      const { orderKey: _clonedPartOrderKey, ...partInfo } = part
      const newPartID = partIDs.get(part.id)!
      if (part.orderKey) {
        copiedPartTimes.set(newPartID, requireTimelineEntityOrderKey(part.orderKey, "part", part.id).timeCreated)
      }
      const originalToolPartID = "toolPartID" in part ? part.toolPartID : undefined
      const toolPartID = originalToolPartID === undefined ? undefined : partIDs.get(originalToolPartID)
      if (originalToolPartID !== undefined && toolPartID === undefined) {
        throw new HostProcessingFaultError(`Part ${part.id} references a Tool outside its Message`)
      }
      const copiedBoundary = (messageID: string | undefined) => {
        if (messageID === undefined) return undefined
        return copiedMessageID(messageID, `Compaction Part ${part.id}`)
      }
      const completed =
        part.type === "tool" && part.state.status === "completed"
          ? { ...part.state, ...copiedToolResultBindings(part.tool, part.state, clonedInfo, idMap, undefined, artifacts) }
          : undefined
      return {
        ...partInfo,
        ...((part.type === "text" || part.type === "tool") &&
          part.metadata && { metadata: rebind(part.metadata) }),
        ...(completed && { state: { ...completed, metadata: rebind(completed.metadata) } }),
        id: newPartID,
        messageID: clonedInfo.id,
        sessionID: prepared.id,
        ...(toolPartID ? { toolPartID } : {}),
        ...(part.type === "interactive-artifact" ? { artifactID: artifacts.get(part.artifactID)! } : {}),
        ...(part.type === "compaction"
          ? { anchor_id: copiedBoundary(part.anchor_id), tail_start_id: copiedBoundary(part.tail_start_id) }
          : {}),
      } as Message.Part
    })
    clones.push({ info: clonedInfo, parts: clonedParts, partTimes: copiedPartTimes })
  }
  // The two arrays share the snapshot order. Index only forks that carry coverage.
  let positions: Map<string, number> | undefined
  for (const clone of clones) {
    for (const part of clone.parts) {
      if (part.type !== "compaction" || !part.covered_parts?.length) continue
      part.covered_parts = part.covered_parts.map((entry) => {
        const targetID = copiedMessageID(entry.messageID, `Compaction Part ${part.id}`)
        positions ??= new Map(clones.map((target, index) => [target.info.id, index]))
        const index = positions.get(targetID)!
        return CompactionCoverage.copy(entry, msgs[index], clones[index]!, allPartIDMap)
      })
    }
  }

  const historical = side ? { found: false, todos: [] } : TodoStore.extractHistoricalTodos(clones)
  return { idMap, allPartIDMap, copiedTools, clones, artifactCopies, historical }
}

export function writeForkHistory(db: Database.TxOrDb, session: Info, snapshot: Snapshot,
  copies: ReturnType<typeof prepareForkCopies>, writeMessageContent: ForkWriter["writeMessageContent"]) {
  const { idMap, allPartIDMap, copiedTools, clones, artifactCopies } = copies
  // Retain each copied window. A later fork may rewind across any of
  // these checkpoints, even when its immediate parent used the last one.
  const transcriptSessionID = snapshot.transcriptSession.id
  const { sourceEvents } = snapshot
  const sameDirectory = Project.samePath(session.directory, snapshot.transcriptSession.directory)
  const windows = new Map<string, typeof sourceEvents>()
  type SourceEvent = (typeof sourceEvents)[number]
  const prefixes = new Map<string, { window: string; event: SourceEvent }>()
  let prefix: SourceEvent | undefined
  let boundary: string | undefined = session.id
  for (const event of sourceEvents) {
    if (event.kind === "compaction_checkpoint") {
      boundary = allPartIDMap.get(event.ref_id)
      prefix = undefined
      continue
    }
    if (event.kind === "assistant_turn") {
      // A helper shares accounting but never owns the dialogue prefix.
      // Bind changes to the actual reply, not the last event in a window.
      const id = idMap.get(event.ref_id)
      if (
        id &&
        boundary &&
        prefix &&
        typeof event.payload.agent === "string" &&
        !HelperAgentRegistry.isID(event.payload.agent) &&
        event.payload.provider_id === prefix.payload.provider_id &&
        event.payload.model_id === prefix.payload.model_id
      ) {
        prefixes.set(id, { window: boundary, event: prefix })
      }
      continue
    }
    if (event.payload.control_kind === SystemPrompt.ACTIVE_PREFIX_CONTROL_KIND) {
      if (sameDirectory) prefix = event
      continue
    }
  const key = event.payload.control_kind === SessionRuntimeContext.CALENDAR_BASELINE ? session.id : boundary
    if (!key) continue
    const window = windows.get(key)
    if (window) window.push(event)
    else windows.set(key, [event])
  }

  const inheritWindow = (key: string) => {
    const copied = new Set<string>()
    const receipts = new Map<string, ToolContextPruning.Receipt>()
    const append = (refID: string, payload: Record<string, unknown>) =>
      SessionEventLog.appendInTransaction(db, {
        sessionID: session.id,
        kind: "session_control",
        refID,
        payload,
        timeCreated: session.time.created,
      })
    for (const event of windows.get(key) ?? []) {
      if (event.payload.control_kind === ToolContextPruning.CONTROL_KIND) {
        for (const [partID, receipt] of ToolContextPruning.copiedReceipts(
          event.payload.receipts,
          idMap,
          allPartIDMap,
        )) {
          receipts.set(partID, receipt)
        }
        continue
      }
      const baseline = SessionRuntimeContext.readBaseline(event)
      if (!baseline || copied.has(event.ref_id)) continue
      if (baseline.kind === SessionRuntimeContext.MEMORY_BASELINE && !sameDirectory) continue
      append(event.ref_id, event.payload)
      copied.add(event.ref_id)
    }
    if (receipts.size)
      append(`fork-micro-compaction:${transcriptSessionID}`, {
        control_kind: ToolContextPruning.CONTROL_KIND,
        inherited_from_session_id: transcriptSessionID,
        newly_masked_count: receipts.size,
        total_masked_count: receipts.size,
        receipts: Object.fromEntries(receipts),
      })
  }

  // Finish copied inputs before any assistant reference freezes them.
  // Cloned historical bundles commit atomically with the new Session row
  // (`Session.Event.Created`); do not emit per-message/per-part outbox storms.
  let window = session.id
  let lastPrefix: SourceEvent | undefined
  for (const role of ["user", "assistant"] as const) {
    for (const clone of clones) {
      if (clone.info.role !== role) continue
      const checkpoint = clone.parts.find((part) => part.type === "compaction")
      if (checkpoint) {
        inheritWindow(window)
        window = checkpoint.id
      }
      const inherited = prefixes.get(clone.info.id)
      if (inherited?.window === window && inherited.event !== lastPrefix) {
        lastPrefix = inherited.event
        SessionEventLog.appendInTransaction(db, {
          sessionID: session.id,
          kind: "session_control",
          refID: lastPrefix.ref_id,
          payload: { ...lastPrefix.payload, inherited_from_session_id: transcriptSessionID },
          timeCreated: session.time.created,
        })
      }
      writeMessageContent(db, clone, {
        publish: false,
        copiedTools,
        copiedPartTimes: clone.partTimes,
      })
    }
  }
  inheritWindow(window)
  copyMessageInteractiveArtifactsInTransaction(db, {
    projectID: Instance.project.id,
    sourceSessionID: transcriptSessionID,
    sessionID: session.id,
    messages: artifactCopies,
  })
}
