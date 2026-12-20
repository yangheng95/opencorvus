import { Global } from "@/global"
import { CROSS_PROCESS_LOCK_RETRY, withProcessLock } from "@/util/process-lock"
import {bindReplaySession,persistGenomePin} from "@/rsi/session-pin"
import { SkillAttribution } from "@/rsi/skill-attribution"
import { Slug } from "@opencorvus-ai/util/slug"
import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import { Decimal } from "decimal.js"
import { isDeepStrictEqual } from "node:util"
import z from "zod"
import { type LanguageModelUsage, type ProviderMetadata } from "ai"
import { Config } from "../config/config"
import { Flag } from "../flag/flag"
import { Identifier } from "../id/id"
import { Installation } from "../installation"

import { Database, NotFoundError, eq, and, asc, gte, isNull, desc, like, inArray, or, sql } from "../storage/db"
import type { SQL } from "../storage/db"
import {
  SessionTable,
  MessageTable,
  PartTable,
  ProviderActivityRequestTable,
  ProviderActivityOutcomeTable,
  ToolPartRequestTable,
  ToolPartProgressTable,
  ToolPartOutcomeTable,
  SessionEventTable,
  TodoTable,
  TodoSnapshotTable,
  SESSION_KINDS,
  type PartData,
  type SessionKind,
} from "./session.sql"
import { ProjectTable, belongsToRegisteredProject } from "../project/project.sql"
import { Project } from "../project/project"
import { sessionDirectoryFilterCondition } from "./directory-filter"
import { Log } from "../util/log"
import { Message } from "./message"
import { MessageCopyEvidence } from "./copy-evidence"
import { copiedMcpAppMetadata, prepareInteractiveArtifactCopies } from "@/interactive-artifact/copy"
import { InteractiveArtifactRecord } from "@/interactive-artifact/schema"
import {
  copyMessageInteractiveArtifactsInTransaction,
  insertInteractiveArtifactInTransaction,
  interactivePublicationID,
  settleMcpAppsInTransaction,
} from "@/interactive-artifact/persist"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { settleCompletedReply,assistantAcceptsInputSql, isSettledReplyToUserMessage } from "./completed-reply"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import {
  REPEAT_CALL_GUARD_METADATA_KEY,
  SessionEventLog,
  parseRepeatCallGuardTelemetry,
} from "./event-log"
import { SessionObservationMicroCompactor } from "./observation-micro-compaction"
import { MessageStore } from "./message-store"
import { PermissionAuthority } from "@/permission/authority"
import { assertPublicSessionOperationAuthority } from "@/mission/public-session-authority"
import { SessionEvents } from "./events"
import { SessionRuntimeContext } from "./runtime-context"
import { SystemPrompt } from "./system"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { FileTime } from "@/file/time"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { Instance } from "../project/instance"
import path from "path"
import { fn } from "@opencorvus-ai/util/fn"
import { FileDiff as SnapshotFileDiff } from "@/snapshot/types"
import { Filesystem } from "@/util/filesystem"

import type { Provider } from "@/provider/provider"
import { CapabilityRules } from "@/capability/rules"
import { iife } from "@/util/iife"
import { NamedError } from "@opencorvus-ai/util/error"
import { IncompleteSessionForkError, TaskBoundSessionForkError } from "./fork-errors"
import { Context } from "@/util/context"
import { SessionRolloutMemory } from "@/memory/rollout-summary"
import { requireTimelineEntityOrderKey, timelineMessageOrderKey, timelinePartOrderKey } from "@/timeline/order"
import * as PartStorage from "./part-storage"
import { withKeyedLock } from "@/util/lock"
import { SessionControl } from "./control"
import { CompactionHandoff } from "./compaction-handoff"
import { CompactionCoverage } from "./compaction-coverage"
import { SessionStatus as SessionStatusLifecycle } from "./status"
import { SessionPromptState } from "./prompt/state"
import {
  TaskPromptProfileImmutableError,
  requireTaskPackageRevisionBinding,
  requireTaskResolvedPackageRevision,
  taskRootOwnsPackageRevisionBinding,
} from "@/engine/task-package-revision-binding"
import { ProjectMemory } from "@/memory/project-memory"
import { ConversationHistory } from "@/memory/conversation-history"
// Part-write invariant violations are deterministic Host faults: they are
// raised while the processor persists a streamed chunk, so the LLM activity
// runner must not treat them as an unknown-but-transient provider condition
// and retry an attempt whose tools have already executed.
import { HostProcessingFaultError } from "@/llm/host-fault"
import {
  type CopiedToolFacts,
  assembleToolPart,
  equivalentToolOutcome,
  insertCopiedProgress,
  isToolRequestPartData,
  safeToolProgress,
  reconcileToolRequestFact,
  projectToolPartInTransaction,
  toolOutcomeData,
  toolRequestData,
} from "./tool-part-facts"
import {
  assertTaskRootAssistantActivationFenceInTransaction,
} from "@/engine/task-root-fact-store"
import { EngineTaskRootIngressTable, EngineTaskTable } from "@/engine/engine.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { normalizeToolResult } from "./tool-result-normalization"
import { completedToolExecutionResult, copiedToolResultBindings, toolOutcomePartIdentity } from "./tool-outcome-facts"
import { ToolContextPruning } from "./tool-context-pruning"
import { toolResultControl, toolResultDisposition, type ToolResultDisposition } from "./tool-result-control"
import { SessionPromptOwner } from "./prompt/owner"
import { settleAbandonedProviderActivity } from "./provider-activity-facts"
import { rollbackCreatedWorktree } from "@/worktree/rollback"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import { sessionDeletedInTransaction, sessionNotDeletedSql } from "./retention-read"
import { sessionAncestorIDsSql, sessionChildrenPageSql, TREE_QUERY_PAGE_SIZE } from "./tree-sql"
import { sideChatIdentity, SideChatSourceError } from "@/chat/side-chat-identity"
import { rightSidebarConversationExperience, rightSidebarConversationSelectedTaskID } from "@/chat/identity"
import { EffectiveConfig } from "@/config/effective"
import { redactInlinePayloads } from "@/util/inline-base64"
import { Todo } from "./todo"
import {
  ForkBoundaryMode,
  ForkIsolationMode,
  SESSION_FORKED_CONTROL_KIND,
  SessionForkLineage,
  SessionForkPurpose,
  buildSessionForkLineage,
  listDirectSessionForkRows,
  nextForkedTitleInProject,
  resolveSessionCacheAffinityKey,
  sessionForkLineage,
} from "./fork-lineage"

export namespace Session {
  const log = Log.create({ service: "session" })

  const parentTitlePrefix = "New session - "
  const childTitlePrefix = "Child session - "

  function createDefaultTitle(isChild = false) {
    return (isChild ? childTitlePrefix : parentTitlePrefix) + new Date().toISOString()
  }

  export function isDefaultTitle(title: string) {
    return new RegExp(
      `^(${parentTitlePrefix}|${childTitlePrefix})\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$`,
    ).test(title)
  }

  type SessionRow = typeof SessionTable.$inferSelect

  export const deletedInTransaction = sessionDeletedInTransaction

  export function fromRow(row: SessionRow): Info {
    const summary =
      row.summary_additions !== null || row.summary_deletions !== null || row.summary_files !== null
        ? {
            additions: row.summary_additions ?? 0,
            deletions: row.summary_deletions ?? 0,
            files: row.summary_files ?? 0,
          }
        : undefined
    const share = row.share_url ? { url: row.share_url } : undefined
    return {
      id: row.id,
      slug: row.slug,
      projectID: row.project_id,
      directory: row.directory,
      parentID: row.parent_id ?? undefined,
      title: row.title,
      version: row.version,
      kind: row.kind,
      metadata: row.metadata ?? undefined,
      summary,
      share,
      permission: row.permission ?? undefined,
      time: {
        created: row.time_created,
        updated: row.time_updated,
        archived: row.time_archived ?? undefined,
        pinned: row.time_pinned ?? undefined,
      },
    }
  }

  function relocatedDirectory(value: string, source: string, destination: string): string {
    if (!Filesystem.contains(source, value)) return value
    return path.join(destination, path.relative(source, value))
  }

  function relocatedMetadata(metadata: Record<string, unknown> | null, source: string, destination: string) {
    if (!metadata) return metadata
    const mission = metadata.mission
    if (!mission || typeof mission !== "object" || Array.isArray(mission)) return metadata
    const cwd = (mission as Record<string, unknown>).cwd
    if (typeof cwd !== "string" || !Filesystem.contains(source, cwd)) return metadata
    return {
      ...metadata,
      mission: {
        ...(mission as Record<string, unknown>),
        cwd: relocatedDirectory(cwd, source, destination),
      },
    }
  }

  export function relocateProject(
    input: {
      projectID: string
      sourceDirectory: string
      destinationDirectory: string
    },
    db: Database.TxOrDb,
  ) {
    const rows = db.select().from(SessionTable).where(eq(SessionTable.project_id, input.projectID)).all()
    const updatedAt = Date.now()
    for (const row of rows) {
      assertSessionDeletionAdmissionInTransaction(db, row.id)
      db.update(SessionTable)
        .set({
          directory: relocatedDirectory(row.directory, input.sourceDirectory, input.destinationDirectory),
          metadata: relocatedMetadata(row.metadata, input.sourceDirectory, input.destinationDirectory),
          time_updated: updatedAt,
        })
        .where(eq(SessionTable.id, row.id))
        .run()
    }
  }

  export type ProjectRelocationSnapshot = Array<{
    id: string
    directory: string
    metadata: Record<string, unknown> | null
    timeUpdated: number
  }>

  /** Restore exactly the session fields changed by Project relocation. The
   * current rows must still be the deterministic forward projection, so this
   * rollback never overwrites a concurrent session mutation. */
  export function restoreProjectRelocation(
    input: {
      projectID: string
      sourceDirectory: string
      destinationDirectory: string
      snapshot: ProjectRelocationSnapshot
    },
    db: Database.TxOrDb,
  ): void {
    const current = db
      .select({
        id: SessionTable.id,
        directory: SessionTable.directory,
        metadata: SessionTable.metadata,
      })
      .from(SessionTable)
      .where(eq(SessionTable.project_id, input.projectID))
      .all()
    if (current.length !== input.snapshot.length) {
      throw new Error(`Project session rollback fence rejected ${input.projectID}: session set changed`)
    }
    const byID = new Map(current.map((row) => [row.id, row]))
    for (const before of input.snapshot) {
      const row = byID.get(before.id)
      const expectedDirectory = relocatedDirectory(before.directory, input.sourceDirectory, input.destinationDirectory)
      const expectedMetadata = relocatedMetadata(before.metadata, input.sourceDirectory, input.destinationDirectory)
      if (
        !row ||
        !Project.samePath(row.directory, expectedDirectory) ||
        !isDeepStrictEqual(row.metadata, expectedMetadata)
      ) {
        throw new Error(`Project session rollback fence rejected ${input.projectID}: session ${before.id} changed`)
      }
    }
    for (const before of input.snapshot) {
      assertSessionDeletionAdmissionInTransaction(db, before.id)
      db.update(SessionTable)
        .set({ directory: before.directory, metadata: before.metadata, time_updated: before.timeUpdated })
        .where(and(eq(SessionTable.id, before.id), eq(SessionTable.project_id, input.projectID)))
        .run()
    }
  }

  export function toRow(info: Info) {
    return {
      id: info.id,
      project_id: info.projectID,
      parent_id: info.parentID,
      slug: info.slug,
      directory: info.directory,
      title: info.title,
      version: info.version,
      kind: info.kind,
      metadata: info.metadata ?? null,
      share_url: info.share?.url,
      summary_additions: info.summary?.additions,
      summary_deletions: info.summary?.deletions,
      summary_files: info.summary?.files,
      permission: info.permission,
      time_created: info.time.created,
      time_updated: info.time.updated,
      time_archived: info.time.archived,
      time_pinned: info.time.pinned,
    }
  }

  export const ForkLineage = SessionForkLineage
  export type ForkLineage = SessionForkLineage
  export const forkLineage = sessionForkLineage
  export const cacheAffinityKey = resolveSessionCacheAffinityKey

  function closeSettledHelperDependencies(
    msgs: readonly Message.WithParts[],
    selectedIDs: Set<string>,
  ): Message.WithParts[] {
    // A checkpoint can be created after the owner Message that later completes.
    // Keep its original representation only when all local dependencies are already completed history.
    for (const message of msgs) {
      if (
        selectedIDs.has(message.info.id) ||
        message.info.role !== "assistant" ||
        !HelperAgentRegistry.isID(message.info.agent) ||
        message.info.time.completed === undefined
      )
        continue
      const markers = message.parts.filter((part): part is Message.CompactionPart => part.type === "compaction")
      const settled =
        message.info.summary === true
          ? CompactionHandoff.isValidSummaryMessage(message.info) && markers.length > 0
          : isSettledReplyToUserMessage(message, message.info.parentID)
      if (!settled) continue
      const dependencies = [
        message.info.parentID,
        ...Message.acceptedInputMessageIDs(message.info),
        ...markers.flatMap((marker) =>
          [
            marker.anchor_id,
            marker.tail_start_id,
            ...(marker.covered_parts ?? []).map((entry) => entry.messageID),
          ].filter((id): id is string => id !== undefined),
        ),
      ]
      if (dependencies.every((id) => selectedIDs.has(id))) selectedIDs.add(message.info.id)
    }
    return msgs.filter((message) => selectedIDs.has(message.info.id))
  }

  function selectSettledHistory(msgs: readonly Message.WithParts[]): Message.WithParts[] {
    // A live turn may contain unresolved Tool calls. Fork only through a
    // completed assistant response, keeping whole real turns as context.
    const lastComplete = msgs.findLastIndex(
      (message) =>
        message.info.role === "assistant" &&
        !HelperAgentRegistry.isID(message.info.agent) &&
        isSettledReplyToUserMessage(message, message.info.parentID),
    )
    return historyThrough(msgs, lastComplete)
  }

  function historyThrough(msgs: readonly Message.WithParts[], end: number) {
    const acceptedInputs = new Set(
      msgs.slice(0, end + 1).flatMap((msg) =>
        msg.info.role === "assistant" ? Message.acceptedInputMessageIDs(msg.info) : [],
      ),
    )
    // A steering input can be created after the assistant Message starts
    // and still belong to its completed reply. Preserve that exact accepted
    // batch, rather than cutting it off at the assistant's creation order.
    const completedHistory = msgs.filter(
      (msg, index) => index <= end || (msg.info.role === "user" && acceptedInputs.has(msg.info.id)),
    )
    return closeSettledHelperDependencies(
      msgs,
      new Set(completedHistory.map((message) => message.info.id)),
    )
  }

  export const Info = z
    .object({
      id: Identifier.schema("session"),
      slug: z.string(),
      projectID: z.string(),
      directory: z.string(),
      parentID: Identifier.schema("session").optional(),
      summary: z
        .object({
          additions: z.number(),
          deletions: z.number(),
          files: z.number(),
        })
        .optional(),
      share: z
        .object({
          url: z.string(),
        })
        .optional(),
      title: z.string(),
      version: z.string(),
      /** Session's role/purpose, fixed at creation. Authoritative source of
       *  "what is this session for"; UI channel routing reads this column
       *  directly. See SessionKind in session.sql.ts. */
      kind: z.enum(SESSION_KINDS),
      /** Free-form per-session state. */
      metadata: z.record(z.string(), z.any()).optional(),
      time: z.object({
        created: z.number(),
        updated: z.number(),
        archived: z.number().optional(),
        pinned: z.number().optional(),
      }),
      permission: CapabilityRules.Ruleset.optional(),
    })
    .meta({
      ref: "Session",
    })
  export type Info = z.output<typeof Info>

  export const ProjectInfo = z
    .object({
      id: z.string(),
      name: z.string().optional(),
      worktree: z.string(),
    })
    .meta({
      ref: "ProjectSummary",
    })
  export type ProjectInfo = z.output<typeof ProjectInfo>

  export const GlobalInfo = Info.extend({
    project: ProjectInfo.nullable(),
  }).meta({
    ref: "GlobalSession",
  })
  export type GlobalInfo = z.output<typeof GlobalInfo>

  export const Event = {
    Created: BusEvent.define(
      "session.created",
      z.object({
        info: Info,
      }),
    ),
    Updated: BusEvent.define(
      "session.updated",
      z.object({
        info: Info,
        titleChanged: z.literal(true).optional(),
        archiveUpdated: z.literal(true).optional(),
      }),
      undefined,
      () => ({ rebuildable: true }),
    ),
    Deleted: BusEvent.define(
      "session.deleted",
      z.object({
        info: Info,
      }),
    ),
    Diff: BusEvent.define(
      "session.diff",
      z.object({
        sessionID: z.string(),
        diff: SnapshotFileDiff.array(),
      }),
    ),
    ConfigChanged: BusEvent.define(
      "config.changed",
      z.object({
        sessionID: z.string(),
      }),
    ),
    Error: SessionEvents.Error,
  }

  export async function provisionWorktree({ requestID, title }: { requestID: string; title?: string }) {
    const projectID = Instance.project.id
    const id = Identifier.deterministic("session", JSON.stringify(["worktree", projectID, requestID]))
    const existing = (db: Database.TxOrDb) => {
      try {
        return readLiveInTransaction(db, { sessionID: id, projectID })
      } catch (error) {
        if (!(error instanceof NotFoundError)) throw error
      }
    }
    // Own both steps across processes. An interrupted first step is resumed
    // through worktree readiness. The Session itself is the durable receipt.
    return withProcessLock(path.join(Global.Path.state, id), {
      realpath: false, retries: CROSS_PROCESS_LOCK_RETRY,
    }, async () => {
      const prior = Database.use(existing)
      if (prior) return prior
      const { Worktree } = await import("@/worktree")
      const tree = await Worktree.create({ name: id, reuseIfValid: true })
      Worktree.assertReady(tree)
      const { directory, occurrenceID } = tree
      try {
        return await createNext({
          id, directory, title, kind: "assistant",
          metadata: { provision: { requestID, occurrenceID } },
        }, existing)
      } catch (error) {
        const committed = Database.use(existing)
        if (committed) return committed
        return rollbackCreatedWorktree(directory, error, () => Worktree.remove({ directory, occurrenceID }))
      }
    })
  }

  export const create = fn(
    z.object({
      kind: Info.shape.kind,
      parentID: Identifier.schema("session").optional(),
      title: z.string().optional(),
      permission: Info.shape.permission,
      metadata: Info.shape.metadata,
    }),
    async (input) => {
      return createNext({
        kind: input.kind,
        parentID: input.parentID,
        directory: Instance.directory,
        title: input.title,
        permission: input.permission,
        metadata: input.metadata,
      })
    },
  )

  export const fork = fn(
    z.object({
      sessionID: Identifier.schema("session"),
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
      const purpose = input.purpose ?? "fork"
      const side = purpose === "side-chat"
      const subagent = purpose === "subagent"
      const requestedIsolation = input.isolation ?? "shared"
      if (side && requestedIsolation === "worktree") {
        throw new Error("Cannot open a side chat in an isolated worktree")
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
            message: "Task execution identity belongs to its dispatch. Use an independent side chat to copy this history.",
          })
        }
      }
      assertCopyOwnership(original)

      const snapshot = Database.transaction((db) => {
        const transcriptSession = side && original.kind === "root"
          ? latestOrchestrator(db, original.id) ?? original
          : original
        const { messages, tools } = MessageStore.forkSnapshot(db, transcriptSession.id)
        // Take context and messages from one read snapshot. Parent activity
        // while the fork is being prepared must not change the inherited window.
        const inheritPrefix = purpose === "fork" && requestedIsolation === "shared" &&
          original.kind === "assistant" && !original.parentID && !sideChatIdentity(original.metadata)
        const controls: string[] = [
          SessionRuntimeContext.CALENDAR_BASELINE, SessionRuntimeContext.MEMORY_BASELINE,
          SessionRuntimeContext.SKILL_BASELINE_CONTROL_KIND, ToolContextPruning.CONTROL_KIND,
          "genome_pin",
        ]
        if (inheritPrefix) controls.push(SystemPrompt.ACTIVE_PREFIX_CONTROL_KIND)
        const sourceEvents = db.select({
          kind: SessionEventTable.kind, ref_id: SessionEventTable.ref_id, payload: SessionEventTable.payload,
        }).from(SessionEventTable).where(and(
          eq(SessionEventTable.session_id, transcriptSession.id),
          or(
            eq(SessionEventTable.kind, "compaction_checkpoint"),
            and(eq(SessionEventTable.kind, "session_control"), inArray(
              sql<string>`json_extract(${SessionEventTable.payload}, '$.control_kind')`, controls,
            )),
            inheritPrefix ? and(
              eq(SessionEventTable.kind, "assistant_turn"),
              sql`json_extract(${SessionEventTable.payload}, '$.completed_at') IS NOT NULL`,
            ) : undefined,
          ),
        )).orderBy(asc(SessionEventTable.seq)).all()
        return {
          transcriptSession,
          sourceEvents,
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
            msg.info.role === "assistant" && msg.info.copySources === undefined && msg.info.time.completed === undefined,
        )
        if (incompleteIndex >= 0) {
          forkPointMessageID = msgs[incompleteIndex]!.info.id
          msgs = msgs.slice(0, incompleteIndex)
          boundaryMode = "before_message"
        }
      }

      let createdWorktree: { name: string; branch: string; directory: string; occurrenceID: string } | undefined
      if (requestedIsolation === "worktree" && !input.directory) {
        const { Worktree } = await import("@/worktree")
        createdWorktree = await Instance.provide({
          directory: original.directory,
          fn: () => {
            input.signal?.throwIfAborted()
            return Worktree.create({ name: `fork-${Slug.create()}` })
          },
        })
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
            ...(project ? [project.worktree, ...project.sandboxes] : [Instance.project.worktree, ...Instance.project.sandboxes]),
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
          if (!isOwnedSubagentWorktree && !allowedDirectories.some((candidate) => Project.samePath(candidate, targetDirectory))) {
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
          directory: side ? original.directory : targetDirectory,
          parentID: subagent ? input.sessionID : undefined,
          kind: side ? "assistant" : original.kind,
          title: side ? `Side chat · ${original.title}` : input.title,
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
        const clones: { info: Message.Info; parts: Message.Part[] }[] = []
        const artifactCopies: { sourceMessageID: string; messageID: string; artifacts: ReadonlyMap<string, string> }[] = []

        for (const msg of msgs) {
          const newID = idMap.get(msg.info.id)!
          const artifacts = prepareInteractiveArtifactCopies(msg.parts.flatMap(part =>
            part.type === "interactive-artifact" ? [part.artifactID] : []))
          const rebind = <T extends Record<string, unknown> | null | undefined>(metadata: T) =>
            copiedMcpAppMetadata(metadata, artifacts)
          const partIDs = new Map<string, string>()
          for (const part of msg.parts) {
            const id = Identifier.ascending("part")
            partIDs.set(part.id, id)
            allPartIDMap.set(part.id, id)
            const tool = snapshot.tools.get(part.id)
            if (tool) copiedTools.set(id, !artifacts.size ? tool : {
              request: { ...tool.request, metadata: rebind(tool.request.metadata) },
              progress: tool.progress.map(row => ({ ...row, metadata: rebind(row.metadata) })),
              ...(tool.failure && { failure: { ...tool.failure, metadata: rebind(tool.failure.metadata) } }),
            })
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
          const clonedParts = msg.parts.map((part) => {
            const { orderKey: _clonedPartOrderKey, ...partInfo } = part
            const originalToolPartID = "toolPartID" in part ? part.toolPartID : undefined
            const toolPartID = originalToolPartID === undefined ? undefined : partIDs.get(originalToolPartID)
            if (originalToolPartID !== undefined && toolPartID === undefined) {
              throw new HostProcessingFaultError(`Part ${part.id} references a Tool outside its Message`)
            }
            const copiedBoundary = (messageID: string | undefined) => {
              if (messageID === undefined) return undefined
              return copiedMessageID(messageID, `Compaction Part ${part.id}`)
            }
            const completed = part.type === "tool" && part.state.status === "completed"
              ? { ...part.state, ...copiedToolResultBindings(part.tool, part.state, clonedInfo, idMap) }
              : undefined
            return {
              ...partInfo,
              ...((part.type === "text" || part.type === "tool") && part.metadata && { metadata: rebind(part.metadata) }),
              ...(completed && { state: { ...completed, metadata: rebind(completed.metadata) } }),
              id: partIDs.get(part.id)!,
              messageID: clonedInfo.id,
              sessionID: prepared.id,
              ...(toolPartID ? { toolPartID } : {}),
              ...(part.type === "interactive-artifact" ? { artifactID: artifacts.get(part.artifactID)! } : {}),
              ...(part.type === "compaction"
                ? { anchor_id: copiedBoundary(part.anchor_id), tail_start_id: copiedBoundary(part.tail_start_id) }
                : {}),
            } as Message.Part
          })
          clones.push({ info: clonedInfo, parts: clonedParts })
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

        let historicalTodos: Todo.Info[] | undefined
        let foundHistoricalTodoTool = false
        if (!side) {
          for (let mi = clones.length - 1; mi >= 0 && !foundHistoricalTodoTool; mi -= 1) {
            const parts = clones[mi]!.parts
            for (let pi = parts.length - 1; pi >= 0; pi -= 1) {
              const part = parts[pi]!
              if (part.type === "tool" && part.tool === "todo" && part.state.status === "completed") {
                const rawTodos = part.state.metadata?.todos
                if (Array.isArray(rawTodos)) {
                  const parsedTodos = z.array(Todo.Info).safeParse(rawTodos)
                  if (parsedTodos.success) {
                    historicalTodos = parsedTodos.data.map((todo) => ({
                      content: redactInlinePayloads(todo.content),
                      status: todo.status,
                      priority: todo.priority,
                    }))
                    foundHistoricalTodoTool = true
                    break
                  }
                }
              }
            }
          }
        }

        const effectiveIsolation: z.output<typeof ForkIsolationMode> =
          createdWorktree || !Project.samePath(targetDirectory, original.directory) ? "worktree" : requestedIsolation

        const forkedSession = Database.immediateTransaction((db) => {
          assertSessionDeletionAdmissionInTransaction(db, original.id)
          const source = readLiveInTransaction(db, { sessionID: original.id, projectID: original.projectID })
          assertCopyOwnership(source)
          prepared.permission = side || (!subagent && input.permission === undefined) ? source.permission : input.permission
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
              sideChat: { sourceSessionID: original.id, inheritedMessageIDs: clones.map((clone) => clone.info.id) },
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
              ...(createdWorktree
                ? {
                    worktreeBaseDirectory: original.directory,
                    worktreeBranch: createdWorktree.branch,
                    worktreeName: createdWorktree.name,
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
              if (id && boundary && prefix && typeof event.payload.agent === "string" &&
                !HelperAgentRegistry.isID(event.payload.agent) &&
                event.payload.provider_id === prefix.payload.provider_id &&
                event.payload.model_id === prefix.payload.model_id) {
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
                sessionID: session.id, kind: "session_control", refID, payload, timeCreated: session.time.created,
              })
            for (const event of windows.get(key) ?? []) {
              if (event.payload.control_kind === ToolContextPruning.CONTROL_KIND) {
                for (const [partID, receipt] of ToolContextPruning.copiedReceipts(event.payload.receipts, idMap, allPartIDMap)) {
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
            if (receipts.size) append(`fork-micro-compaction:${transcriptSessionID}`, {
              control_kind: ToolContextPruning.CONTROL_KIND,
              inherited_from_session_id: transcriptSessionID,
              newly_masked_count: receipts.size, total_masked_count: receipts.size,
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
              const checkpoint = clone.parts.find(part => part.type === "compaction")
              if (checkpoint) {
                inheritWindow(window)
                window = checkpoint.id
              }
              const inherited = prefixes.get(clone.info.id)
              if (inherited?.window === window && inherited.event !== lastPrefix) {
                lastPrefix = inherited.event
                SessionEventLog.appendInTransaction(db, {
                  sessionID: session.id, kind: "session_control", refID: lastPrefix.ref_id,
                  payload: { ...lastPrefix.payload, inherited_from_session_id: transcriptSessionID },
                  timeCreated: session.time.created,
                })
              }
              writeMessageContent(db, clone, { publish: false, copiedTools })
            }
          }
          inheritWindow(window)
          copyMessageInteractiveArtifactsInTransaction(db, {
            projectID: Instance.project.id, sourceSessionID: transcriptSessionID,
            sessionID: session.id, messages: artifactCopies,
          })

          if (!side) {
            const todosToPersist = foundHistoricalTodoTool
              ? (historicalTodos ?? [])
              : boundaryMode === "full"
                ? db
                    .select()
                    .from(TodoTable)
                    .where(eq(TodoTable.session_id, original.id))
                    .orderBy(asc(TodoTable.position))
                    .all()
                    .map((row) => ({
                      content: redactInlinePayloads(row.content),
                      status: row.status,
                      priority: row.priority,
                    }))
                : []
            if (todosToPersist.length > 0) {
              db.insert(TodoSnapshotTable)
                .values({ session_id: session.id, revision: session.time.created })
                .onConflictDoUpdate({
                  target: TodoSnapshotTable.session_id,
                  set: { revision: session.time.created },
                })
                .run()
              db.insert(TodoTable)
                .values(
                  todosToPersist.map((todo, position) => ({
                    session_id: session.id,
                    content: todo.content,
                    status: todo.status,
                    priority: todo.priority,
                    position,
                  })),
                )
                .run()
            }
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
        if (!createdWorktree) throw error
        const { directory, occurrenceID } = createdWorktree
        return rollbackCreatedWorktree(directory, error, async () => {
          const { Worktree } = await import("@/worktree")
          await Instance.provide({ directory: original.directory, fn: () => Worktree.remove({ directory, occurrenceID }) })
        })
      }
    },
  )

  export function touchInTransaction(db: Database.TxOrDb, sessionID: string) {
    Database.requireActiveTransaction("Session.touchInTransaction")
    assertSessionDeletionAdmissionInTransaction(db, sessionID)
    const row = db
      .update(SessionTable)
      .set({ time_updated: Date.now() })
      .where(eq(SessionTable.id, sessionID))
      .returning()
      .get()
    if (!row) throw new NotFoundError({ message: `Session not found: ${sessionID}` })
    Bus.publishOwnedInTransaction(Event.Updated, { info: fromRow(row) })
  }

  export const touch = fn(Identifier.schema("session"), async (sessionID) =>
    Database.immediateTransaction(db => touchInTransaction(db, sessionID)),
  )

  type PrepareNextInput = {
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

  function normalizeMetadataOverlay(metadata: Info["metadata"]) {
    if (metadata?.configOverlay === undefined) return metadata
    return { ...metadata, configOverlay: Config.applyOverlayPatch({}, Config.Overlay.parse(metadata.configOverlay)) }
  }

  function preparedNextInfo(input: PrepareNextInput): Info {
    return {
      id: Identifier.descending("session", input.id),
      slug: Slug.create(),
      version: Installation.VERSION,
      projectID: Instance.project.id,
      directory: input.directory,
      parentID: input.parentID,
      title: input.title ?? createDefaultTitle(!!input.parentID),
      kind: input.kind,
      metadata: normalizeMetadataOverlay(input.metadata),
      permission: input.permission,
      time: {
        created: Date.now(),
        updated: Date.now(),
      },
    }
  }

  /** Prepare a root Session synchronously for an enclosing domain identity
   * transaction. Child creation must use `prepareNext` so lineage admission
   * is checked before persistence. */
  export function prepareRootNext(input: Omit<PrepareNextInput, "parentID"> & { parentID?: never }): Info {
    return preparedNextInfo(input)
  }

  const MAX_PARENT_HOPS = 64

  function assertParentHops(sessionID: string, hops: number) {
    if (hops > MAX_PARENT_HOPS) throw new Error(`Session parent chain for ${sessionID} exceeds ${MAX_PARENT_HOPS} hops`)
  }

  export async function prepareNext(input: PrepareNextInput) {
    const prepared = preparedNextInfo(input)
    if (input.parentID) {
      const sessionID = input.parentID
      const lineage = Database.use(db => lineageInProjectInTransaction(db, { sessionID, projectID: Instance.project.id }))
      assertParentHops(prepared.id, lineage.length)
      const { SessionPromptState } = await import("./prompt/state")
      SessionPromptState.assertSessionCreationAllowed(lineage.map((session) => session.id))
    }
    return prepared
  }

  /** Persist one exact prepared Session in the caller's active transaction.
   * This is the sole physical insert/event authority; domain find-or-create
   * operations may reserve a writer and call it without opening a second
   * transaction around their identity read. */
  export function persistPreparedNextInTransaction(db: Database.TxOrDb, result: Info, signal?: AbortSignal): Info {
    // Preparation can yield during lineage checks or while creating an isolated worktree.
    signal?.throwIfAborted()
    Project.assertDirectoryOwnerAdmissionOpen(db, result.projectID, result.directory)
    assertSessionDeletionAdmissionInTransaction(db, result.id)
    if (result.parentID) assertSessionDeletionAdmissionInTransaction(db, result.parentID)
    const replayPin=bindReplaySession(db,result)
    db.insert(SessionTable).values(toRow(result)).run()
    if(replayPin) persistGenomePin(db,result.id,replayPin)
    else if (result.parentID) {
      const inherited = db.select({ payload: SessionEventTable.payload }).from(SessionEventTable)
        .where(and(
          eq(SessionEventTable.session_id, result.parentID),
          eq(SessionEventTable.kind, "session_control"),
          sql`json_extract(${SessionEventTable.payload},'$.control_kind')='genome_pin'`,
        ))
        .orderBy(desc(SessionEventTable.seq)).limit(1).get()
      if (inherited) SessionEventLog.appendInTransaction(db, {
        sessionID: result.id, kind: "session_control", refID: "genome-pin:" + result.id, payload: inherited.payload,
      })
    }
    log.info("created", result)
    Bus.publishOwnedInTransaction(Event.Created, { info: result })
    Bus.publishOwnedInTransaction(Event.Updated, { info: result })
    return result
  }

  /** Persist one exact prepared Session in its own transaction. */
  export function persistPreparedNext(result: Info): Info {
    return Database.immediateTransaction((db) => persistPreparedNextInTransaction(db, result))
  }

  export async function createNext(
    input: PrepareNextInput & { signal?: AbortSignal },
    existing?: (db: Database.TxOrDb) => Info | undefined,
  ) {
    input.signal?.throwIfAborted()
    const prepared = await prepareNext(input)
    const created = Database.immediateTransaction(db =>
      existing?.(db) ?? persistPreparedNextInTransaction(db, prepared, input.signal),
    )
    if (created !== prepared) return created
    void dispatchLifecycleHook({
      name: "session.start",
      projectDir: created.directory,
      input: { sessionID: created.id },
      output: {},
    }).catch(() => undefined)
    return created
  }

  const SessionProjectInput = z.object({
    sessionID: Identifier.schema("session"),
    projectID: z.string().min(1),
  })

  function liveLineage(db: Database.TxOrDb, sessionID: string, projectID?: string): Info[] {
    const rows = db.select().from(SessionTable).where(and(
      sql`${SessionTable.id} IN (${sessionAncestorIDsSql(sessionID, MAX_PARENT_HOPS + 1)})`,
      sessionNotDeletedSql(SessionTable.id),
    )).all()
    const byID = new Map(rows.map(row => [row.id, row]))
    const owner = projectID ?? byID.get(sessionID)?.project_id
    const lineage: Info[] = []
    let current = sessionID
    for (;;) {
      assertParentHops(sessionID, lineage.length)
      const row = byID.get(current)
      if (!row || row.project_id !== owner) throw new NotFoundError({ message: `Session not found: ${current}` })
      lineage.push(fromRow(row))
      if (!row.parent_id) return lineage
      current = row.parent_id
    }
  }

  export function lineageInProjectInTransaction(db: Database.TxOrDb, input: z.output<typeof SessionProjectInput>) {
    return liveLineage(db, input.sessionID, input.projectID)
  }

  export const getRoot = fn(Identifier.schema("session"), async (sessionID) =>
    Database.use(db => liveLineage(db, sessionID).at(-1)!),
  )

  export function readLiveInTransaction(db: Database.TxOrDb, input: { sessionID: string; projectID?: string }): Info {
    const { sessionID, projectID } = input
    const row = db.select().from(SessionTable).where(and(
      eq(SessionTable.id, sessionID),
      projectID === undefined ? undefined : eq(SessionTable.project_id, projectID),
      sessionNotDeletedSql(SessionTable.id),
    )).get()
    if (!row) throw new NotFoundError({ message: `Session not found: ${sessionID}` })
    return fromRow(row)
  }

  export const getInProject = fn(SessionProjectInput, async (input) =>
    Database.use((db) => readLiveInTransaction(db, input)),
  )

  export const assertLineageInProject = fn(SessionProjectInput, async (input) =>
    Database.use(db => lineageInProjectInTransaction(db, input)[0]!),
  )

  export const get = fn(Identifier.schema("session"), async (sessionID) =>
    Database.use((db) => readLiveInTransaction(db, { sessionID })),
  )

  export function setTitleInTransaction(input: { sessionID: string; title: string; expectedTitle?: string }) {
    Database.requireActiveTransaction("Session.setTitleInTransaction")
    return Database.use((db) => {
      assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
      const current = db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
      if (!current) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
      if (input.expectedTitle !== undefined && current.title !== input.expectedTitle) return fromRow(current)
      const row = db
        .update(SessionTable)
        .set({ title: input.title, time_updated: Date.now() })
        .where(eq(SessionTable.id, input.sessionID))
        .returning()
        .get()!
      const info = fromRow(row)
      Bus.publishOwnedInTransaction(Event.Updated, {
        info,
        ...(current.title !== row.title ? { titleChanged: true } : {}),
      })
      return info
    })
  }

  export const setTitle = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      title: z.string(),
      expectedTitle: z.string().optional(),
    }),
    async (input) => {
      return Database.immediateTransaction(() => setTitleInTransaction(input))
    },
  )

  /**
   * A session config overlay (model / prompt / temperature) is owned by the
   * ROOT session only (task root or standalone root) — R5.1 item 2. Child
   * execution sessions run normally but never own a config overlay; they
   * inherit the task-root overlay at resolution time (R5.1 item 5). The
   * settings UI must target the root session, so both GET and PATCH of the
   * session config reject a child session here (single guard, rule 8).
   */
  export const SecurityTransitionConflict = NamedError.create(
    "SessionSecurityTransitionConflict",
    z.object({ message: z.string(), sessionID: z.string() }),
  )

  export const ChildSessionConfigError = NamedError.create(
    "ChildSessionConfigError",
    z.object({
      sessionID: z.string(),
      parentID: z.string(),
      message: z.string(),
    }),
  )

  export function assertConfigurableRoot(session: Info): void {
    if (session.parentID) {
      throw new ChildSessionConfigError({
        sessionID: session.id,
        parentID: session.parentID,
        message:
          `Session ${session.id} is a child session (parent ${session.parentID}); ` +
          `it does not own a config overlay. Target its root session for model/prompt settings.`,
      })
    }
  }

  /**
   * Merge `patch` into `session.metadata`, preserving keys not listed in patch.
   * Atomic at row-level (single UPDATE under transaction). Caller-side merges
   * race with concurrent writers; collapse all metadata writes for one session
   * through the same code path to avoid lost updates.
   */
  const MetadataPatchInput = z.object({
    sessionID: Identifier.schema("session"),
    patch: z.record(z.string(), z.any()),
  })

  export function mergeMetadataInTransaction(
    db: Database.TxOrDb,
    input: z.output<typeof MetadataPatchInput> | { sessionID: string; patch: (current: Info) => Record<string, unknown> },
  ): Info {
    Database.requireActiveTransaction("Session.mergeMetadataInTransaction")
    assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
    const row = db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
    if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
    const patch = typeof input.patch === "function" ? input.patch(fromRow(row)) : input.patch
    const next = { ...row.metadata, ...normalizeMetadataOverlay(patch) }
    const updated = db
      .update(SessionTable)
      .set({ metadata: next })
      .where(eq(SessionTable.id, input.sessionID))
      .returning()
      .get()!
    const info = fromRow(updated)
    Bus.publishOwnedInTransaction(Event.Updated, { info })
    return info
  }

  export const mergeMetadata = fn(MetadataPatchInput, async (input) =>
    Database.immediateTransaction((db) => mergeMetadataInTransaction(db, input)),
  )

  const MergeConfigOverlayInput = z.object({
    sessionID: Identifier.schema("session"),
    patch: z.lazy(() => Config.Overlay),
  })

  const configOverlayLocks = new Map<string, Promise<unknown>>()

  type ValidateOverlay = (base: Config.Info, effective: Config.Info, overlay: Config.Overlay) => Promise<void>

  type PreparedConfigOverlayMerge = {
    readonly effective: Config.Info
    commitInTransaction(db: Database.TxOrDb): Info
  }

  /**
   * Validate an overlay merge and hand back its synchronous commit, so a
   * caller can bind the overlay write into ITS OWN transaction — the
   * task-message acceptance commits the overlay together with the Message,
   * ingress, attachments and reopen epoch. The commit re-checks the stored
   * overlay inside the transaction, so a prepared merge that lost a race
   * fails the caller's whole transaction instead of committing a stale view.
   */
  export async function prepareConfigOverlayMergeInProject(input: {
    sessionID: string
    projectID: string
    patch: Config.Overlay | ((current: Readonly<Config.Overlay>) => Config.Overlay)
    validate?: ValidateOverlay
  }): Promise<PreparedConfigOverlayMerge> {
        const initialSession = Database.use((db) => readLiveInTransaction(db, input))
        assertConfigurableRoot(initialSession)
        const current = Config.parseStoredOverlay(initialSession.metadata?.configOverlay)
        const owningProject = Project.get(input.projectID)
        if (!owningProject) throw new NotFoundError({ message: `Project not found: ${input.projectID}` })
        const capabilityProjectDirectory = owningProject.worktree
        const baseConfig = await Instance.provideProjectIdentity({
          directory: capabilityProjectDirectory,
          fn: () => Config.get(),
        })
        const patch = typeof input.patch === "function" ? input.patch(current) : input.patch
        const { nextOverlay, effective } = Config.previewOverlayUpdate(baseConfig, current, patch)
        if (input.validate) await input.validate(baseConfig, effective, nextOverlay)
        const currentProfileID = current.prompt_profile?.active ?? baseConfig.prompt_profile.active
        const nextProfileID = effective.prompt_profile.active
        const engineSql = await import("@/engine/engine.sql")
        const initialTask = Database.use((db) =>
          db
            .select({ id: engineSql.EngineTaskTable.id })
            .from(engineSql.EngineTaskTable)
            .where(
              and(
                eq(engineSql.EngineTaskTable.session_id, input.sessionID),
                eq(engineSql.EngineTaskTable.project_id, input.projectID),
              ),
            )
            .get(),
        )
        const assertPinnedTaskProfile = (taskID: string, db?: Database.TxOrDb) => {
          const pinnedPackageRevision = requireTaskPackageRevisionBinding(taskID, db)
          if (nextProfileID === pinnedPackageRevision.id) return
          throw new TaskPromptProfileImmutableError({
            message: `Task ${taskID} is permanently bound to expert squad ${pinnedPackageRevision.id}`,
            taskID,
            pinnedPackageRevision,
            requestedProfileID: nextProfileID,
          })
        }
        if (initialTask) assertPinnedTaskProfile(initialTask.id)
        if (patch.skill_mounts !== undefined || currentProfileID !== nextProfileID) {
          const { PromptProfileResolver } = await import("@/expert-squad/prompt-profile-resolver")
          await PromptProfileResolver.assertSkillMountConfig({
            projectDirectory: capabilityProjectDirectory,
            config: effective,
            packageRevision: initialTask ? requireTaskResolvedPackageRevision(initialTask.id) : undefined,
          })
        }
        // Process liveness is sampled outside the writer lock. Recheck both
        // generation and current input inside the same transaction as the patch.
        const security = Config.hasSecurityOverlay(patch)
        const observed = security ? SessionPromptOwner.observeCurrent(input.sessionID) : undefined
        return {
          effective,
          commitInTransaction(db: Database.TxOrDb): Info {
          assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
          const row = db
            .select()
            .from(SessionTable)
            .where(and(eq(SessionTable.id, input.sessionID), eq(SessionTable.project_id, input.projectID)))
            .get()
          if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
          const session = fromRow(row)
          assertConfigurableRoot(session)
          if (security) {
            const execution = SessionPromptOwner.activeExecutionForObservedOwnerInTransaction(db, session.id, observed)
            if (!execution.stable || execution.active) {
              throw new SecurityTransitionConflict({
                sessionID: session.id,
                message: "Session security cannot change during execution or ownership transfer",
              })
            }
          }
          const transactionStored = Config.parseStoredOverlay(session.metadata?.configOverlay)
          if (JSON.stringify(transactionStored) !== JSON.stringify(current)) {
            throw new Error(`Session config overlay changed while validating ${input.sessionID}.`)
          }
          const task = db
            .select({ id: engineSql.EngineTaskTable.id })
            .from(engineSql.EngineTaskTable)
            .where(
              and(
                eq(engineSql.EngineTaskTable.session_id, input.sessionID),
                eq(engineSql.EngineTaskTable.project_id, input.projectID),
              ),
            )
            .get()
          if (task) {
            assertPinnedTaskProfile(task.id, db)
          }
          const committedOverlay = task
            ? Config.Overlay.parse({
                ...nextOverlay,
                prompt_profile: { active: nextProfileID },
              })
            : nextOverlay
          const metadata = {
            ...((row.metadata ?? {}) as Record<string, unknown>),
            configOverlay: committedOverlay,
          }
          const updated = db
            .update(SessionTable)
            .set({ metadata, time_updated: Date.now() })
            .where(and(eq(SessionTable.id, input.sessionID), eq(SessionTable.project_id, input.projectID)))
            .returning()
            .get()!
          const info = fromRow(updated)
          Bus.publishOwnedInTransaction(Event.Updated, { info })
          Bus.publishOwnedInTransaction(Event.ConfigChanged, { sessionID: input.sessionID })
          return info
          },
        }
  }

  const ProjectOverlayInput = MergeConfigOverlayInput.extend({ projectID: z.string().min(1) })

  export async function mergeConfigOverlayInProject(raw: z.input<typeof ProjectOverlayInput>, validate?: ValidateOverlay) {
    const input = ProjectOverlayInput.parse(raw)
    const lockKey = `${input.projectID}:${input.sessionID}`
    return withKeyedLock(configOverlayLocks, lockKey, async () => {
      const prepared = await prepareConfigOverlayMergeInProject({ ...input, validate })
      const session = Database.immediateTransaction((db) => prepared.commitInTransaction(db))
      return { session, effective: prepared.effective }
    })
  }

  /** Repair an unfrozen root under the same session owner used by overlay edits. */
  export async function replaceRootPromptProfile(sessionID: string, from: string, to: string) {
    const identity = { sessionID, projectID: Instance.project.id }
    return withKeyedLock(configOverlayLocks, `${identity.projectID}:${sessionID}`, async () => {
      if (taskRootOwnsPackageRevisionBinding(identity)) return false
      let selected = false
      const prepared = await prepareConfigOverlayMergeInProject({
        ...identity,
        patch: (current) => {
          selected = current.prompt_profile?.active === from
          return selected ? { prompt_profile: { active: to } } : {}
        },
      })
      if (!selected) return false
      return Database.immediateTransaction((db) => {
        if (taskRootOwnsPackageRevisionBinding(identity)) return false
        prepared.commitInTransaction(db)
        return true
      })
    })
  }

  export const mergeConfigOverlay = fn(MergeConfigOverlayInput, async (input) => {
    const { session } = await mergeConfigOverlayInProject({ ...input, projectID: Instance.project.id })
    return session
  })

  export const setArchived = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      time: z.number().nullable(),
      title: z.string().optional(),
    }),
    async (input) => {
      const pauseGoal = input.time !== null
        ? (await import("@/continuous-goal/store")).pauseContinuousGoalForArchive
        : undefined
      return Database.immediateTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        pauseGoal?.({ sessionID: input.sessionID })
        const previous = input.title === undefined ? undefined : db
          .select({ title: SessionTable.title })
          .from(SessionTable)
          .where(eq(SessionTable.id, input.sessionID))
          .get()
        const row = db
          .update(SessionTable)
          .set({ title: input.title, time_archived: input.time, time_updated: Date.now() })
          .where(eq(SessionTable.id, input.sessionID))
          .returning()
          .get()
        if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
        const info = fromRow(row)
        Bus.publishOwnedInTransaction(Event.Updated, {
          info,
          archiveUpdated: true,
          ...(previous && previous.title !== row.title ? { titleChanged: true } : {}),
        })
        return info
      })
    },
  )

  export const setPinned = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      time: z.number().nullable(),
    }),
    async (input) => {
      return Database.immediateTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        const row = db
          .update(SessionTable)
          .set({
            time_pinned: input.time,
            time_updated: sql`${SessionTable.time_updated}`,
          })
          .where(eq(SessionTable.id, input.sessionID))
          .returning()
          .get()
        if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
        const info = fromRow(row)
        Bus.publishOwnedInTransaction(Event.Updated, { info })
        return info
      })
    },
  )

  export const setPermission = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      permission: CapabilityRules.Ruleset,
      delegation: z.object({
        parentID: Identifier.schema("session"),
        profileID: z.string().min(1),
        readOnly: z.boolean(),
      }).optional(),
    }),
    async (input) => {
      return Database.immediateTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        let metadata: Info["metadata"]
        if (input.delegation) {
          const { parentID, profileID, readOnly } = input.delegation
          const current = readLiveInTransaction(db, { sessionID: input.sessionID, projectID: Instance.project.id })
          const delegation = current.metadata?.delegation
          if (current.parentID !== parentID || delegation?.kind !== "session-local" || delegation.worktreeState === "discarded") {
            throw new Error(`Session ${current.id} is not a resumable child of ${parentID}`)
          }
          if (delegation.readOnly === true && !readOnly) {
            throw new Error(`Session ${current.id} is already restricted to read-only delegation`)
          }
          if (readOnly && delegation.readOnly !== true) {
            metadata = { ...current.metadata, delegation: { ...delegation, profileID, readOnly } }
          }
        }
        const row = db
          .update(SessionTable)
          .set({ permission: input.permission, metadata, time_updated: Date.now() })
          .where(eq(SessionTable.id, input.sessionID))
          .returning()
          .get()
        if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
        const info = fromRow(row)
        Bus.publishOwnedInTransaction(Event.Updated, { info })
        return info
      })
    },
  )

  export const setSummary = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      summary: Info.shape.summary,
    }),
    async (input) => {
      return Database.immediateTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        const row = db
          .update(SessionTable)
          .set({
            summary_additions: input.summary?.additions,
            summary_deletions: input.summary?.deletions,
            summary_files: input.summary?.files,
            time_updated: Date.now(),
          })
          .where(eq(SessionTable.id, input.sessionID))
          .returning()
          .get()
        if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
        const info = fromRow(row)
        Bus.publishOwnedInTransaction(Event.Updated, { info })
        return info
      })
    },
  )

  export const messages = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      limit: z.number().int().positive().optional(),
      beforeOrAt: z.number().int().nonnegative().nullish(),
    }),
    async ({ sessionID, limit, beforeOrAt }) => {
      const messages = limit === undefined
        ? (await Array.fromAsync(MessageStore.stream(sessionID, beforeOrAt))).reverse()
        : (await MessageStore.pageAcrossSessions({ sessionIDs: [sessionID], limit, beforeOrAt })).messages
      return SessionObservationMicroCompactor.projectLatchedReceipts(sessionID, messages)
    },
  )

  /**
   * Observe one exact assistant-message fact for fact-check binding.
   *
   * Completion belongs to the addressed Message. The snapshot digest binds
   * its stored text and reasoning. Review prompts quote the visible text.
   * The accepted dispatch input supplies the verified worker descriptor.
   */
  export const snapshotAssistantMessage = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message"),
    }),
    async input => {
      const message = await MessageStore.get(input).catch((error) => {
        if (NotFoundError.isInstance(error as Error)) return undefined
        throw error
      })
      if (!message) return { finished: false as const, reason: "message_missing" }
      const assistant = message.info
      if (assistant.role !== "assistant") return { finished: false as const, reason: "message_not_assistant" }
      if (assistant.time.completed === undefined) return { finished: false as const, reason: "assistant_incomplete" }
      const { workerReplyBindings } = await import("@/agent/persisted-execution-identity")
      const binding = workerReplyBindings([assistant])[0]!
      if ("reason" in binding) return { finished: false as const, ...binding }
      const { assistantMessageContentHash } = await import("./assistant-message-content")
      return {
        finished: true as const,
        messageID: assistant.id,
        contentHash: assistantMessageContentHash(message.parts),
        agentID: assistant.agent,
        workerTurnDescriptor: binding.descriptor,
      }
    },
  )

  export function statusInProject(projectID: string): Record<string, SessionStatusLifecycle.Info> {
    const statuses = SessionStatusLifecycle.list()
    const ids = Object.keys(statuses)
    if (ids.length === 0) return {}
    const sessions = Database.use((db) =>
      db.select({ id: SessionTable.id }).from(SessionTable)
        .where(and(eq(SessionTable.project_id, projectID), inArray(SessionTable.id, ids), sessionNotDeletedSql(SessionTable.id)))
        .all(),
    )
    return Object.fromEntries(sessions.map((session) => [session.id, statuses[session.id]!]))
  }

  /** Stable keyset walk. Updating an overlay changes time_updated but never the session ID. */
  export function* rootSessionsByID() {
    const projectID = Instance.project.id
    let after: string | undefined
    const pageSize = 256
    for (;;) {
      const rows = Database.transaction((db) =>
        db
          .select()
          .from(SessionTable)
          .where(
            and(
              eq(SessionTable.project_id, projectID),
              isNull(SessionTable.parent_id),
              sessionNotDeletedSql(SessionTable.id),
              after === undefined ? undefined : sql`${SessionTable.id} > ${after}`,
            ),
          )
          .orderBy(asc(SessionTable.id))
          .limit(pageSize)
          .all(),
      )
      for (const row of rows) yield fromRow(row)
      if (rows.length < pageSize) return
      after = rows.at(-1)!.id
    }
  }

  export function* list(input?: {
    directory?: string
    roots?: boolean
    start?: number
    search?: string
    limit?: number
  }) {
    const project = Instance.project
    const conditions = [eq(SessionTable.project_id, project.id), sessionNotDeletedSql(SessionTable.id)]

    if (input?.roots) {
      conditions.push(isNull(SessionTable.parent_id))
    }
    if (input?.start) {
      conditions.push(gte(SessionTable.time_updated, input.start))
    }
    if (input?.search) {
      conditions.push(like(SessionTable.title, `%${input.search}%`))
    }

    const limit = input?.limit ?? 100

    const rows = Database.transaction((db) =>
      db
        .select()
        .from(SessionTable)
        .where(and(...conditions, sessionDirectoryFilterCondition(db, input?.directory, project.id)))
        .orderBy(desc(SessionTable.time_updated))
        .limit(limit)
        .all(),
    )
    for (const row of rows) {
      yield fromRow(row)
    }
  }

  export function* listGlobal(input?: {
    directory?: string
    roots?: boolean
    start?: number
    cursorUpdated?: number
    cursorSessionID?: string
    search?: string
    limit?: number
    archived?: boolean
  }) {
    const conditions: SQL[] = [
      sessionNotDeletedSql(SessionTable.id),
      belongsToRegisteredProject(SessionTable.project_id),
    ]

    if (input?.roots) {
      conditions.push(isNull(SessionTable.parent_id))
    }
    if (input?.start) {
      conditions.push(gte(SessionTable.time_updated, input.start))
    }
    if ((input?.cursorUpdated === undefined) !== (input?.cursorSessionID === undefined)) {
      throw new Error("Session.listGlobal requires cursorUpdated and cursorSessionID together")
    }
    if (input?.cursorUpdated !== undefined && input.cursorSessionID) {
      const cursorUpdated = input.cursorUpdated
      const cursorSessionID = input.cursorSessionID
      conditions.push(
        or(
          sql`${SessionTable.time_updated} < ${cursorUpdated}`,
          sql`${SessionTable.time_updated} = ${cursorUpdated} AND ${SessionTable.id} < ${cursorSessionID}`,
        )!,
      )
    }
    if (input?.search) {
      conditions.push(like(SessionTable.title, `%${input.search}%`))
    }
    if (!input?.archived) {
      conditions.push(isNull(SessionTable.time_archived))
    }

    const limit = input?.limit ?? 100

    const rows = Database.transaction((db) => {
      const directoryCondition = sessionDirectoryFilterCondition(db, input?.directory)
      if (directoryCondition) conditions.push(directoryCondition)
      return db.select().from(SessionTable).where(and(...conditions))
        .orderBy(desc(SessionTable.time_updated), desc(SessionTable.id)).limit(limit).all()
    })

    const ids = [...new Set(rows.map((row) => row.project_id))]
    const projects = new Map<string, ProjectInfo>()

    if (ids.length > 0) {
      const items = Database.use((db) =>
        db
          .select({ id: ProjectTable.id, name: ProjectTable.name, worktree: ProjectTable.worktree })
          .from(ProjectTable)
          .where(inArray(ProjectTable.id, ids))
          .all(),
      )
      for (const item of items) {
        projects.set(item.id, {
          id: item.id,
          name: item.name ?? undefined,
          worktree: item.worktree,
        })
      }
    }

    for (const row of rows) {
      const project = projects.get(row.project_id) ?? null
      yield { ...fromRow(row), project }
    }
  }

  /** Task activation and side history must select the same retained conversation. */
  export function latestOrchestrator(db: Database.TxOrDb, parentID: string) {
    const row = db.select().from(SessionTable).where(and(
      eq(SessionTable.project_id, Instance.project.id),
      eq(SessionTable.parent_id, parentID),
      eq(SessionTable.kind, "orchestrator"),
      sessionNotDeletedSql(SessionTable.id),
    )).orderBy(desc(SessionTable.time_created), desc(SessionTable.id)).limit(1).get()
    return row && fromRow(row)
  }

  export const children = fn(Identifier.schema("session"), async (parentID) => {
    const project = Instance.project
    const rows = Database.use((db) =>
      db
        .select()
        .from(SessionTable)
        .where(and(eq(SessionTable.project_id, project.id), eq(SessionTable.parent_id, parentID), sessionNotDeletedSql(SessionTable.id)))
        .all(),
    )
    return rows.map(fromRow)
  })

  export const forks = fn(Identifier.schema("session"), async (sourceSessionID) => {
    const project = Instance.project
    await getInProject({ sessionID: sourceSessionID, projectID: project.id })
    const rows = Database.use((db) =>
      listDirectSessionForkRows(db, {
        sourceSessionID,
        projectID: project.id,
      }),
    )
    return rows.map(fromRow)
  })

  // Flat list of session IDs in the subtree rooted at `sessionID`, parent
  // first then descendants. Lives here as the single source for "walk the
  // session tree" — callers that need to cancel/abort/cleanup every session
  // under a parent must use this instead of rolling their own recursion
  // (rule 8 single source, rule 9 shared abstraction). Previously duplicated
  // as private `sessionTree` helpers in engine/writer.ts and task-api/index.ts.
  export function treeInProjectInTransaction(
    db: Database.TxOrDb,
    input: {
      sessionID: string
      projectID: string
      includeDeletedRoot?: boolean
      observePage?: (page: { stage: "children" | "task_owner" | "delete"; inputCount: number; rowCount: number }) => void
    },
  ): string[] {
    const root = db
      .select({ id: SessionTable.id })
      .from(SessionTable)
      .where(and(eq(SessionTable.id, input.sessionID), eq(SessionTable.project_id, input.projectID)))
      .get()
    if (!root || (!input.includeDeletedRoot && deletedInTransaction(db, input.sessionID))) {
      throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
    }
    const ids: string[] = [input.sessionID]
    const seen = new Set(ids)
    for (let offset = 0; offset < ids.length;) {
      const parentIDs = ids.slice(offset, offset + TREE_QUERY_PAGE_SIZE)
      offset += parentIDs.length
      let cursor: { timeCreated: number; id: string } | undefined
      while (true) {
        const children = db.all<{ id: string; timeCreated: number }>(
          sessionChildrenPageSql(input.projectID, parentIDs, cursor),
        )
        input.observePage?.({ stage: "children", inputCount: parentIDs.length, rowCount: children.length })
        for (const child of children) {
          const childID = child.id
          if (seen.has(childID)) throw new Error(`Session tree cycle detected at ${childID}`)
          seen.add(childID)
          ids.push(childID)
        }
        if (children.length < TREE_QUERY_PAGE_SIZE) break
        const last = children.at(-1)!
        cursor = { timeCreated: last.timeCreated, id: last.id }
      }
    }
    return ids
  }

  export const treeInProject = fn(SessionProjectInput, async ({ sessionID, projectID }) => {
    return Database.use((db) => treeInProjectInTransaction(db, { sessionID, projectID }))
  })

  /** Retained history belongs to the physical tree, but cannot own a live prompt. */
  export function promptSessionsInTransaction(db: Database.TxOrDb, sessionIDs: readonly string[]) {
    const promptSessions: Pick<Info, "id" | "directory">[] = []
    for (let offset = 0; offset < sessionIDs.length; offset += TREE_QUERY_PAGE_SIZE) {
      const ids = sessionIDs.slice(offset, offset + TREE_QUERY_PAGE_SIZE)
      const rows = db.select({ id: SessionTable.id, directory: SessionTable.directory })
        .from(SessionTable)
        .where(and(inArray(SessionTable.id, ids), sessionNotDeletedSql(SessionTable.id)))
        .all()
      const byID = new Map(rows.map(row => [row.id, row]))
      for (const id of ids) {
        const session = byID.get(id)
        if (session) promptSessions.push(session)
      }
    }
    return promptSessions
  }

  export const promptTreeInProject = fn(SessionProjectInput, input => Database.transaction(db => {
    const sessionIDs = treeInProjectInTransaction(db, input)
    return { sessionIDs, promptSessions: promptSessionsInTransaction(db, sessionIDs) }
  }))

  export function deleteExactTreeInProject(
    tx: Database.TxOrDb,
    input: {
      sessionID: string
      projectID: string
      expectedSessionIDs: string[]
      observePage?: (page: { stage: "children" | "task_owner" | "delete"; inputCount: number; rowCount: number }) => void
    },
  ): number {
    const currentSessionIDs = treeInProjectInTransaction(tx, input)
    for (let offset = 0; offset < currentSessionIDs.length; offset += TREE_QUERY_PAGE_SIZE) {
      const sessionIDs = currentSessionIDs.slice(offset, offset + TREE_QUERY_PAGE_SIZE)
      const taskOwner = tx
        .select({ id: EngineTaskTable.id })
        .from(EngineTaskTable)
        .where(inArray(EngineTaskTable.session_id, sessionIDs))
        .limit(1)
        .get()
      input.observePage?.({ stage: "task_owner", inputCount: sessionIDs.length, rowCount: taskOwner ? 1 : 0 })
      if (taskOwner) {
        throw new Error(`Session tree ${input.sessionID} is immutable while owned by Task ${taskOwner.id}`)
      }
    }
    const expectedSessionIDs = [...new Set(input.expectedSessionIDs)]
    if (expectedSessionIDs.length !== input.expectedSessionIDs.length) {
      throw new Error(`Session deletion settlement contains duplicate session identifiers for ${input.sessionID}`)
    }
    const expected = new Set(expectedSessionIDs)
    if (
      currentSessionIDs.length !== expectedSessionIDs.length ||
      currentSessionIDs.some((sessionID) => !expected.has(sessionID))
    ) {
      throw new Error(
        `Session tree ${input.sessionID} changed after settlement: expected ${expectedSessionIDs.join(", ")}; current ${currentSessionIDs.join(", ")}`,
      )
    }
    let deletedCount = 0
    const deletedDirs = new Map<string, string>()
    for (let offset = 0; offset < currentSessionIDs.length; offset += TREE_QUERY_PAGE_SIZE) {
      const sessionIDs = currentSessionIDs.slice(offset, offset + TREE_QUERY_PAGE_SIZE)
      const deleted = tx
        .delete(SessionTable)
        .where(and(eq(SessionTable.project_id, input.projectID), inArray(SessionTable.id, sessionIDs)))
        .returning({ id: SessionTable.id, directory: SessionTable.directory })
        .all()
      for (const row of deleted) deletedDirs.set(row.id, row.directory)
      input.observePage?.({ stage: "delete", inputCount: sessionIDs.length, rowCount: deleted.length })
      deletedCount += deleted.length
    }
    if (deletedCount !== currentSessionIDs.length) {
      throw new Error(
        `Session tree ${input.sessionID} deletion removed ${deletedCount} rows, expected ${currentSessionIDs.length}`,
      )
    }
    Database.effect(async () => {
      for (const sessionID of currentSessionIDs) {
        // The deleting caller's lease can close before these effects finish.
        const directory = deletedDirs.get(sessionID)!
        try {
          SystemPrompt.clearSession(sessionID)
          FileTime.clearSession(sessionID)
          await BackgroundProcessRegistry.disposeSession(sessionID, directory).catch(() => undefined)
          await PersistentShellRegistry.disposeSession(sessionID, "session deleted", directory).catch(() => undefined)
          void dispatchLifecycleHook({
            name: "session.end",
            projectDir: directory,
            input: { sessionID },
            output: {},
          }).catch(() => undefined)
          SessionStatusLifecycle.release(sessionID)
        } finally {
          await SessionPromptState.release(sessionID, directory)
        }
      }
    })
    return deletedCount
  }

  function jsonEquivalent(left: unknown, right: unknown) {
    return isDeepStrictEqual(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)))
  }

  /** Compute the next append time under the caller's writer. A receipt can
   * bind its Message, Parts and owner metadata to the same instant. */
  export function nextMessageCreatedInTransaction(db: Database.TxOrDb, sessionID: string, requested: number) {
    Database.requireActiveTransaction("Session.nextMessageCreatedInTransaction")
    const latest = db
      .select({ timeCreated: MessageTable.time_created })
      .from(MessageTable)
      .where(eq(MessageTable.session_id, sessionID))
      .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
      .limit(1)
      .get()
    return latest ? Math.max(requested, latest.timeCreated + 1) : requested
  }

  // Upload IDs can predate their captions. With (time_created, id) ordering,
  // a prior row needs one extra millisecond only if its ID would sort last.
  // Rows before the time floor already satisfy that constraint.
  function nextUserPartCreated(db: Database.TxOrDb, messageID: string, id: string, time: number) {
    return db.get<{ created: number }>(sql`
      SELECT coalesce(max(${PartTable.time_created} + (${PartTable.id} >= ${id})), ${time}) AS created
      FROM ${PartTable}
      WHERE ${PartTable.message_id} = ${messageID} AND ${PartTable.time_created} >= ${time}
    `).created
  }

  function assertMessageOwner(msg: Message.Info, owner?: { sessionID: string }) {
    if (owner && owner.sessionID !== msg.sessionID) {
      throw new MessageOccurrenceClaimConflictError(msg.sessionID, msg.id, owner.sessionID)
    }
  }

  function upsertMessageRow(
    msg: Message.Info,
    options: {
      publishCreated: boolean
      publishUpdated: boolean | "changed"
      preserveCreated?: boolean
      snapshot?: boolean
      interruption?: Error
      inputContext?: readonly Message.TextPart[]
    },
    commitAcceptance?: (db: Database.TxOrDb, inputs: readonly Message.User[]) => void,
  ): Message.VisibleInfo {
    let persisted: Message.VisibleInfo | undefined
    withMutationTransaction((db) => {
      assertMutationOwner(db, msg.sessionID)
      assertSessionDeletionAdmissionInTransaction(db, msg.sessionID)
      const existing = db
        .select({ sessionID: MessageTable.session_id, time_created: MessageTable.time_created, data: MessageTable.data })
        .from(MessageTable)
        .where(eq(MessageTable.id, msg.id))
        .get()
      assertMessageOwner(msg, existing)
      const persistedCreated = existing?.time_created ?? (options.preserveCreated
        ? msg.time.created
        : nextMessageCreatedInTransaction(db, msg.sessionID, msg.time.created))
      const persistedMessage = MessageStore.messageWithPersistedCreated(msg, persistedCreated)
      const { id, sessionID, ...data } = persistedMessage
      const changed = !existing || !jsonEquivalent(existing.data, data)
      let allowAcceptedActivitySettlement = false
      if (existing) {
        const prior = Message.Info.parse({
          ...existing.data,
          id: msg.id,
          sessionID: existing.sessionID,
        })
        if (prior.role !== persistedMessage.role) {
          throw new ImmutableContentError(`Message ${msg.id} cannot change role`, "immutable_message")
        }
        if (prior.role === "assistant" && prior.time.completed !== undefined) {
          if (changed) {
            throw new Error(`Completed assistant Message ${msg.id} is immutable`)
          }
          persisted = MessageStore.messageWithPersistedCreated(prior, existing.time_created)
          PermissionAuthority.retireMessageContinuations({ sessionID: msg.sessionID, messageID: msg.id })
          return
        }
        if (prior.role === "assistant" && persistedMessage.role === "assistant") {
          if (!isDeepStrictEqual(Message.acceptedInputMessageIDs(prior), Message.acceptedInputMessageIDs(persistedMessage))) {
            throw new ImmutableContentError(`Assistant Message ${msg.id} cannot change its accepted inputs`, "immutable_message")
          }
          allowAcceptedActivitySettlement =
            prior.time.completed === undefined && persistedMessage.time.completed !== undefined
          const effectBound = Boolean(prior.activationID) || Boolean(
            db.select({ id: ProviderActivityRequestTable.id })
              .from(ProviderActivityRequestTable)
              .where(eq(ProviderActivityRequestTable.assistant_message_id, msg.id))
              .get(),
          ) || Boolean(
            db.select({ id: ToolPartRequestTable.id })
              .from(ToolPartRequestTable)
              .where(eq(ToolPartRequestTable.message_id, msg.id))
              .get(),
          )
          const priorIdentity = {
            author: prior.author,
            activationID: prior.activationID,
            agent: prior.agent,
            modelID: prior.modelID,
            providerID: prior.providerID,
          }
          const nextIdentity = {
            author: persistedMessage.author,
            activationID: persistedMessage.activationID,
            agent: persistedMessage.agent,
            modelID: persistedMessage.modelID,
            providerID: persistedMessage.providerID,
          }
          if (effectBound && !jsonEquivalent(priorIdentity, nextIdentity)) {
            throw new Error(`Assistant Message ${msg.id} effect causal/model identity is immutable`)
          }
        }
        if (changed && prior.role === "user") {
          if (options.snapshot) throw new ImmutableContentError(`Snapshot conflicts with user Message ${msg.id}`, "immutable_message")
          assertTaskRootMessageMutable(db, msg.id)
        }
      }
      if (persistedMessage.role === "assistant" && persistedMessage.activationID) {
        assertTaskRootAssistantActivationFenceInTransaction(db, {
          assistantMessageID: persistedMessage.id,
          now: Date.now(),
          candidate: {
            sessionID: persistedMessage.sessionID,
            parentID: persistedMessage.parentID,
            activationID: persistedMessage.activationID,
          },
          allowAcceptedActivitySettlement,
        })
      }
      // Inserting the assistant freezes its accepted inputs. Write the exact
      // prepared parts before that boundary, under the same writer reservation.
      for (const candidate of options.inputContext ?? []) {
        const part = Message.TextPart.parse(candidate)
        if (
          persistedMessage.role !== "assistant" || part.sessionID !== persistedMessage.sessionID ||
          part.messageID !== persistedMessage.parentID || !SessionRuntimeContext.isPreparedContext(part)
        ) {
          throw new Error(`Invalid runtime context Part ${part.id} for assistant Message ${persistedMessage.id}`)
        }
        updatePartRow(part, { publish: true, operation: "appendContext" }, db)
      }
      persisted = persistedMessage
      const time_created = persistedMessage.time.created
      if (changed) {
        db.insert(MessageTable)
          .values({ id, session_id: sessionID, time_created, data })
          .onConflictDoUpdate({ target: MessageTable.id, set: { data } })
          .run()
      }
      if (!existing && persistedMessage.role === "user") {
        SessionEventLog.appendInTransaction(db, {
          sessionID,
          kind: "user_input",
          refID: id,
          payload: {
            message_id: id,
            role: "user",
            author: persistedMessage.author,
            agent: persistedMessage.agent,
          },
          timeCreated: time_created,
        })
      } else if (
        persistedMessage.role === "assistant" &&
        (!existing ||
          (existing.data.role === "assistant" &&
            !("completed" in existing.data.time && existing.data.time.completed !== undefined) &&
            persistedMessage.time.completed !== undefined))
      ) {
        SessionEventLog.appendInTransaction(db, {
          sessionID,
          kind: "assistant_turn",
          refID: id,
          payload: {
            message_id: id,
            role: "assistant",
            parent_id: persistedMessage.parentID,
            agent: persistedMessage.agent,
            provider_id: persistedMessage.providerID,
            model_id: persistedMessage.modelID,
            ...(persistedMessage.finish ? { finish: persistedMessage.finish } : {}),
            ...(persistedMessage.time.completed !== undefined
              ? {
                  completed_at: persistedMessage.time.completed,
                  tokens: persistedMessage.tokens,
                  cost: persistedMessage.cost,
                }
              : {}),
            ...(persistedMessage.error && typeof persistedMessage.error.name === "string"
              ? { error_name: persistedMessage.error.name }
              : {}),
          },
          timeCreated: persistedMessage.time.completed ?? time_created,
        })
      }
      if (persistedMessage.role === "assistant" && (!existing || commitAcceptance)) {
        const inputs = checkReplyInputs(db, persistedMessage, Boolean(commitAcceptance))
        commitAcceptance?.(db, inputs)
      }
      if (persistedMessage.role === "assistant" && persistedMessage.time.completed !== undefined) {
        settleMcpAppsInTransaction(db, { sessionID, messageID: id }, {
          reason: options.interruption?.message ?? "Assistant finished before the MCP App tool call was accepted",
          interrupted: !!options.interruption,
        })
        settleCompletedReply(db,persistedMessage)
        PermissionAuthority.retireMessageContinuations({ sessionID, messageID: id })
      }
      if (options.publishCreated && !existing) {
        Bus.publishOwnedInTransaction(Message.Event.Created, { info: persistedMessage })
      }
      if (options.publishUpdated === true || (options.publishUpdated === "changed" && changed)) {
        Bus.publishOwnedInTransaction(Message.Event.Updated, { info: persistedMessage })
      }
    })
    if (!persisted) throw new Error(`Session message ${msg.id} was not persisted`)
    return persisted
  }

  export const updateMessage = fn(Message.Info, async (msg) => {
    return upsertMessageRow(msg, { publishCreated: true, publishUpdated: true })
  })

  type RecoveryTarget = { sessionID: string; messageID: string }
  type InterruptedTurn = { completedAt: number; interruption: Error; recoveredCoordinationPart: boolean }

  /** Close a recovered assistant from its current complete invocation facts.
   * The caller holds the existing physical Prompt owner through model handoff. */
  export function completeRecoveredToolMessage(input: RecoveryTarget & { owner: SessionPromptOwner.Authority }) {
    return Database.immediateTransaction((db) => {
      const owner = SessionPromptOwner.currentInTransaction(db, input.sessionID)
      if (input.owner.session_id !== input.sessionID || owner?.generation !== input.owner.generation) {
        throw new HostProcessingFaultError(`Session ${input.sessionID} permission recovery owner changed before settlement`)
      }
      return settleRecoveredAssistant(db, input)
    })
  }

  /** The previous physical owner has exited and all recoverable tool requests have been settled. */
  export function completeInterruptedAssistant(input: RecoveryTarget, turn: InterruptedTurn) {
    Database.immediateTransaction((db) => {
      const result = settleRecoveredAssistant(db, input, turn)
      if (result.status === "waiting") throw new HostProcessingFaultError(`Assistant ${input.messageID} still owns unfinished tools`)
    })
  }

  function settleRecoveredAssistant(
    db: Database.TxOrDb,
    input: RecoveryTarget,
    turn?: InterruptedTurn,
  ): { status: "waiting" | "settled" | "completed"; info: Message.Assistant; disposition: ToolResultDisposition } {
    const row = db.select().from(MessageTable).where(and(
      eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID),
    )).get()
    if (!row) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
    const info = Message.Assistant.parse({ ...row.data, id: row.id, sessionID: row.session_id })
    if (info.time.completed !== undefined) return { status: "settled", info, disposition: "continue" }
    const tools = db.select({ outcome: ToolPartOutcomeTable.data }).from(ToolPartRequestTable)
      .leftJoin(ToolPartOutcomeTable, eq(ToolPartOutcomeTable.request_part_id, ToolPartRequestTable.id))
      .where(eq(ToolPartRequestTable.message_id, info.id)).all()
    if (tools.some((tool) => !tool.outcome)) return { status: "waiting", info, disposition: "continue" }
    let disposition: ToolResultDisposition = "continue"
    let handoff: Extract<ReturnType<typeof toolResultControl>, { kind: "handoff_drain" }> | undefined
    for (const { outcome } of tools) {
      if (outcome?.outcome !== "completed") continue
      const control = toolResultControl(outcome.metadata)
      if (control?.kind === "handoff_drain") {
        if (handoff && (handoff.request_id !== control.request_id || handoff.dispatch_lineage_id !== control.dispatch_lineage_id)) {
          throw new HostProcessingFaultError("Conflicting coordination handoff tool results in one assistant turn")
        }
        handoff = control
      }
      const next = toolResultDisposition(control)
      if (next === "park" || (next === "handoff" && disposition === "continue")) disposition = next
    }
    const now = turn?.completedAt ?? Date.now()
    const abandoned = settleAbandonedProviderActivity({
      assistantMessageID: info.id, now,
      reason: turn?.interruption.message ?? `Previous Prompt owner ended before Provider activity for Message ${info.id} completed`,
    })
    if (abandoned.length > 0) {
      log.warn("settled Provider activity abandoned by a previous process", {
        sessionID: info.sessionID, messageID: info.id, requestIDs: abandoned,
      })
    }
    const providerFailure = db.select({ data: ProviderActivityOutcomeTable.data }).from(ProviderActivityRequestTable)
      .innerJoin(ProviderActivityOutcomeTable, eq(ProviderActivityOutcomeTable.request_id, ProviderActivityRequestTable.id))
      .where(eq(ProviderActivityRequestTable.assistant_message_id, info.id)).all()
      .find(({ data }) => data.outcome !== "done")
    if (providerFailure && !info.error) {
      const error = new Error(providerFailure.data.error?.message ?? `Provider activity ${providerFailure.data.outcome}`)
      error.name = providerFailure.data.error?.name ?? "ProcessExecutionInterruptedError"
      info.error = Message.fromError(error, { providerID: info.providerID })
    }
    if (!info.error && turn && !turn.recoveredCoordinationPart && disposition === "continue") {
      info.error = Message.fromError(turn.interruption, { providerID: info.providerID })
    }
    info.finish = info.error ? "error" : "tool-calls"
    info.time.completed = now
    const completed = upsertMessageRow(info, {
      publishCreated: false, publishUpdated: true, interruption: turn?.interruption,
    }) as Message.Assistant
    return { status: "completed", info: completed, disposition }
  }

  /**
   * Commit the prepared input context, assistant, accepted delivery batch
   * and synchronous owner callback together. No I/O in the callback.
   */
  export async function beginAssistantReplyWithCommit(
    raw: z.input<typeof Message.Assistant>,
    commit: (db: Database.TxOrDb, inputs: readonly Message.User[]) => void,
    inputContext?: readonly Message.TextPart[],
  ) {
    const msg = Message.Assistant.parse(raw)
    const acceptedInputMessageIDs = msg.acceptedInputMessageIDs
    if (!acceptedInputMessageIDs) {
      throw new Error(`New assistant Message ${msg.id} is missing its accepted input Message identities`)
    }
    return upsertMessageRow(msg, { publishCreated: true, publishUpdated: true, inputContext }, commit)
  }

  function checkReplyInputs(db: Database.TxOrDb, msg: Message.Assistant, consume: boolean) {
    const ids = Message.acceptedInputMessageIDs(msg)
    const byID = MessageStore.inputRowsByIDInTransaction(db, ids)
    const inputs: Message.User[] = []
    // Admission order governs both delivery events and the first invalid input.
    for (const messageID of ids) {
      const row = byID.get(messageID)
      // A partial history may reference an earlier input outside the snapshot.
      // An explicit acceptance batch must resolve every input.
      if (!row && !msg.acceptedInputMessageIDs) continue
      if (!row || row.sessionID !== msg.sessionID) {
        throw new HostProcessingFaultError(`Assistant Message ${msg.id} accepted missing Session input ${messageID}`)
      }
      if (row.data.role !== "user") {
        throw new HostProcessingFaultError(`Assistant Message ${msg.id} accepted non-user Message ${messageID}`)
      }
      if (consume) {
        const input = Message.User.parse({ ...row.data, id: messageID, sessionID: row.sessionID })
        MessageStore.clearPendingDeliveryInTransaction(db, input, row)
        inputs.push(input)
      }
    }
    return inputs
  }

  /** Persist one assistant Turn and consume its accepted delivery batch atomically. */
  export const beginAssistantReply = fn(Message.Assistant, async (msg) =>
    beginAssistantReplyWithCommit(msg, () => undefined),
  )

  const PublishCompactionCheckpointInput = z.object({
    info: Message.Assistant,
    part: Message.CompactionPart,
  })

  export const publishCompactionCheckpoint = fn(PublishCompactionCheckpointInput, async (input) => {
    if (input.info.time.completed === undefined || !CompactionHandoff.isValidSummaryMessage(input.info)) {
      throw new Error(`Compaction checkpoint assistant ${input.info.id} must be a valid completed summary`)
    }
    if (input.part.sessionID !== input.info.sessionID || input.part.messageID !== input.info.id) {
      throw new Error(`Compaction checkpoint ${input.info.id} marker does not belong to its summary assistant`)
    }
    let info: Message.VisibleInfo | undefined
    let part: Message.CompactionPart | undefined
    withMutationTransaction((db) => {
      const parent = db
        .select({ data: MessageTable.data })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, input.info.parentID), eq(MessageTable.session_id, input.info.sessionID)))
        .get()
      if (!parent || parent.data.role !== "user") {
        throw new Error(`Compaction checkpoint ${input.info.id} parent must be a user message`)
      }
      const existingCheckpoint = db
        .select({ id: PartTable.id })
        .from(PartTable)
        .where(
          and(
            eq(PartTable.message_id, input.info.id),
            sql`json_extract(${PartTable.data}, '$.type') = 'compaction'`,
          ),
        )
        .get()
      if (existingCheckpoint && existingCheckpoint.id !== input.part.id) {
        throw new Error(`Compaction checkpoint assistant ${input.info.id} already owns checkpoint ${existingCheckpoint.id}`)
      }
      const continuationParts = MessageStore.getInTransaction(db, {
        sessionID: input.info.sessionID, messageID: input.info.id,
      }).parts
      const continuation = Message.compactionContinuationTextParts(continuationParts)
        .map((item) => item.text)
        .join("\n\n")
      if (!continuation.trim()) {
        throw new Error(`Compaction checkpoint assistant ${input.info.id} must contain final-step visible text`)
      }
      const coverage = input.part.covered_parts ?? []
      const sources = MessageStore.matching({
        sessionID: input.info.sessionID,
        messageIDs: coverage.map(entry => entry.messageID),
        partIDs: coverage.flatMap(entry => entry.parts.map(part => part.partID)),
      })
      const byID = new Map(sources.map(source => [source.info.id, source]))
      for (const entry of coverage) CompactionCoverage.assertSource(entry, byID.get(entry.messageID))
      info = upsertMessageRow(input.info, { publishCreated: false, publishUpdated: true })
      part = updatePartRow(input.part, { publish: true, completedCompactionCheckpoint: true }, db)
        .outputPart as Message.CompactionPart
    })
    if (!info || !part) throw new Error(`Compaction checkpoint ${input.info.id} was not persisted`)
    // Refresh window-scoped context. The admitted calendar spans all windows.
    SystemPrompt.clearSession(input.info.sessionID)
    return { info, part }
  })

  /**
   * Write a message row to the database without publishing a Bus event.
   * Use this when the message needs to exist in the DB (e.g. as an FK target
   * for parts) but the notification should be deferred until the message is
   * fully assembled. Follow up with `updateMessage` to publish the event.
   */
  export const saveMessage = fn(Message.Info, async (msg) => {
    return upsertMessageRow(msg, { publishCreated: false, publishUpdated: false })
  })

  /**
   * Persist one logical message atomically.
   *
   * The message row itself must exist before parts can reference it, but
   * publishing `message.updated` before the parts are durable creates an
   * observable split-brain: listeners can see a header-only message and miss
   * the authored text if the process dies mid-write. We therefore:
   *   1. save the message row silently as the foreign-key target,
   *   2. queue the first-write `message.created` event when applicable,
   *   3. queue the visible `message.updated` event in the same transaction,
   *   4. write every part in that same transaction,
   *   5. write any message-owned control records in the same transaction,
   *   6. merge any related session metadata facts in the same transaction,
   *   7. optionally touch the owning session before commit.
   *
   * Because the bus effects drain only after the transaction commits, any
   * observer that sees `message.created`, `message.updated`, or
   * `message.part.updated` is guaranteed to read the fully durable message
   * bundle from SQLite.
   */
  const PersistMessageInput = Message.WithParts.extend({
    controls: z.array(SessionControl.CreateInput).optional(),
    metadataPatches: z.array(MetadataPatchInput).optional(),
    touchSessionID: Identifier.schema("session").optional(),
  })
  export type PersistMessageInput = z.infer<typeof PersistMessageInput>

  function initialMessageForPartWrite(info: Message.Info): Message.Info {
    if (info.role !== "assistant" || info.time.completed === undefined) return info
    const { completed: _completed, ...time } = info.time
    const {
      finish: _finish,
      error: _error,
      failureOccurrence: _failureOccurrence,
      convergenceFailure: _convergenceFailure,
      observationFailures: _observationFailures,
      ...assistant
    } = info
    return { ...assistant, time }
  }

  function assertPartOwner(info: Message.Info, part: Message.Part) {
    if (part.sessionID !== info.sessionID || part.messageID !== info.id) {
      throw new HostProcessingFaultError(`Part ${part.id} does not belong to Message ${info.id}`)
    }
  }

  /**
   * A new bundle needs a parent row before its parts. An existing assistant
   * needs its last streamed values before completion freezes those parts.
   * Late tool sources and checkpoints still require their own commit owners.
   */
  function writeMessageContent(
    db: Database.TxOrDb,
    { info, parts }: Pick<PersistMessageInput, "info" | "parts">,
    options: {
      publish: boolean
      beforeVisibilityEffects?: (createdAt: number) => void
      snapshot?: boolean
      copiedTools?: ReadonlyMap<string, CopiedToolFacts>
    },
  ) {
    const existing = db.select({ sessionID: MessageTable.session_id, createdAt: MessageTable.time_created })
      .from(MessageTable).where(eq(MessageTable.id, info.id)).get()
    assertMessageOwner(info, existing)
    const writtenParts: Message.Part[] = []
    const write = (part: Message.Part) => {
      assertPartOwner(info, part)
      const written = updatePartRow(part, { publish: false, snapshot: options.snapshot, copiedTool: options.copiedTools?.get(part.id) }, db)
      if (written.wrotePart && options.publish) writtenParts.push(written.outputPart)
    }
    const completing = existing && info.role === "assistant" && info.time.completed !== undefined
    const streamFirst = (part: Message.Part) => completing && (part.type === "text" || part.type === "reasoning")
    if (completing) for (const part of parts) if (streamFirst(part)) write(part)

    const initial = existing ? info : initialMessageForPartWrite(info)
    if (existing) options.beforeVisibilityEffects?.(existing.createdAt)
    const stored = upsertMessageRow(initial, {
      publishCreated: false,
      publishUpdated: existing && options.publish ? "changed" : false,
      preserveCreated: options.snapshot || options.copiedTools !== undefined,
      snapshot: options.snapshot,
    })
    const visible = initial === info ? stored : MessageStore.messageWithPersistedCreated(info, stored.time.created)
    if (!existing && options.publish) {
      options.beforeVisibilityEffects?.(visible.time.created)
      Bus.publishOwnedInTransaction(Message.Event.Created, { info: visible })
    }
    const context = !existing && options.publish
      ? SessionRuntimeContext.buildUserMessagePartsInTransaction(db, { info: visible, parts })
      : []
    for (const part of parts) if (!streamFirst(part)) write(part)
    for (const part of context) write(part)
    if (initial !== info) upsertMessageRow(info, { publishCreated: false, publishUpdated: false })
    if (options.publish) {
      if (!existing) Bus.publishOwnedInTransaction(Message.Event.Updated, { info: visible })
      for (const part of writtenParts) {
        Bus.publishOwnedInTransaction(Message.Event.PartUpdated, {
          orderKey: visible.orderKey, part: part as Message.VisiblePart,
        })
      }
      if (!existing) ProjectMemory.captureMessageInTransaction(db, { info: visible, parts })
    }
  }

  function persistMessageBundleRows(
    db: Database.TxOrDb,
    input: PersistMessageInput,
    beforeVisibilityEffects?: (createdAt: number) => void,
    preflightBundle?: () => void,
  ) {
    for (const control of input.controls ?? []) {
      if (control.sessionID !== input.info.sessionID) {
        throw new Error(
          `Message-owned session control ${control.kind} targets ${control.sessionID}, not message session ${input.info.sessionID}`,
        )
      }
    }
    // Let the caller report its exact admission boundary before the shared
    // deletion fence. Both guards run before the bundle is persisted.
    preflightBundle?.()
    assertSessionDeletionAdmissionInTransaction(db, input.info.sessionID)
    writeMessageContent(db, input, { publish: true, beforeVisibilityEffects })
    for (const control of input.controls ?? []) SessionControl.createInTransaction(db, control)
    for (const patch of input.metadataPatches ?? []) mergeMetadataInTransaction(db, patch)
    if (input.touchSessionID) touchInTransaction(db, input.touchSessionID)
  }

  export async function persistMessage(input: PersistMessageInput) {
    return persistMessageWithCommit(input, () => undefined)
  }

  export class MessageOccurrenceClaimConflictError extends Error {
    override readonly name = "MessageOccurrenceClaimConflictError"

    constructor(
      readonly sessionID: string,
      readonly messageID: string,
      readonly existingSessionID: string,
    ) {
      super(`Message occurrence ${messageID} is already claimed by Session ${existingSessionID}`)
    }
  }

  /** Return the Session that durably owns one globally unique Message occurrence. */
  export function messageOccurrenceSessionID(messageID: string): string | undefined {
    const id = Identifier.schema("message").parse(messageID)
    return Database.use((db) =>
      db.select({ sessionID: MessageTable.session_id }).from(MessageTable).where(eq(MessageTable.id, id)).get(),
    )?.sessionID
  }

  /** Call from the writer transaction before inserting the claimed Message. */
  export function assertMessageOccurrenceUnclaimed(input: { sessionID: string; messageID: string }) {
    const existingSessionID = messageOccurrenceSessionID(input.messageID)
    if (existingSessionID) {
      throw new MessageOccurrenceClaimConflictError(input.sessionID, input.messageID, existingSessionID)
    }
  }

  /** Claim an input occurrence and publish its dependent execution Message in
   * one cross-process writer transaction. A losing peer can therefore always
   * join a complete durable execution graph; it never observes the claimed
   * input without the assistant/Tool owner that owes the effect. */
  export async function persistClaimedMessagePair(input: {
    claim: PersistMessageInput
    dependent: PersistMessageInput
    commit?: () => void
  }) {
    const claim = PersistMessageInput.parse(input.claim)
    const dependent = PersistMessageInput.parse(input.dependent)
    if (claim.info.sessionID !== dependent.info.sessionID) {
      throw new Error(`Claimed Message pair crosses Sessions ${claim.info.sessionID} and ${dependent.info.sessionID}`)
    }
    Database.immediateTransaction(db => {
      assertMessageOccurrenceUnclaimed({ sessionID: claim.info.sessionID, messageID: claim.info.id })
      persistMessageBundleRows(db, claim)
      persistMessageBundleRows(db, dependent)
      input.commit?.()
    })
  }

  /**
   * Persist a message bundle and one synchronous owner commit in the same
   * SQLite transaction. The callback is for durable facts whose validity is
   * defined by the exact message/Part set, such as a projected-worker Turn
   * descriptor and its dispatch lineage. It must not perform asynchronous
   * work or publish process-local runtime state. `beforeVisibilityEffects`
   * may only register post-commit effects that must run before the Message
   * publication effects registered by this bundle.
   */
  export async function persistMessageWithCommit(
    input: PersistMessageInput,
    commit: () => void,
    beforeVisibilityEffects?: (createdAt: number) => void,
    preflightBundle?: () => void,
  ) {
    const persisted = persistMessageWithCommitInTransaction(input, commit, beforeVisibilityEffects, preflightBundle)
    return persisted.complete()
  }

  export function persistMessageWithCommitInTransaction(
    input: PersistMessageInput,
    commit: () => void,
    beforeVisibilityEffects?: (createdAt: number) => void,
    preflightBundle?: () => void,
  ) {
    const parsed = PersistMessageInput.parse(input)
    withMutationTransaction(db => {
      persistMessageBundleRows(db, parsed, beforeVisibilityEffects, preflightBundle)
      commit()
    })
    const { sessionID, id: messageID } = parsed.info
    return {
      async complete() {
        const { info, parts } = await MessageStore.get({ sessionID, messageID })
        return { info: MessageStore.messageWithPersistedCreated(info, info.time.created), parts }
      },
    }
  }

  /** Explicit mutation refusal. Keep the detailed reason in host diagnostics only. */
  export class ImmutableContentError extends HostProcessingFaultError {
    constructor(
      message: string,
      readonly code: "immutable_part" | "immutable_message" | "immutable_tool_request" | "immutable_tool_outcome" = "immutable_part",
    ) {
      super(message)
    }
  }

  const processorOwner = Context.create<{ sessionID: string; generation?: string; owner: AbortSignal }>("processor-write")

  export function processorWrites(sessionID: string, owner: AbortSignal) {
    const generation = SessionPromptState.generationForOwner(sessionID, owner)
    return <T>(fn: () => T) => processorOwner.provide({ sessionID, owner, generation }, fn)
  }

  /** Clear any ambient processor write owner before entering an independent execution loop. */
  export function withoutProcessorWrites<T>(fn: () => T): T {
    return processorOwner.without(fn)
  }

  /**
   * Run a SQLite mutation transaction while keeping `processorOwner` strictly inside the
   * synchronous SQLite callback. Post-commit `Database.effect` / `Bus` callbacks drain
   * outside `processorOwner` so subscribers and detached workers never inherit a turn's
   * prompt generation authority.
   */
  function withMutationTransaction<T>(
    callback: (db: Database.TxOrDb) => T,
    ...synchronousOnly: T extends PromiseLike<unknown> ? [never] : []
  ): T {
    const execution = processorOwner.tryUse()
    if (!execution || Database.hasActiveTransaction()) return Database.immediateTransaction(callback, ...synchronousOnly)
    return processorOwner.without(() =>
      Database.immediateTransaction((db) => processorOwner.provide(execution, () => callback(db)), ...synchronousOnly),
    )
  }

  export function assertExternalMutationAllowed(sessionID: string) {
    Database.use(db => assertPromptIdle(db, sessionID))
  }

  function assertPromptIdle(db: Database.TxOrDb, sessionID: string) {
    const local = SessionPromptState.localPromptOccupancy(sessionID)
    if (local.status === "busy") throw new BusyError(sessionID)
    const owner = SessionPromptOwner.currentInTransaction(db, sessionID)
    if (!owner) return
    if (
      local.status === "idle_standby" &&
      owner.generation === local.generation &&
      owner.active_input_message_id === null
    ) {
      return
    }
    throw new BusyError(sessionID)
  }

  function assertMutationOwner(db: Database.TxOrDb, sessionID: string, external = false) {
    Bus.assertSubscriberActive()
    const execution = processorOwner.tryUse()
    if (execution?.sessionID === sessionID && execution.generation) {
      if (SessionPromptState.generationForOwner(sessionID, execution.owner) !== execution.generation ||
          SessionPromptOwner.currentInTransaction(db, sessionID)?.generation !== execution.generation) {
        throw new SessionPromptOwner.GenerationLostError(sessionID)
      }
      return
    }
    if (external || execution?.sessionID === sessionID) assertPromptIdle(db, sessionID)
  }

  export const removeMessage = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message"),
    }),
    async (input) => {
      // CASCADE delete handles parts automatically
      withMutationTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        assertMutationOwner(db, input.sessionID, true)
        const current = db
          .select({ data: MessageTable.data, timeCreated: MessageTable.time_created })
          .from(MessageTable)
          .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
          .get()
        if (!current) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
        assertTaskRootMessageMutable(db, input.messageID)
        const info = MessageStore.messageWithPersistedCreated(
          { ...current.data, id: input.messageID, sessionID: input.sessionID } as Message.Info,
          current.timeCreated,
        )
        SessionRolloutMemory.invalidateConversation(db, input.sessionID)
        const removed = db
          .delete(MessageTable)
          .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
          .returning({ id: MessageTable.id })
          .get()
        if (!removed) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
        Bus.publishOwnedInTransaction(Message.Event.Removed, {
          sessionID: input.sessionID,
          messageID: input.messageID,
          info,
        })
      })
      return input.messageID
    },
  )

  export const removePart = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message"),
      partID: Identifier.schema("part"),
    }),
    async (input) => {
      withMutationTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        assertMutationOwner(db, input.sessionID, true)
        const target = db.select({ partID: PartTable.id, toolID: ToolPartRequestTable.id })
          .from(MessageTable)
          .leftJoin(PartTable, and(eq(PartTable.id, input.partID), eq(PartTable.message_id, MessageTable.id)))
          .leftJoin(ToolPartRequestTable, and(
            eq(ToolPartRequestTable.id, input.partID), eq(ToolPartRequestTable.message_id, MessageTable.id),
          ))
          .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID))).get()
        if (!target) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
        if (!target.partID && !target.toolID) throw new NotFoundError({ message: `Part not found: ${input.partID}` })
        assertTaskRootMessageMutable(db, input.messageID)
        if (target.toolID) throw new ImmutableContentError(`Tool request Part ${input.partID} is immutable`, "immutable_tool_request")
        const removed = db.delete(PartTable)
          .where(and(eq(PartTable.id, input.partID), eq(PartTable.message_id, input.messageID)))
          .returning({ type: sql<string>`json_extract(${PartTable.data}, '$.type')` })
          .get()
        const partType = removed?.type
        if (!partType) throw new HostProcessingFaultError(`Removed Part ${input.partID} is missing its persisted type`)
        SessionRolloutMemory.invalidateConversation(db, input.sessionID)
        Bus.publishOwnedInTransaction(Message.Event.PartRemoved, {
          sessionID: input.sessionID,
          messageID: input.messageID,
          partID: input.partID,
          partType,
        })
      })
      return input.partID
    },
  )

  const UpdatePartInput = Message.Part

  export const InlineBase64InPartError = PartStorage.InlineBase64InPartError
  export type InlineBase64InPartError = PartStorage.InlineBase64InPartError

  const AppendToolProgressInput = z
    .object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message"),
      partID: Identifier.schema("part"),
      title: z.string().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    })
    .refine((value) => value.title !== undefined || value.metadata !== undefined, {
      message: "Tool progress requires a title or metadata payload",
    })

  async function appendToolProgressBundle(
    input: z.infer<typeof AppendToolProgressInput>,
    beforeWrite?: (db: Database.TxOrDb) => void,
  ) {
    return withMutationTransaction((db) => {
      assertMutationOwner(db, input.sessionID)
      assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
      beforeWrite?.(db)
      const request = db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, input.partID)).get()
      if (!request || request.message_id !== input.messageID) {
        throw new NotFoundError({ message: `Tool request Part not found: ${input.partID}` })
      }
      const message = db
        .select({ sessionID: MessageTable.session_id, timeCreated: MessageTable.time_created })
        .from(MessageTable)
        .where(eq(MessageTable.id, input.messageID))
        .get()
      if (!message || message.sessionID !== input.sessionID) {
        throw new NotFoundError({ message: `Tool request Part not found: ${input.partID}` })
      }
      const partOrder = timelinePartOrderKey({ id: request.id, timeCreated: request.time_created })
      const outcome = db
        .select({ id: ToolPartOutcomeTable.id })
        .from(ToolPartOutcomeTable)
        .where(eq(ToolPartOutcomeTable.request_part_id, input.partID))
        .get()
      if (outcome) {
        const part = projectToolPartInTransaction(db, request, input.sessionID)
        if (!part) throw new HostProcessingFaultError(`Tool request Part ${input.partID} cannot be projected`)
        return { part: { ...part, orderKey: partOrder }, persisted: false }
      }
      const latest = db
        .select()
        .from(ToolPartProgressTable)
        .where(eq(ToolPartProgressTable.request_part_id, input.partID))
        .orderBy(desc(ToolPartProgressTable.time_created), desc(ToolPartProgressTable.id))
        .get()
      // Project the actual JSON columns, so omitted fields compare and replay
      // identically and a running append never needs to re-scan its own history.
      const snapshot = { title: input.title ?? null, metadata: input.metadata ?? null }
      const progress = safeToolProgress(JSON.parse(JSON.stringify(snapshot)) as typeof snapshot)
      const part = {
        ...assembleToolPart({ row: request, request: request.data, sessionID: input.sessionID, progress }),
        orderKey: partOrder,
      }
      if (latest && latest.title === progress.title && isDeepStrictEqual(latest.metadata, progress.metadata)) {
        return { part, persisted: false }
      }
      const id = Identifier.ascending("part")
      // Readers sort by (time_created, id). A different writer may have
      // committed in the same millisecond, or the clock may have moved back.
      const earliest = latest ? latest.time_created + (id > latest.id ? 0 : 1) : request.time_created
      db.insert(ToolPartProgressTable)
        .values({ id, request_part_id: input.partID, ...progress, time_created: Math.max(Date.now(), earliest) })
        .run()
      const orderKey = timelineMessageOrderKey({ info: { id: input.messageID, time: { created: message.timeCreated } } })
      Bus.publishOwnedInTransaction(Message.Event.PartUpdated, { orderKey, part })
      return { part, persisted: true }
    })
  }

  /** Append a real, durable progress fact for one still-running Tool request. */
  export const appendToolProgress = fn(AppendToolProgressInput, async (input) => {
    return appendToolProgressBundle(input)
  })

  export async function appendToolProgressWithCommit(
    input: z.infer<typeof AppendToolProgressInput>,
    beforeWrite: (db: Database.TxOrDb) => void,
  ) {
    return appendToolProgressBundle(AppendToolProgressInput.parse(input), beforeWrite)
  }

  type TransactionPartWriteOptions = {
    publish: boolean
    copiedTool?: CopiedToolFacts
    /** Provider definitions actually added by the committing capability owner. */
    addedProviderTools?: number
  }

  function updatePartRow(
    part: Message.Part,
    options: TransactionPartWriteOptions & {
      completedCompactionCheckpoint?: boolean
      mcpAppResult?: unknown
      settledToolPartID?: string
      operation?: "appendContext"
      external?: boolean
      snapshot?: boolean
    },
    transaction?: Database.TxOrDb,
  ): { outputPart: Message.Part; wrotePart: boolean } {
    const { id, messageID, sessionID, orderKey: providedOrderKey, ...data } = part
    const assertProvidedPartOrderKey = (canonicalOrderKey: string) => {
      const supplied = typeof providedOrderKey === "string" ? providedOrderKey.trim() : ""
      if (supplied && supplied !== canonicalOrderKey) {
        throw new HostProcessingFaultError(`Session.updatePart: part ${id} orderKey drift between input and persisted row`)
      }
    }
    const requestedTime = Date.now()
    let outputPart = part
    let messageOrderKey = ""
    const publishPartUpdated = () =>
      Bus.publishOwnedInTransaction(Message.Event.PartUpdated, {
        orderKey: messageOrderKey,
        part: outputPart as Message.VisiblePart,
      })
    const publishAfterCommit = options.publish && Database.hasActiveTransaction()
    let wrotePart = false
    const write = (db: Database.TxOrDb) => {
      assertMutationOwner(db, sessionID, options.external)
      assertSessionDeletionAdmissionInTransaction(db, sessionID)
      const message = db
        .select({ id: MessageTable.id, timeCreated: MessageTable.time_created, data: MessageTable.data })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, messageID), eq(MessageTable.session_id, sessionID)))
        .get()
      if (!message) throw new NotFoundError({ message: `Message not found: ${messageID}` })
      if (part.type !== "tool") {
        PartStorage.assertOrdinaryPartStorable(id, data, message.data)
      } else if (part.state.status !== "pending") {
        PartStorage.assertToolFactsStorable(id, toolRequestData(part), toolOutcomeData(part))
      }
      let acceptedToolResult = false
      const boundToolPartID = "toolPartID" in part ? part.toolPartID : undefined
      if (boundToolPartID !== undefined || options.settledToolPartID !== undefined) {
        const request = db.select({ messageID: ToolPartRequestTable.message_id }).from(ToolPartRequestTable)
          .where(eq(ToolPartRequestTable.id, boundToolPartID ?? "")).get()
        const outcome = db.select({ data: ToolPartOutcomeTable.data }).from(ToolPartOutcomeTable)
          .where(eq(ToolPartOutcomeTable.request_part_id, boundToolPartID ?? "")).get()
        const validBinding = request?.messageID === messageID && outcome?.data.outcome === "completed" &&
          (part.type === "source-url" || part.type === "source-document" || part.type === "source-file" ||
            part.type === "interactive-artifact")
        if (!validBinding || (options.settledToolPartID !== undefined && boundToolPartID !== options.settledToolPartID)) {
          throw new HostProcessingFaultError(`Part ${id} has no matching completed Tool result`)
        }
        acceptedToolResult = options.settledToolPartID !== undefined
      }
      const importedTime = options.snapshot && providedOrderKey
        ? requireTimelineEntityOrderKey(providedOrderKey, "part", id).timeCreated
        : undefined
      const time = importedTime ?? Math.max(requestedTime, message.timeCreated)
      messageOrderKey = timelineMessageOrderKey({
        info: {
          id: messageID,
          time: { created: message.timeCreated },
        },
      })
      const existingPart = db
        .select({
          data: PartTable.data,
          messageID: PartTable.message_id,
          timeCreated: PartTable.time_created,
        })
        .from(PartTable)
        .where(eq(PartTable.id, id))
        .get()
      const existingToolRequest = db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, id)).get()
      if (options.operation === "appendContext" && (existingPart || existingToolRequest)) {
        throw new HostProcessingFaultError(`Part ${id} already exists`)
      }
      if (existingPart && existingPart.messageID !== messageID) {
        throw new NotFoundError({ message: `Part not found: ${id}` })
      }
      if (existingToolRequest && existingToolRequest.message_id !== messageID) {
        throw new NotFoundError({ message: `Part not found: ${id}` })
      }
      if (part.type === "tool") {
        // A pending provider input draft is stream transport, not evidence that
        // an external operation may have started. Persist only the complete
        // write-ahead request and its separate terminal outcome fact.
        if (part.state.status === "pending") {
          if (!existingToolRequest) return
          const canonicalOrderKey = timelinePartOrderKey({ id, timeCreated: existingToolRequest.time_created })
          assertProvidedPartOrderKey(canonicalOrderKey)
          outputPart = { ...projectToolPartInTransaction(db, existingToolRequest)!, orderKey: canonicalOrderKey }
          return
        }
        const request = options.copiedTool?.request ?? toolRequestData(part)
        const parent = message.data as { role?: string; time?: { completed?: number } }
        if (!existingToolRequest && parent.role === "assistant" && parent.time?.completed !== undefined) {
          throw new ImmutableContentError(`Tool request Part ${id} cannot be appended after assistant completion`)
        }
        if (existingPart) throw new ImmutableContentError(`Tool request Part identity ${id} is occupied by a non-Tool fact`)
        if (!existingToolRequest) {
          assertTaskRootAssistantActivationFenceInTransaction(db, {
            assistantMessageID: messageID,
            now: time,
          })
        }
        if (existingToolRequest) {
          const reconciled = reconcileToolRequestFact(existingToolRequest.data, request)
          if (reconciled.kind === "conflict") {
            throw new ImmutableContentError(
              `Tool request Part ${id} conflicts with its immutable request fact — ${reconciled.description}`,
              "immutable_tool_request",
            )
          }
        } else {
          db.insert(ToolPartRequestTable).values({
            id,
            message_id: messageID,
            time_created: time,
            data: request,
          }).run()
          if (options.copiedTool) insertCopiedProgress(db, id, options.copiedTool.progress)
          SessionEventLog.appendInTransaction(db, {
            sessionID,
            kind: "tool_call",
            refID: id,
            payload: {
              part_id: id,
              message_id: messageID,
              call_id: request.callID,
              tool: request.tool,
            },
            timeCreated: time,
          })
          wrotePart = true
        }
        let outcome = options.copiedTool?.failure ?? toolOutcomeData(part)
        let mcpAppResult = options.mcpAppResult
        if (outcome?.outcome === "completed" && part.state.status === "completed") {
          const resultReceipt = completedToolExecutionResult(db, part)
          if (resultReceipt) {
            mcpAppResult = resultReceipt.value
            // The receipt is the sole authority for a permission-bearing Tool
            // output: the outcome fact below stores no `output`, and reads
            // project it back from this receipt. The caller's `part.state.output`
            // reached here through the Session normalization pipeline instead,
            // so the two strings are independently derived and may legitimately
            // differ. Recording the divergence keeps it diagnosable; raising it
            // would destroy an external effect that already succeeded, for a
            // value this write discards anyway.
            const projected = (() => {
              try {
                return normalizeToolResult(resultReceipt.value).output
              } catch {
                // A receipt this write cannot project is still the authority;
                // reads surface the real projection failure at their own site.
              }
              return undefined
            })()
            if (projected !== part.state.output) {
              log.warn("tool outcome diverges from its Permission result", {
                partID: id,
                attemptID: resultReceipt.attemptID,
                tool: part.tool,
                projectedLength: projected?.length,
                persistedLength: part.state.output.length,
              })
            }
            outcome = {
              outcome: "completed",
              resultAttemptID: resultReceipt.attemptID,
              title: outcome.title,
              metadata: outcome.metadata,
              time: outcome.time,
              ...(outcome.attachments ? { attachments: outcome.attachments } : {}),
            }
          }
        }
        if (outcome) {
          const outcomeID = toolOutcomePartIdentity(id)
          const existingOutcome = db.select().from(ToolPartOutcomeTable)
            .where(eq(ToolPartOutcomeTable.request_part_id, id)).get()
          if (existingOutcome) {
            if (existingOutcome.id !== outcomeID || !equivalentToolOutcome(existingOutcome.data, outcome)) {
              throw new ImmutableContentError(`Tool outcome Part ${outcomeID} conflicts with its immutable receipt`, "immutable_tool_outcome")
            }
          } else {
            db.insert(ToolPartOutcomeTable).values({
              id: outcomeID,
              request_part_id: id,
              data: outcome,
              time_created: time,
            }).run()
            const startMs = existingToolRequest?.data.time?.start ?? request.time.start
            const endMs = outcome.time?.end
            const toolDurationMs =
              typeof startMs === "number" &&
              typeof endMs === "number" &&
              Number.isFinite(endMs - startMs)
                ? Math.max(0, endMs - startMs)
                : undefined
            const repeatGuard = parseRepeatCallGuardTelemetry(outcome.metadata?.[REPEAT_CALL_GUARD_METADATA_KEY])
            const capabilityRevealTools =
              part.tool === "capability_search" && outcome.outcome === "completed" ? options.addedProviderTools ?? 0 : 0
            SessionEventLog.appendInTransaction(db, {
              sessionID,
              kind: "tool_result",
              refID: id,
              payload: {
                outcome_id: outcomeID,
                part_id: id,
                message_id: messageID,
                tool: part.tool,
                outcome: outcome.outcome,
                ...(outcome.outcome === "completed" && outcome.title ? { title: outcome.title } : {}),
                ...(outcome.outcome === "failed" && outcome.failure?.kind ? { error_kind: outcome.failure.kind } : {}),
                ...(repeatGuard ? { repeat_guard: repeatGuard } : {}),
                ...(capabilityRevealTools > 0 ? { capability_reveal_tools: capabilityRevealTools } : {}),
                ...(toolDurationMs !== undefined ? { duration_ms: toolDurationMs } : {}),
              },
              timeCreated: time,
            })
            wrotePart = true
          }
        }
        const canonicalOrderKey = timelinePartOrderKey({ id, timeCreated: existingToolRequest?.time_created ?? time })
        assertProvidedPartOrderKey(canonicalOrderKey)
        outputPart = projectToolPartInTransaction(
          db,
          existingToolRequest ?? db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, id)).get()!,
        )!
        outputPart = { ...outputPart, orderKey: canonicalOrderKey }
        if (outcome && !options.copiedTool) {
          settleMcpAppsInTransaction(db, { sessionID, messageID }, { tool: outputPart, result: mcpAppResult })
        }
        if (wrotePart && publishAfterCommit) publishPartUpdated()
        return
      }
      if (existingToolRequest) throw new ImmutableContentError(`Part identity ${id} is occupied by an immutable Tool request fact`, "immutable_tool_request")
      const parent = message.data as { role?: string; time?: { completed?: number } }
      const created = existingPart?.timeCreated ?? importedTime ??
        (parent.role === "user" ? nextUserPartCreated(db, messageID, id, time) : time)
      const canonicalOrderKey = timelinePartOrderKey({ id, timeCreated: created })
      assertProvidedPartOrderKey(canonicalOrderKey)
      outputPart = {
        ...part,
        orderKey: canonicalOrderKey,
      } as Message.Part
      if (existingPart && jsonEquivalent(existingPart.data, data)) return
      if (options.snapshot && existingPart && parent.role === "user") {
        throw new ImmutableContentError(`Snapshot conflicts with user Part ${id}`)
      }
      if (parent.role === "user") assertTaskRootMessageMutable(db, messageID, options.operation)
      if (parent.role === "assistant" && parent.time?.completed !== undefined) {
        const isCheckpointAppend =
          options.completedCompactionCheckpoint === true &&
          part.type === "compaction" &&
          existingPart === undefined
        if (!isCheckpointAppend && !acceptedToolResult) {
          throw new ImmutableContentError(`Part ${id} is immutable after assistant completion`)
        }
      }
      if (existingPart) {
        const current = existingPart.data as { type?: string }
        if (!(["text", "reasoning"].includes(current.type ?? "") && current.type === part.type)) {
          throw new ImmutableContentError(`Non-streaming Part ${id} is immutable`)
        }
      }
      if (!acceptedToolResult) {
        assertTaskRootAssistantActivationFenceInTransaction(db, {
          assistantMessageID: messageID,
          now: time,
        })
      }
      const isNewPart = existingPart === undefined
      db.insert(PartTable)
        .values({
          id,
          message_id: messageID,
          time_created: created,
          data: data as PartData,
        })
        .onConflictDoUpdate({ target: PartTable.id, set: { data: data as PartData } })
        .run()
      ConversationHistory.syncPartInTransaction(db, {
        partID: id,
        messageID,
        sessionID,
        messageData: message.data,
        partData: data as PartData,
        isNewPart,
      })
      if (isNewPart && part.type === "compaction") {
        SessionEventLog.appendInTransaction(db, {
          sessionID,
          kind: "compaction_checkpoint",
          refID: id,
          payload: {
            part_id: id,
            message_id: messageID,
            auto: part.auto,
            ...(part.overflow !== undefined ? { overflow: part.overflow } : {}),
            ...(part.anchor_id ? { anchor_id: part.anchor_id } : {}),
            ...(part.tail_start_id ? { tail_start_id: part.tail_start_id } : {}),
          },
          timeCreated: time,
        })
      }
      wrotePart = true
      if (publishAfterCommit) publishPartUpdated()
    }
    if (transaction) write(transaction)
    else withMutationTransaction(write)
    return { outputPart, wrotePart }
  }

  /**
   * Synchronous Part writer for a caller-owned transaction. Composite fact
   * commits use this instead of invoking the async public wrapper from a
   * SQLite transaction callback. Validation, monotonicity, and publication
   * remain owned by the same updatePartRow implementation.
   */
  export function writePartInTransaction(
    db: Database.TxOrDb,
    part: Message.Part,
    options: TransactionPartWriteOptions = { publish: true },
  ): { outputPart: Message.Part; wrotePart: boolean } {
    Database.requireActiveTransaction("Session.writePartInTransaction")
    return updatePartRow(part, options, db)
  }

  function writeMessageSourcesInTransaction(
    db: Database.TxOrDb,
    input: { sessionID: string; messageID: string; sources: readonly Message.SourcePayload[] },
    settledToolPartID?: string,
  ): Message.SourcePart[] {
    const matching = MessageStore.sourcePartsInTransaction(db, input, input.sources.map(source => source.sourceId))
    const existing = new Set(matching.map(part => `${part.type}\0${part.sourceId}`))
    const created: Message.SourcePart[] = []
    for (const source of input.sources) {
      const key = `${source.type}\0${source.sourceId}`
      if (existing.has(key)) continue
      const { outputPart } = updatePartRow({
        ...source, id: Identifier.ascending("part"), sessionID: input.sessionID, messageID: input.messageID,
        ...(settledToolPartID !== undefined ? { toolPartID: settledToolPartID } : {}),
      }, { publish: true, settledToolPartID }, db)
      created.push(outputPart as Message.SourcePart)
      existing.add(key)
    }
    return created
  }

  /** Provider citations share the same source identity writer as Tool results. */
  export async function persistMessageSources(input: {
    sessionID: string; messageID: string; sources: readonly unknown[]
  }): Promise<Message.SourcePart[]> {
    const sources = input.sources.map((source) => Message.SourcePayload.parse(source))
    return withMutationTransaction((db) => writeMessageSourcesInTransaction(db, { ...input, sources }))
  }

  /** Settle the complete result of one accepted Tool invocation in one commit. */
  export async function persistCompletedToolResult(input: {
    tool: Message.ToolPart
    mcpAppResult?: unknown
    display?: readonly unknown[]
    sources?: readonly unknown[]
    publications?: unknown
    signal?: AbortSignal
    expectedResultAttemptID?: string
  }): Promise<{ tool: Message.ToolPart; parts: Message.Part[] }> {
    const tool = Message.ToolPart.parse(input.tool)
    if (tool.state.status !== "completed") throw new HostProcessingFaultError("Completed Tool result required")
    const publications =
      input.publications === undefined ? [] : z.array(InteractiveArtifactRecord).parse(input.publications)
    if (publications.length) input.signal?.throwIfAborted()
    const display = (input.display ?? []).map((candidate, index) => {
      const part = Message.InteractiveArtifactPart.parse(candidate)
      const record = publications[index]
      if (!record) return part
      if (
        record.sessionID !== tool.sessionID ||
        record.messageID !== tool.messageID ||
        record.mcpToolCallID !== undefined ||
        record.id !== interactivePublicationID(tool.id, index) ||
        part.artifactID !== record.id
      )
        throw new HostProcessingFaultError(`Interactive publication does not match Tool request ${tool.id}`)
      return { ...part, id: Identifier.deterministic("part", `interactive-display\0${record.id}`) }
    })
    if (publications.length && publications.length !== display.length)
      throw new HostProcessingFaultError(`Interactive publication count does not match Tool request ${tool.id}`)
    const sources = (input.sources ?? []).map((source) => Message.SourcePayload.parse(source))
    for (const part of display) {
      if (part.sessionID !== tool.sessionID || part.messageID !== tool.messageID) {
        throw new HostProcessingFaultError(`Tool result display Part ${part.id} belongs to a different Message or Session`)
      }
      if (part.toolPartID !== undefined && part.toolPartID !== tool.id) {
        throw new HostProcessingFaultError(`Tool result display Part ${part.id} belongs to a different Tool invocation`)
      }
    }
    return withMutationTransaction((db) => {
      if (publications.length) input.signal?.throwIfAborted()
      if (input.expectedResultAttemptID !== undefined) {
        const receipt = completedToolExecutionResult(db, tool)
        if (receipt?.attemptID !== input.expectedResultAttemptID) {
          throw new HostProcessingFaultError(`Tool ${tool.id} recovered result identity changed before commit`)
        }
        const outcome = db.select({ data: ToolPartOutcomeTable.data }).from(ToolPartOutcomeTable)
          .where(eq(ToolPartOutcomeTable.request_part_id, tool.id)).get()
        if (outcome?.data.outcome === "completed" && outcome.data.resultAttemptID === receipt.attemptID) {
          const request = db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, tool.id)).get()!
          const completed = projectToolPartInTransaction(db, request)!
          settleMcpAppsInTransaction(db, completed, { tool: completed, result: receipt.value })
          return { tool: completed, parts: [] }
        }
      }
      for (const record of publications) insertInteractiveArtifactInTransaction(db, record)
      const completed = updatePartRow(tool, { publish: true, mcpAppResult: input.mcpAppResult }, db).outputPart as Message.ToolPart
      const parts: Message.Part[] = []
      for (const part of display) {
        const written = updatePartRow({ ...part, toolPartID: tool.id }, { publish: true, settledToolPartID: tool.id }, db)
        if (written.wrotePart) parts.push(written.outputPart)
      }
      if (sources.length) {
        parts.push(...writeMessageSourcesInTransaction(db, {
          sessionID: tool.sessionID, messageID: tool.messageID, sources,
        }, tool.id))
      }
      SkillAttribution.record(db, completed)
      return { tool: completed, parts }
    })
  }

  /** Atomically publish one Part update and its parent Message update while a
   * caller-owned durable fence is valid. `beforeWrite` validates the exact
   * owner inside the writer transaction; `afterWrite` may consume that owner
   * only after both Session facts have been accepted by their canonical
   * writers. */
  export function updateMessageAndPartWithCommit(
    input: { info: Message.Info; part: Message.Part },
    beforeWrite: (db: Database.TxOrDb) => void,
    afterWrite?: (db: Database.TxOrDb) => void,
  ): { info: Message.VisibleInfo; part: Message.Part } {
    const info = Message.Info.parse(input.info)
    const part = Message.Part.parse(input.part)
    assertPartOwner(info, part)
    let persistedInfo!: Message.VisibleInfo
    let persistedPart!: Message.Part
    withMutationTransaction((db) => {
      beforeWrite(db)
      persistedPart = writePartInTransaction(db, part, { publish: true }).outputPart
      persistedInfo = upsertMessageRow(info, { publishCreated: true, publishUpdated: true })
      afterWrite?.(db)
    })
    return { info: persistedInfo, part: persistedPart }
  }

  async function updatePartImpl(part: Message.Part, signal?: AbortSignal, external = false) {
    signal?.throwIfAborted()
    const publishAfterCommit = Database.hasActiveTransaction()
    const { outputPart, wrotePart } = updatePartRow(part, { publish: true, external })
    // SSE (Server-Sent Events) stream deltas depend on the part-created
    // event already being visible to live subscribers. Outside an existing
    // DB transaction, publish and await that event before callers emit
    // message.part.delta. Inside a transaction, keep the post-commit effect
    // boundary so observers never see uncommitted parts.
    if (wrotePart && !publishAfterCommit) {
      const messageOrderKey = timelineMessageOrderKey({
        info: {
          id: outputPart.messageID,
          time: {
            created: Database.use((db) => {
              const row = db
                .select({ timeCreated: MessageTable.time_created })
                .from(MessageTable)
                .where(
                  and(eq(MessageTable.id, outputPart.messageID), eq(MessageTable.session_id, outputPart.sessionID)),
                )
                .get()
              if (!row) throw new NotFoundError({ message: `Message not found: ${outputPart.messageID}` })
              return row.timeCreated
            }),
          },
        },
      })
      await processorOwner.without(() =>
        Bus.publish(
          Message.Event.PartUpdated,
          {
            orderKey: messageOrderKey,
            part: outputPart as Message.VisiblePart,
          },
          { signal },
        ),
      )
    }
    signal?.throwIfAborted()
    return outputPart
  }

  export const editPart = fn(UpdatePartInput, async part => updatePartImpl(part, undefined, true))
  export const updatePart = fn(UpdatePartInput, async (part) => updatePartImpl(part))

  /** Persist and publish one streamed Part under its physical activity owner. */
  export function updatePartWithSignal(signal: AbortSignal, part: Message.Part): Promise<Message.Part> {
    return updatePartImpl(UpdatePartInput.parse(part), signal)
  }

  export const importSnapshot = fn(
    z.object({
      info: Info,
      messages: z.array(Message.WithParts).superRefine((messages, ctx) => {
        const seen = new Set<string>()
        for (const [index, { info }] of messages.entries()) {
          if (seen.has(info.id)) {
            ctx.addIssue({ code: "custom", path: [index, "info", "id"], message: "Duplicate message ID in session snapshot" })
          }
          seen.add(info.id)
        }
      }),
    }),
    async (input) => {
      withMutationTransaction((db) => {
        Project.assertDurableAdmissionOpen(db, input.info.projectID)
        assertSessionDeletionAdmissionInTransaction(db, input.info.id)
        const { id, projectID, parentID } = input.info
        if (parentID) {
          assertSessionDeletionAdmissionInTransaction(db, parentID)
          readLiveInTransaction(db, { sessionID: parentID, projectID })
        }
        assertMutationOwner(db, id, true)
        const owner = db.select().from(SessionTable).where(eq(SessionTable.id, id)).get()
        if (owner && (owner.project_id !== projectID || owner.parent_id !== (parentID ?? null))) {
          throw new HostProcessingFaultError(`Session snapshot ${id} cannot change its project or parent`)
        }
        // Existing imports may complete an open assistant through the normal
        // immutable content writer. Session metadata remains locally authoritative.
        if (owner && (owner.kind !== input.info.kind || owner.time_created !== input.info.time.created ||
          owner.slug !== input.info.slug || owner.directory !== input.info.directory)) {
          throw new HostProcessingFaultError(`Session snapshot ${id} conflicts with the persisted identity`)
        }
        if (!owner) db.insert(SessionTable).values(toRow(input.info)).run()

        for (const msg of input.messages) {
          if (msg.info.sessionID !== id) {
            throw new HostProcessingFaultError(`Message ${msg.info.id} does not belong to snapshot Session ${id}`)
          }
          writeMessageContent(db, msg, { publish: false, snapshot: true })
        }
      })
    },
  )

  // Deltas remain ephemeral live transport. The processor owns their content
  // accumulator and checkpoints full text through the existing Part writer
  // on its bounded streamed-Part cadence and at natural/failure boundaries.
  // Each delta carries the producer's complete field value so a subscriber
  // can resume across an unpersisted prefix. CLI and ACP consume the original
  // fragment; no additional text store or per-token transaction is needed.
  const UpdatePartDeltaInput = Message.Event.PartDelta.properties

  async function updatePartDeltaImpl(input: z.output<typeof UpdatePartDeltaInput>, signal?: AbortSignal) {
    signal?.throwIfAborted()
    await Bus.publish(Message.Event.PartDelta, input, { signal })
    signal?.throwIfAborted()
  }

  export const updatePartDelta = fn(UpdatePartDeltaInput, async (input) => updatePartDeltaImpl(input))

  /** Publish one ephemeral streamed delta under its physical activity owner. */
  export function updatePartDeltaWithSignal(
    signal: AbortSignal,
    input: z.output<typeof UpdatePartDeltaInput>,
  ): Promise<void> {
    return updatePartDeltaImpl(UpdatePartDeltaInput.parse(input), signal)
  }

  export const getUsage = fn(
    z.object({
      model: z.custom<Provider.Model>(),
      usage: z.custom<LanguageModelUsage>(),
      metadata: z.custom<ProviderMetadata>().optional(),
    }),
    (input) => {
      const safe = (value: number | null | undefined) => {
        if (!Number.isFinite(value) || Number(value) < 0) return 0
        return Number(value)
      }
      const inputTokens = safe(input.usage.inputTokens)
      const outputTokens = safe(input.usage.outputTokens)
      const reasoningTokens = safe(input.usage.outputTokenDetails?.reasoningTokens)
      const textOutputTokens = safe(input.usage.outputTokenDetails?.textTokens ?? outputTokens - reasoningTokens)
      const cacheReadInputTokens = safe(input.usage.inputTokenDetails?.cacheReadTokens)
      const cacheWriteInputTokens = safe(
        (input.usage.inputTokenDetails?.cacheWriteTokens ??
          input.metadata?.["anthropic"]?.["cacheCreationInputTokens"] ??
          (input.metadata?.["bedrock"] as any)?.["usage"]?.["cacheWriteInputTokens"] ??
          (input.metadata?.["venice"] as any)?.["usage"]?.["cacheCreationInputTokens"] ??
          0) as number,
      )

      // AI SDK 7 owns the provider-specific input convention and exposes the
      // normalized non-cache count. Only fall back to subtraction for adapters
      // that do not supply that detail.
      const adjustedInputTokens = safe(
        input.usage.inputTokenDetails?.noCacheTokens ?? inputTokens - cacheReadInputTokens - cacheWriteInputTokens,
      )

      const total = iife(() => {
        // Anthropic doesn't provide total_tokens, also ai sdk will vastly undercount if we
        // don't compute from components
        if (
          input.model.api.npm === "@ai-sdk/anthropic" ||
          input.model.api.npm === "@ai-sdk/amazon-bedrock" ||
          input.model.api.npm === "@ai-sdk/google-vertex/anthropic"
        ) {
          return adjustedInputTokens + textOutputTokens + reasoningTokens + cacheReadInputTokens + cacheWriteInputTokens
        }
        return safe(
          input.usage.totalTokens ??
            adjustedInputTokens + textOutputTokens + reasoningTokens + cacheReadInputTokens + cacheWriteInputTokens,
        )
      })

      const tokens = {
        total,
        input: adjustedInputTokens,
        output: textOutputTokens,
        reasoning: reasoningTokens,
        cache: {
          write: cacheWriteInputTokens,
          read: cacheReadInputTokens,
        },
      }

      const costInfo =
        input.model.cost?.experimentalOver200K && tokens.input + tokens.cache.read + tokens.cache.write > 200_000
          ? input.model.cost.experimentalOver200K
          : input.model.cost
      return {
        billing: {
          status: input.model.cost.available === true ? ("priced" as const) : ("unpriced" as const),
        },
        cost: safe(
          new Decimal(0)
            .add(new Decimal(tokens.input).mul(costInfo?.input ?? 0).div(1_000_000))
            .add(new Decimal(tokens.output).mul(costInfo.output).div(1_000_000))
            .add(new Decimal(tokens.cache.read).mul(costInfo.cache.read).div(1_000_000))
            .add(new Decimal(tokens.cache.write).mul(costInfo.cache.write).div(1_000_000))
            // Reasoning is an output-token subset. It is separated from text for
            // presentation, then charged once at the output rate.
            .add(new Decimal(tokens.reasoning).mul(costInfo.output).div(1_000_000))
            .toNumber(),
        ),
        tokens,
      }
    },
  )

  /**
   * Whether this Message is already a causal fact — activated, accepted as
   * task-root ingress, referenced by a protocol event, or continued by a
   * successor turn. Its persisted Parts are then frozen: continuation appends
   * new occurrences and never removes or rewrites what other facts cite.
   */
  export function isTaskRootCausalMessage(messageID: string, operation?: "appendContext"): boolean {
    return Database.use((db) => taskRootMessageIsImmutable(db, messageID, operation))
  }

  export class BusyError extends Error {
    constructor(public readonly sessionID: string) {
      super(`Session ${sessionID} is busy`)
    }
  }
}

export { Message } from "./message"
export { Todo } from "./todo"
export { SessionStatus } from "./status"
  function acceptedIngressMessage(db: Database.TxOrDb, messageID: string): boolean {
    return Boolean(db.select({ id: EngineTaskRootIngressTable.id }).from(EngineTaskRootIngressTable)
      .where(and(eq(EngineTaskRootIngressTable.source, "message"), eq(EngineTaskRootIngressTable.source_id, messageID))).get())
  }

  function protocolCausalMessage(db: Database.TxOrDb, messageID: string): boolean {
    return Boolean(db.select({ id: ProtocolEventTable.id }).from(ProtocolEventTable)
      .where(eq(sql`json_extract(${ProtocolEventTable.payload}, '$.inputMessageID')`, messageID)).get())
  }

  function taskRootMessageIsImmutable(db: Database.TxOrDb, messageID: string, operation?: "appendContext"): boolean {
    if (acceptedIngressMessage(db, messageID) || protocolCausalMessage(db, messageID)) return true
    const row = db.select({
      sessionID: MessageTable.session_id,
      activationID: sql<string | null>`json_extract(${MessageTable.data}, '$.activationID')`,
      copied: sql<number>`json_type(${MessageTable.data}, '$.copySources') IS NOT NULL`,
    }).from(MessageTable).where(eq(MessageTable.id, messageID)).get()
    if (row?.activationID) return true
    // A summary freezes the source text but does not admit a turn. Only a
    // prepared append to the original input may ignore that reference.
    const preparing = operation === "appendContext" && row && !row.copied
    return Boolean(db.select({ id: MessageTable.id }).from(MessageTable)
      .where(and(
        preparing ? eq(MessageTable.session_id, row.sessionID) : undefined,
        preparing ? sql`json_extract(${MessageTable.data}, '$.summary') IS NOT 1` : undefined,
        assistantAcceptsInputSql({ data: sql`${MessageTable.data}`, userMessageID: sql`${messageID}` }),
      )).limit(1).get())
  }

  function assertTaskRootMessageMutable(db: Database.TxOrDb, messageID: string, operation?: "appendContext"): void {
    if (taskRootMessageIsImmutable(db, messageID, operation)) {
      throw new Session.ImmutableContentError(`Task-root causal Message ${messageID} is immutable`, "immutable_message")
    }
  }
