import { Slug } from "@opencorvus-ai/util/slug"
import z from "zod"
import { Identifier } from "../id/id"
import { Database, NotFoundError, eq, and, asc, inArray, or, sql } from "../storage/db"
import { SessionEventTable, TodoTable, type SessionKind } from "./session.sql"
import { Project } from "../project/project"
import { Message } from "./message"
import { MessageCopyEvidence } from "./copy-evidence"
import { requireTimelineEntityOrderKey } from "@/timeline/order"
import { copiedMcpAppMetadata, prepareInteractiveArtifactCopies } from "@/interactive-artifact/copy"
import { copyMessageInteractiveArtifactsInTransaction } from "@/interactive-artifact/persist"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { SessionEventLog } from "./event-log"
import { SessionObservationMicroCompactor } from "./observation-micro-compaction"
import { MessageStore } from "./message-store"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { SessionRuntimeContext } from "./runtime-context"
import { SystemPrompt } from "./system"
import { FileTime } from "@/file/time"
import { Instance } from "../project/instance"
import { fn } from "@opencorvus-ai/util/fn"
import { Filesystem } from "@/util/filesystem"
import { CapabilityRules } from "@/capability/rules"
import { IncompleteSessionForkError, SessionForkReplayConflictError, TaskBoundSessionForkError } from "./fork-errors"
import { CompactionCoverage } from "./compaction-coverage"
// Part-write invariant violations are deterministic Host faults: they are
// raised while the processor persists a streamed chunk, so the LLM activity
// runner must not treat them as an unknown-but-transient provider condition
// and retry an attempt whose tools have already executed.
import { HostProcessingFaultError } from "@/llm/host-fault"
import { type CopiedToolFacts } from "./tool-part-facts"
import { copiedToolResultBindings } from "./tool-outcome-facts"
import { ToolContextPruning } from "./tool-context-pruning"
import path from "node:path"
import { Global } from "@/global"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import { rollbackCreatedWorktree } from "@/worktree/rollback"
import {
  assertSessionDeletionAdmissionInTransaction,
  ProjectConversationCreationUnavailableError,
} from "./deletion-cleanup"
import { sessionDeletionEventIDInTransaction } from "./retention-read"
import { sideChatIdentity, SideChatSourceError } from "@/chat/side-chat-identity"
import { rightSidebarConversationExperience, rightSidebarConversationSelectedTaskID } from "@/chat/identity"
import { EffectiveConfig } from "@/config/effective"
import { redactInlinePayloads } from "@/util/inline-base64"
import { Todo } from "./todo"
import { TodoStore } from "./todo-store"
import {
  ForkBoundaryMode,
  ForkIsolationMode,
  SESSION_FORKED_CONTROL_KIND,
  SessionForkLineage,
  SessionForkPurpose,
  buildSessionForkLineage,
  formatSideChatTitle,
  nextForkedTitleInProject,
  resolveSessionCacheAffinityKey,
} from "./fork-lineage"
import { selectSettledHistory, historyThrough } from "./session-history-selection"
import { Info } from "./session-model"
import { getInProject, readLiveInTransaction } from "./ownership-reader"
import { latestOrchestrator } from "./session-queries"

export type PrepareNextInput = {
  /** Required. The session's role/purpose — see SessionKind in session.sql.ts.
   *  Authoritative for UI channel routing. There is NO default: every
   *  caller must state what the session is for. */
  kind: SessionKind
  id?: string
  title?: string
  parentID?: string
  directory: string
  permission?: CapabilityRules.Ruleset
  metadata?: Record<string, unknown>
}

export function createSessionFork({
  prepareNext,
  persistPreparedNextInTransaction,
  writeMessageContent,
}: {
  prepareNext(input: PrepareNextInput): Promise<Info>
  persistPreparedNextInTransaction(db: Database.TxOrDb, result: Info, signal?: AbortSignal): Info
  writeMessageContent(
    db: Database.TxOrDb,
    message: Pick<Message.WithParts, "info" | "parts">,
    options: {
      publish: false
      copiedTools: ReadonlyMap<string, CopiedToolFacts>
      copiedPartTimes?: ReadonlyMap<string, number>
    },
  ): void
}) {
  return fn(
    z.object({
      sessionID: Identifier.schema("session"),
      requestID: z.string().trim().min(1).optional(),
      messageID: Identifier.schema("message").optional(),
      throughMessageID: Identifier.schema("message").optional(),
      purpose: SessionForkPurpose.optional(),
      signal: z.instanceof(AbortSignal).optional(),
      directory: z.string().min(1).optional(),
      isolation: ForkIsolationMode.optional(),
      settledOnly: z.boolean().optional(),
      permission: Info.shape.permission,
      title: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
    async (input) => {
      if (input.messageID && input.throughMessageID) {
        throw new Error("Session.fork accepts either messageID (exclusive) or throughMessageID (inclusive), not both")
      }
      const original = await getInProject({ sessionID: input.sessionID, projectID: Instance.project.id })
      const deterministicID = input.requestID
        ? Identifier.deterministic("session", JSON.stringify(["fork", original.projectID, original.id, input.requestID]))
        : undefined
      const existingFork = (db: Database.TxOrDb) => {
        if (!deterministicID) return undefined
        try {
          return readLiveInTransaction(db, { sessionID: deterministicID, projectID: original.projectID })
        } catch (error) {
          if (!(error instanceof NotFoundError)) throw error
        }
      }
      const purpose = input.purpose ?? "fork"
      const side = purpose === "side-chat"
      const subagent = purpose === "subagent"
      const requestedIsolation = input.isolation ?? "shared"
      if (side && requestedIsolation === "worktree") {
        throw new SideChatSourceError({
          sessionID: original.id,
          reason: "worktree_unsupported",
          message: "Cannot open a side chat in an isolated worktree.",
        })
      }
      const requestedBoundaryMode: z.output<typeof ForkBoundaryMode> = input.throughMessageID
        ? "through_message"
        : input.messageID
          ? "before_message"
          : input.settledOnly === true
            ? "settled"
            : "full"
      const requestedForkPoint = input.throughMessageID ?? input.messageID
      const runFork = async () => {
      if (deterministicID) {
        const prior = Database.use((db) => {
          const live = existingFork(db)
          if (live) return { status: "live" as const, session: live }
          if (sessionDeletionEventIDInTransaction(db, deterministicID)) return { status: "deleted" as const }
          return { status: "absent" as const }
        })
        if (prior.status === "live") {
          const priorMeta = prior.session.metadata as
            | {
                fork?: {
                  isolation?: string
                  boundaryMode?: string
                  forkPointMessageID?: string
                  requestedTitle?: string
                }
                sideChat?: {
                  boundaryMode?: string
                  forkPointMessageID?: string
                }
              }
            | undefined
          const priorPurpose: SessionForkPurpose = sideChatIdentity(prior.session.metadata) ? "side-chat" : "fork"
          const priorIsolation = priorMeta?.fork?.isolation ?? "shared"
          const priorBoundarySource = priorPurpose === "side-chat" ? priorMeta?.sideChat : priorMeta?.fork
          const priorBoundaryMode = priorBoundarySource?.boundaryMode ?? "full"
          const priorForkPoint = priorBoundarySource?.forkPointMessageID
          const priorRequestedTitle = priorMeta?.fork?.requestedTitle
          const requestedTitle = purpose === "fork" ? input.title : undefined
          const titleChanged =
            priorPurpose === "fork" && purpose === "fork" && priorRequestedTitle !== requestedTitle
          const boundaryChanged =
            priorPurpose === purpose &&
            (purpose === "fork" || purpose === "side-chat") &&
            (priorBoundaryMode !== requestedBoundaryMode ||
              ((requestedBoundaryMode === "through_message" || requestedBoundaryMode === "before_message") &&
                priorForkPoint !== requestedForkPoint))
          const intentChanged =
            priorPurpose !== purpose || priorIsolation !== requestedIsolation || boundaryChanged || titleChanged
          if (intentChanged) {
            throw new SessionForkReplayConflictError({
              sessionID: original.id,
              existingSessionID: prior.session.id,
              requestID: input.requestID!,
              message: `Fork request ID ${JSON.stringify(input.requestID)} was already used with different fork intent (purpose=${priorPurpose}, isolation=${priorIsolation}).`,
            })
          }
          return prior.session
        }
        if (prior.status === "deleted") {
          throw new ProjectConversationCreationUnavailableError({
            message: "The forked session was deleted.",
            sessionID: deterministicID,
          })
        }
      }
      const { taskIDForSession } = await import("@/engine/task-session-lineage")
      input.signal?.throwIfAborted()
      const assertCopyOwnership = (source: Info) => {
        if (side) {
          const archived = source.time.archived !== undefined
          if (!archived && !sideChatIdentity(source.metadata)) return
          throw new SideChatSourceError({
            sessionID: source.id,
            reason: archived ? "archived" : "nested",
            message: `Cannot open a side chat from ${archived ? "an archived" : "a nested"} source.`,
          })
        }
        assertPublicSessionOperationAuthority(source, "session.fork")
        const taskID = taskIDForSession(source.id)
        if (taskID) {
          throw new TaskBoundSessionForkError({
            sessionID: source.id,
            taskID,
            message:
              "Task execution identity belongs to its dispatch. Use an independent side chat to copy this history.",
          })
        }
      }
      assertCopyOwnership(original)

      const snapshot = Database.transaction((db) => {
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
          "genome_pin",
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
          transcriptSession,
          sourceEvents,
          todos,
          messages: SessionObservationMicroCompactor.projectLatchedReceipts(transcriptSession.id, messages),
          tools,
          inheritFileObservations: FileTime.prepareFork(transcriptSession),
        }
      })
      let msgs = snapshot.messages
      if (side || input.settledOnly === true) {
        msgs = selectSettledHistory(msgs)
      }
      let boundaryMode: z.output<typeof ForkBoundaryMode> =
        input.settledOnly === true && !input.throughMessageID && !input.messageID ? "settled" : "full"
      let forkPointMessageID: string | undefined
      if (input.throughMessageID) {
        const targetIndex = msgs.findIndex((msg) => msg.info.id === input.throughMessageID!)
        if (targetIndex === -1) {
          throw new NotFoundError({
            message: `Message not found in session ${input.sessionID}: ${input.throughMessageID}`,
          })
        }
        const targetMsg = msgs[targetIndex]!
        if (targetMsg.info.role === "assistant" && targetMsg.info.time.completed === undefined) {
          throw new IncompleteSessionForkError({
            sessionID: input.sessionID,
            messageID: input.throughMessageID,
            message: `Assistant message ${input.throughMessageID} is incomplete. Wait for completion, abort the turn, or fork before its user message.`,
          })
        }
        msgs = historyThrough(msgs, targetIndex)
        boundaryMode = "through_message"
        forkPointMessageID = input.throughMessageID
      } else if (input.messageID) {
        const cutoff = msgs.findIndex((msg) => msg.info.id === input.messageID!)
        if (cutoff < 0) {
          throw new NotFoundError({
            message: `Message not found in session ${input.sessionID}: ${input.messageID}`,
          })
        }
        msgs = msgs.slice(0, cutoff)
        boundaryMode = "before_message"
        forkPointMessageID = input.messageID
      } else if (subagent && input.settledOnly !== true) {
        // Only the parent's own unfinished step is live. An earlier fork can
        // contain an unfinished snapshot followed by newer local work.
        const incompleteIndex = msgs.findIndex(
          (msg) =>
            msg.info.role === "assistant" &&
            msg.info.copySources === undefined &&
            msg.info.time.completed === undefined,
        )
        if (incompleteIndex >= 0) {
          forkPointMessageID = msgs[incompleteIndex]!.info.id
          msgs = msgs.slice(0, incompleteIndex)
          boundaryMode = "before_message"
        }
      }

      let createdWorktree: {
        name: string; branch: string; directory: string; occurrenceID: string; baseCommit: string
      } | undefined
      let worktreeSourceDirty: boolean | undefined
      if (requestedIsolation === "worktree" && !input.directory) {
        const { Worktree } = await import("@/worktree")
        const created = await Instance.provide({
          directory: original.directory,
          fn: async () => {
            input.signal?.throwIfAborted()
            const snapshotInfo = await Worktree.inspectSourceSnapshot(original.directory, input.signal)
            input.signal?.throwIfAborted()
            const worktree = await Worktree.create({
              name: `fork-${Slug.create()}`,
              signal: input.signal,
              includeBaseCommit: true,
            })
            if (!worktree.baseCommit) throw new Error("Fresh fork worktree has no creation commit")
            return { worktree: { ...worktree, baseCommit: worktree.baseCommit }, dirty: snapshotInfo.dirty }
          },
        })
        createdWorktree = created.worktree
        worktreeSourceDirty = created.dirty
      }

      try {
        const targetDirectory = createdWorktree
          ? Filesystem.resolve(createdWorktree.directory)
          : input.directory
            ? Filesystem.resolve(input.directory)
            : original.directory
        if (side && input.directory !== undefined && !Project.samePath(targetDirectory, original.directory)) {
          throw new Error(`Cannot open a side chat in a different directory than source session ${original.id}`)
        }
        if (!side && (input.directory !== undefined || createdWorktree !== undefined)) {
          const project = Project.get(original.projectID)
          const allowedDirectories = [
            original.directory,
            ...(project
              ? [project.worktree, ...project.sandboxes]
              : [Instance.project.worktree, ...Instance.project.sandboxes]),
          ]
          const rawDelegation =
            input.metadata && typeof input.metadata.delegation === "object" && input.metadata.delegation !== null
              ? (input.metadata.delegation as Record<string, unknown>)
              : undefined
          const isOwnedSubagentWorktree =
            rawDelegation?.worktreeIsolation === true &&
            typeof rawDelegation.worktreeDirectory === "string" &&
            Project.samePath(rawDelegation.worktreeDirectory, targetDirectory) &&
            typeof rawDelegation.baseWorktree === "string" &&
            allowedDirectories.some((candidate) => Project.samePath(candidate, rawDelegation.baseWorktree as string))
          if (
            !isOwnedSubagentWorktree &&
            !allowedDirectories.some((candidate) => Project.samePath(candidate, targetDirectory))
          ) {
            throw new Error(
              `Cannot fork session ${original.id} into directory ${targetDirectory} outside project ${original.projectID}`,
            )
          }
        }

        const overlay = !subagent ? await EffectiveConfig.overlay({ sessionID: original.id }) : undefined
        const sourceExperience = rightSidebarConversationExperience(original)
        const sourceSelectedTaskID = rightSidebarConversationSelectedTaskID(original)
        const inheritedConversation =
          purpose === "fork" && sourceExperience
            ? {
                conversation: {
                  experience: sourceExperience,
                  surface: "right-sidebar" as const,
                  ...(sourceSelectedTaskID ? { selectedTaskID: sourceSelectedTaskID } : {}),
                },
              }
            : {}

        // A standalone conversation fork (`purpose: "fork"`) and a side conversation
        // (`purpose: "side-chat"`) are independent root Sessions (`parentID: undefined`),
        // preventing parent/child transcript cross-talk, ChildSessionConfigError, and
        // cascade deletion; only delegated child subagent forks (`purpose: "subagent"`)
        // carry the execution `parentID` edge. All commit in ONE transaction.
        const prepared = await prepareNext({
          ...(deterministicID ? { id: deterministicID } : {}),
          directory: side ? original.directory : targetDirectory,
          parentID: subagent ? input.sessionID : undefined,
          kind: side ? "assistant" : original.kind,
          title: side ? formatSideChatTitle(original.title) : input.title,
          metadata: side
            ? { configOverlay: overlay ?? {} }
            : subagent
              ? {
                  ...input.metadata,
                  forkedCacheAffinityKey: resolveSessionCacheAffinityKey(original),
                }
              : {
                  ...inheritedConversation,
                  ...(overlay && Object.keys(overlay).length > 0 ? { configOverlay: overlay } : {}),
                  ...input.metadata,
                },
        })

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

        const effectiveIsolation: z.output<typeof ForkIsolationMode> =
          createdWorktree || !Project.samePath(targetDirectory, original.directory) ? "worktree" : requestedIsolation

        const forkedSession = Database.immediateTransaction((db) => {
          assertSessionDeletionAdmissionInTransaction(db, original.id)
          const source = readLiveInTransaction(db, { sessionID: original.id, projectID: original.projectID })
          assertCopyOwnership(source)
          prepared.permission =
            side || (!subagent && input.permission === undefined) ? source.permission : input.permission
          if (snapshot.transcriptSession.id !== original.id) {
            assertSessionDeletionAdmissionInTransaction(db, snapshot.transcriptSession.id)
          }
          if (!side && input.title === undefined) {
            prepared.title = nextForkedTitleInProject(db, original.projectID, original.title)
          }
          let forkLineage: SessionForkLineage | undefined
          if (side) {
            prepared.metadata = {
              ...prepared.metadata,
              sideChat: {
                sourceSessionID: original.id,
                inheritedMessageIDs: clones.map((clone) => clone.info.id),
                boundaryMode,
                ...(forkPointMessageID ? { forkPointMessageID } : {}),
              },
            }
          } else if (purpose === "fork") {
            forkLineage = buildSessionForkLineage({
              sourceSessionID: original.id,
              sourceMetadata: original.metadata,
              forkedAt: prepared.time.created,
              forkPointMessageID,
              boundaryMode,
              inheritedMessageCount: clones.length,
              isolation: effectiveIsolation,
              ...(input.requestID ? { requestID: input.requestID } : {}),
              ...(input.title !== undefined ? { requestedTitle: input.title } : {}),
              ...(createdWorktree
                ? {
                    worktreeBaseDirectory: original.directory,
                    worktreeBranch: createdWorktree.branch,
                    worktreeName: createdWorktree.name,
                    worktreeBaseCommit: createdWorktree.baseCommit,
                    ...(worktreeSourceDirty !== undefined ? { worktreeSourceDirty } : {}),
                  }
                : !Project.samePath(targetDirectory, original.directory)
                  ? { worktreeBaseDirectory: original.directory }
                  : {}),
            })
            prepared.metadata = {
              ...(prepared.metadata ?? {}),
              fork: forkLineage,
            }
          }
          const session = persistPreparedNextInTransaction(db, prepared, input.signal)

          SessionEventLog.appendInTransaction(db, {
            sessionID: session.id,
            kind: "session_control",
            refID: `fork:${original.id}`,
            payload: {
              control_kind: SESSION_FORKED_CONTROL_KIND,
              purpose,
              source_session_id: original.id,
              root_session_id: forkLineage?.rootSessionID ?? original.id,
              boundary_mode: boundaryMode,
              ...(forkPointMessageID ? { fork_point_message_id: forkPointMessageID } : {}),
              inherited_message_count: clones.length,
              isolation: effectiveIsolation,
              directory: session.directory,
              ...(forkLineage?.worktreeBaseCommit ? { worktree_base_commit: forkLineage.worktreeBaseCommit } : {}),
              ...(forkLineage?.worktreeSourceDirty !== undefined
                ? { worktree_source_dirty: forkLineage.worktreeSourceDirty }
                : {}),
            },
            timeCreated: session.time.created,
          })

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
            const key =
              event.payload.control_kind === SessionRuntimeContext.CALENDAR_BASELINE ||
              event.payload.control_kind === "genome_pin"
                ? session.id
                : boundary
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
              if (event.payload.control_kind === "genome_pin") {
                if (copied.has("genome_pin")) continue
                append(event.ref_id, event.payload)
                copied.add("genome_pin")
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

          if (!side) {
            const todosToPersist = historical.found ? historical.todos : boundaryMode === "full" ? snapshot.todos : []
            TodoStore.persistProjectionInTransaction(db, {
              sessionID: session.id,
              revision: session.time.created,
              todos: todosToPersist,
            })
          }

          return session
        })
        if (Project.samePath(forkedSession.directory, original.directory)) {
          snapshot.inheritFileObservations?.({
            sessionID: forkedSession.id,
            messageIDs: idMap,
            full: !side && boundaryMode === "full",
          })
        }
        return forkedSession
      } catch (error) {
        const committed = Database.use(existingFork)
        if (committed) return committed
        const deleted =
          deterministicID && Database.use((db) => Boolean(sessionDeletionEventIDInTransaction(db, deterministicID)))
        const mapped = deleted
          ? new ProjectConversationCreationUnavailableError({
              message: "The forked session was deleted.",
              sessionID: deterministicID,
            })
          : error
        if (!createdWorktree) throw mapped
        const { directory, occurrenceID } = createdWorktree
        return rollbackCreatedWorktree(directory, mapped, async () => {
          const { Worktree } = await import("@/worktree")
          await Instance.provide({
            directory: original.directory,
            fn: () => Worktree.remove({ directory, occurrenceID }),
          })
        })
      }
      }
      if (!deterministicID) return runFork()
      return withProcessLock(
        path.join(Global.Path.state, deterministicID),
        { realpath: false, retries: CROSS_PROCESS_LOCK_RETRY },
        runFork,
      )
    },
  )
}
