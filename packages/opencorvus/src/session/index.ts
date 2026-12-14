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

import { Database, NotFoundError, eq, and, asc, gt, gte, isNull, desc, like, inArray, or, sql } from "../storage/db"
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
import { ProjectTable } from "../project/project.sql"
import { Project } from "../project/project"
import { sessionDirectoryFilterCondition } from "./directory-filter"
import { Log } from "../util/log"
import { Message } from "./message"
import { MessageCopyEvidence } from "./copy-evidence"
import { prepareInteractiveArtifactCopies } from "@/interactive-artifact/copy"
import { copyMessageInteractiveArtifactsInTransaction } from "@/interactive-artifact/persist"
import { AssistantDiagnostics } from "./assistant-diagnostics"
import { isSettledReplyToUserMessage } from "./completed-reply"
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
import type { RuntimeContextMetadata } from "@opencorvus-ai/transport-protocol"
import { SessionRuntimeContext } from "./runtime-context"
import { SystemPrompt } from "./system"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { FileTime } from "@/file/time"
import { dispatchLifecycleHook } from "@/hooks/runtime"
import { Instance } from "../project/instance"
import path from "path"
import { fn } from "@/util/fn"
import { FileDiff as SnapshotFileDiff } from "@/snapshot/types"
import { Filesystem } from "@/util/filesystem"

import type { Provider } from "@/provider/provider"
import { CapabilityRules } from "@/capability/rules"
import { iife } from "@/util/iife"
import { NamedError } from "@opencorvus-ai/util/error"
import { timelineMessageOrderKey, timelinePartOrderKey } from "@/timeline/order"
import { findNextInlineBase64DataUrl, inlineBase64DataUrlSnippet } from "@/util/inline-base64"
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
} from "@/engine/task-package-revision-binding"
import { ProjectMemory } from "@/memory/project-memory"
import { ConversationHistory } from "@/memory/conversation-history"
// Part-write invariant violations are deterministic Host faults: they are
// raised while the processor persists a streamed chunk, so the LLM activity
// runner must not treat them as an unknown-but-transient provider condition
// and retry an attempt whose tools have already executed.
import { HostProcessingFaultError } from "@/llm/host-fault"
import {
  equivalentToolOutcome,
  isToolRequestPartData,
  reconcileToolRequestFact,
  projectToolPartInTransaction,
  toolOutcomeData,
  toolOutcomePartIdentity,
  toolRequestData,
} from "./tool-part-facts"
import {
  assertTaskRootAssistantActivationFenceInTransaction,
} from "@/engine/task-root-fact-store"
import { EngineTaskRootIngressTable, EngineTaskTable } from "@/engine/engine.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { normalizeToolResult } from "./tool-result-normalization"
import { completedToolExecutionResult } from "./tool-outcome-facts"
import { toolResultControl, toolResultDisposition, type ToolResultDisposition } from "./tool-result-control"
import { SessionPromptOwner } from "./prompt/owner"
import { settleAbandonedProviderActivity } from "./provider-activity-facts"
import { assertSessionDeletionAdmissionInTransaction } from "./deletion-cleanup"
import { sessionDeletedInTransaction, sessionNotDeletedSql } from "./retention-read"
import { sideChatIdentity, SideChatSourceError } from "@/chat/side-chat-identity"
import { rightSidebarConversationExperience, rightSidebarConversationSelectedTaskID } from "@/chat/identity"
import { EffectiveConfig } from "@/config/effective"
import { CAPABILITY_REVEAL_RECEIPT_METADATA_KEY, CapabilityRevealReceiptV3 } from "@/capability/reveal-receipt"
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
  const TREE_QUERY_PAGE_SIZE = 64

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

  function stripNullValues(value: unknown): unknown {
    if (value === null || value === undefined) return undefined
    if (Array.isArray(value)) return value.map(stripNullValues)
    if (typeof value === "object") {
      const out: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
        const cleaned = stripNullValues(item)
        if (cleaned !== undefined) out[key] = cleaned
      }
      return out
    }
    return value
  }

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
        message.info.time.completed === undefined ||
        message.info.finish === "unknown"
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
        message.info.finish !== "unknown" &&
        isSettledReplyToUserMessage(message, message.info.parentID),
    )
    const acceptedInputs = new Set(
      msgs.slice(0, lastComplete + 1).flatMap((msg) =>
        msg.info.role === "assistant" ? Message.acceptedInputMessageIDs(msg.info) : [],
      ),
    )
    // A steering input can be created after the assistant Message starts
    // and still belong to its completed reply. Preserve that exact accepted
    // batch, rather than cutting it off at the assistant's creation order.
    const completedHistory = msgs.filter(
      (msg, index) => index <= lastComplete || (msg.info.role === "user" && acceptedInputs.has(msg.info.id)),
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

  export const TaskBoundSessionForkError = NamedError.create(
    "TaskBoundSessionForkError",
    z.object({ message: z.string(), sessionID: Identifier.schema("session"), taskID: Identifier.schema("task") }),
  )

  export const fork = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message").optional(),
      throughMessageID: Identifier.schema("message").optional(),
      purpose: SessionForkPurpose.optional(),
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
      if (!original) throw new Error("session not found")
      const purpose = input.purpose ?? "fork"
      const side = purpose === "side-chat"
      const subagent = purpose === "subagent"
      const requestedIsolation = input.isolation ?? "shared"
      if (side && requestedIsolation === "worktree") {
        throw new Error("Cannot open a side chat in an isolated worktree")
      }
      const { taskIDForSession } = await import("@/engine/task-session-lineage")
      const assertCopyOwnership = () => {
        if (side) return
        assertPublicSessionOperationAuthority(original, "session.fork")
        const taskID = taskIDForSession(original.id)
        if (taskID) {
          throw new TaskBoundSessionForkError({
            sessionID: original.id,
            taskID,
            message: "Task execution identity belongs to its dispatch. Use an independent side chat to copy this history.",
          })
        }
      }
      assertCopyOwnership()
      if (side && (sideChatIdentity(original.metadata) || original.time.archived)) {
        const reason = original.time.archived ? "archived" : "nested"
        throw new SideChatSourceError({
          sessionID: original.id,
          reason,
          message: `Cannot open a side chat from a ${reason} source.`,
        })
      }

      let msgs = await messages({ sessionID: input.sessionID })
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
        if (
          targetMsg.info.role === "assistant" &&
          (targetMsg.info.finish === "unknown" || targetMsg.info.time.completed === undefined)
        ) {
          throw new Error(
            `Cannot fork through incomplete assistant message ${input.throughMessageID}; wait for completion, abort the turn, or fork before its user message.`,
          )
        }
        const acceptedInputs = new Set(
          msgs.slice(0, targetIndex + 1).flatMap((msg) =>
            msg.info.role === "assistant" ? Message.acceptedInputMessageIDs(msg.info) : [],
          ),
        )
        const selected = msgs.filter(
          (msg, index) => index <= targetIndex || (msg.info.role === "user" && acceptedInputs.has(msg.info.id)),
        )
        msgs = closeSettledHelperDependencies(msgs, new Set(selected.map((m) => m.info.id)))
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
      }

      let createdWorktree: { name: string; branch: string; directory: string } | undefined
      if (requestedIsolation === "worktree" && !input.directory) {
        const { Worktree } = await import("@/worktree")
        createdWorktree = await Instance.provide({
          directory: original.directory,
          fn: () => Worktree.create({ name: `fork-${Slug.create()}` }),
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

        const rawOverlay = !subagent ? await EffectiveConfig.overlay({ sessionID: original.id }) : undefined
        const normalizedOverlay = rawOverlay ? Config.Overlay.parse(stripNullValues(rawOverlay) ?? {}) : undefined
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

        const initialTitle = side
          ? `Side chat · ${original.title}`
          : (input.title ?? Database.use((db) => nextForkedTitleInProject(db, original.projectID, original.title)))

        // A standalone conversation fork (`purpose: "fork"`) and a side conversation
        // (`purpose: "side-chat"`) are independent root Sessions (`parentID: undefined`),
        // preventing parent/child transcript cross-talk, ChildSessionConfigError, and
        // cascade deletion; only delegated child subagent forks (`purpose: "subagent"`)
        // carry the execution `parentID` edge. All commit in ONE transaction.
        const prepared = await prepareNext({
          directory: side ? original.directory : targetDirectory,
          parentID: subagent ? input.sessionID : undefined,
          kind: side ? "assistant" : original.kind,
          title: initialTitle,
          ...(side
            ? {
                permission: original.permission,
                metadata: { configOverlay: rawOverlay ?? {} },
              }
            : subagent
              ? {
                  ...(input.permission !== undefined ? { permission: input.permission } : {}),
                  metadata: {
                    ...(input.metadata ?? {}),
                    forkedCacheAffinityKey: resolveSessionCacheAffinityKey(original),
                  },
                }
              : {
                  permission: input.permission !== undefined ? input.permission : original.permission,
                  metadata: {
                    ...inheritedConversation,
                    ...(normalizedOverlay && Object.keys(normalizedOverlay).length > 0
                      ? { configOverlay: normalizedOverlay }
                      : {}),
                    ...(input.metadata ?? {}),
                  },
                }),
        })

        const idMap = new Map(msgs.map((msg) => [msg.info.id, Identifier.ascending("message")]))
        const partIDMaps = new Map(msgs.map((msg) => [msg.info.id,
          new Map(msg.parts.map((part) => [part.id, Identifier.ascending("part")])),
        ]))
        const allPartIDMap = new Map<string, string>()
        for (const map of partIDMaps.values()) {
          for (const [oldPartID, newPartID] of map) {
            allPartIDMap.set(oldPartID, newPartID)
          }
        }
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
          const partIDs = partIDMaps.get(msg.info.id)!
          const artifacts = prepareInteractiveArtifactCopies(msg.parts.flatMap(part =>
            part.type === "interactive-artifact" ? [part.artifactID] : []))
          artifactCopies.push({ sourceMessageID: msg.info.id, messageID: newID, artifacts })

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
          if (clonedInfo.role === "assistant") {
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
            let remappedPartInfo = partInfo
            if (
              part.type === "tool" &&
              part.tool === "capability_search" &&
              part.state.status === "completed" &&
              part.state.metadata &&
              part.state.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY] !== undefined
            ) {
              const parsedReceipt = CapabilityRevealReceiptV3.safeParse(
                part.state.metadata[CAPABILITY_REVEAL_RECEIPT_METADATA_KEY],
              )
              if (parsedReceipt.success) {
                const mappedOccurrence = idMap.get(parsedReceipt.data.occurrence_id)
                if (mappedOccurrence && mappedOccurrence !== parsedReceipt.data.occurrence_id) {
                  remappedPartInfo = {
                    ...partInfo,
                    state: {
                      ...part.state,
                      metadata: {
                        ...part.state.metadata,
                        [CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]: {
                          ...parsedReceipt.data,
                          occurrence_id: mappedOccurrence,
                        },
                      },
                    },
                  } as typeof partInfo
                }
              }
            }
            return {
              ...remappedPartInfo,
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
        for (const clone of clones) {
          for (const part of clone.parts) {
            if (part.type !== "compaction" || !part.covered_parts) continue
            part.covered_parts = part.covered_parts.map((entry) => {
              const targetID = copiedMessageID(entry.messageID, `Compaction Part ${part.id}`)
              return CompactionCoverage.copy(entry, msgs.find((msg) => msg.info.id === entry.messageID),
                clones.find((msg) => msg.info.id === targetID)!, partIDMaps.get(entry.messageID)!)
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
          assertCopyOwnership()
          assertSessionDeletionAdmissionInTransaction(db, original.id)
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
          const session = persistPreparedNextInTransaction(db, prepared)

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

          // Finish copied inputs before any assistant reference freezes them.
          // Source chronology remains authoritative even when causal dependency
          // order differs from Message creation order. All rows commit together.
          for (const role of ["user", "assistant"] as const) {
            for (const clone of clones) {
              if (clone.info.role !== role) continue
              persistMessageBundleRows(clone, undefined, undefined, undefined, { preserveCreated: true })
            }
          }
          copyMessageInteractiveArtifactsInTransaction(db, {
            projectID: Instance.project.id, sourceSessionID: original.id,
            sessionID: session.id, messages: artifactCopies,
          })

          // Inherit active post-checkpoint prompt-prefix baselines and latched
          // observation micro-compaction masks strictly after copied checkpoints
          // so system[0] and message projections remain byte-identical on turn 1.
          const sourceEvents = db
            .select()
            .from(SessionEventTable)
            .where(
              and(
                eq(SessionEventTable.session_id, original.id),
                inArray(SessionEventTable.kind, ["compaction_checkpoint", "session_control"]),
              ),
            )
            .orderBy(asc(SessionEventTable.seq))
            .all()
          let lastCopiedCompactionSeq = 0
          let nextUncopiedCompactionSeq = Number.POSITIVE_INFINITY
          for (const ev of sourceEvents) {
            if (ev.kind !== "compaction_checkpoint") continue
            if (allPartIDMap.has(ev.ref_id)) {
              lastCopiedCompactionSeq = ev.seq
            } else if (ev.seq > lastCopiedCompactionSeq && nextUncopiedCompactionSeq === Number.POSITIVE_INFINITY) {
              nextUncopiedCompactionSeq = ev.seq
            }
          }
          const latestSkillBaselines = new Map<string, (typeof sourceEvents)[number]>()
          let latestMemoryBaseline: (typeof sourceEvents)[number] | undefined
          const remappedMicroCompactionReceipts: Record<string, unknown> = {}
          for (const ev of sourceEvents) {
            if (ev.kind !== "session_control") continue
            if (ev.seq <= lastCopiedCompactionSeq || ev.seq >= nextUncopiedCompactionSeq) continue
            const controlKind = ev.payload.control_kind
            if (controlKind === SessionRuntimeContext.SKILL_BASELINE_CONTROL_KIND) {
              latestSkillBaselines.set(ev.ref_id, ev)
            } else if (controlKind === "project_memory_baseline") {
              latestMemoryBaseline = ev
            } else if (controlKind === SessionObservationMicroCompactor.CONTROL_KIND) {
              const rawReceipts = ev.payload.receipts
              if (rawReceipts && typeof rawReceipts === "object" && !Array.isArray(rawReceipts)) {
                for (const [oldPartID, receipt] of Object.entries(rawReceipts as Record<string, unknown>)) {
                  const newPartID = allPartIDMap.get(oldPartID)
                  if (newPartID) {
                    if (receipt && typeof receipt === "object" && !Array.isArray(receipt)) {
                      const rec = receipt as Record<string, unknown>
                      const oldSourceMsgID = typeof rec.sourceMessageID === "string" ? rec.sourceMessageID : undefined
                      const newSourceMsgID = oldSourceMsgID ? idMap.get(oldSourceMsgID) : undefined
                      remappedMicroCompactionReceipts[newPartID] = newSourceMsgID
                        ? { ...rec, sourceMessageID: newSourceMsgID }
                        : rec
                    } else {
                      remappedMicroCompactionReceipts[newPartID] = receipt
                    }
                  }
                }
              }
            }
          }
          for (const baseline of latestSkillBaselines.values()) {
            SessionEventLog.appendInTransaction(db, {
              sessionID: session.id,
              kind: "session_control",
              refID: baseline.ref_id,
              payload: baseline.payload,
              timeCreated: session.time.created,
            })
          }
          if (latestMemoryBaseline && Project.samePath(session.directory, original.directory)) {
            SessionEventLog.appendInTransaction(db, {
              sessionID: session.id,
              kind: "session_control",
              refID: latestMemoryBaseline.ref_id,
              payload: latestMemoryBaseline.payload,
              timeCreated: session.time.created,
            })
          }
          if (Object.keys(remappedMicroCompactionReceipts).length > 0) {
            SessionEventLog.appendInTransaction(db, {
              sessionID: session.id,
              kind: "session_control",
              refID: `fork-micro-compaction:${original.id}`,
              payload: {
                control_kind: SessionObservationMicroCompactor.CONTROL_KIND,
                inherited_from_session_id: original.id,
                newly_masked_count: Object.keys(remappedMicroCompactionReceipts).length,
                total_masked_count: Object.keys(remappedMicroCompactionReceipts).length,
                receipts: remappedMicroCompactionReceipts,
              },
              timeCreated: session.time.created,
            })
          }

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
          FileTime.copySession(original.id, forkedSession.id)
        }
        return forkedSession
      } catch (error) {
        if (createdWorktree) {
          const { Worktree } = await import("@/worktree")
          await Instance.provide({
            directory: original.directory,
            fn: () => Worktree.remove({ directory: createdWorktree!.directory }),
          }).catch(() => undefined)
        }
        throw error
      }
    },
  )

  export const touch = fn(Identifier.schema("session"), async (sessionID) => {
    const now = Date.now()
    Database.immediateTransaction((db) => {
      assertSessionDeletionAdmissionInTransaction(db, sessionID)
      const row = db
        .update(SessionTable)
        .set({ time_updated: now })
        .where(eq(SessionTable.id, sessionID))
        .returning()
        .get()
      if (!row) throw new NotFoundError({ message: `Session not found: ${sessionID}` })
      const info = fromRow(row)
      Bus.publishOwnedInTransaction(Event.Updated, { info })
    })
  })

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
      metadata: input.metadata,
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

  export async function prepareNext(input: PrepareNextInput) {
    if (input.parentID) {
      const lineage = await lineageInProject({ sessionID: input.parentID, projectID: Instance.project.id })
      const { SessionPromptState } = await import("./prompt/state")
      SessionPromptState.assertSessionCreationAllowed(lineage.map((session) => session.id))
    }
    return preparedNextInfo(input)
  }

  /** Persist one exact prepared Session in the caller's active transaction.
   * This is the sole physical insert/event authority; domain find-or-create
   * operations may reserve a writer and call it without opening a second
   * transaction around their identity read. */
  export function persistPreparedNextInTransaction(db: Database.TxOrDb, result: Info): Info {
    Project.assertDirectoryOwnerAdmissionOpen(db, result.projectID, result.directory)
    assertSessionDeletionAdmissionInTransaction(db, result.id)
    if (result.parentID) assertSessionDeletionAdmissionInTransaction(db, result.parentID)
    db.insert(SessionTable).values(toRow(result)).run()
    log.info("created", result)
    Bus.publishOwnedInTransaction(Event.Created, { info: result })
    Bus.publishOwnedInTransaction(Event.Updated, { info: result })
    return result
  }

  /** Persist one exact prepared Session in its own transaction. */
  export function persistPreparedNext(result: Info): Info {
    return Database.immediateTransaction((db) => persistPreparedNextInTransaction(db, result))
  }

  export async function createNext(input: Parameters<typeof prepareNext>[0]) {
    const created = await persistPreparedNext(await prepareNext(input))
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

  async function lineageInProject({ sessionID, projectID }: z.output<typeof SessionProjectInput>): Promise<Info[]> {
    const lineage: Info[] = []
    let current = await getInProject({ sessionID, projectID })
    for (let hops = 0; ; hops++) {
      lineage.push(current)
      if (!current.parentID) return lineage
      if (hops >= 63) {
        throw new Error(`Session parent chain for ${sessionID} exceeds 64 hops`)
      }
      current = await getInProject({ sessionID: current.parentID, projectID })
    }
  }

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

  export const assertLineageInProject = fn(SessionProjectInput, async ({ sessionID, projectID }) => {
    return (await lineageInProject({ sessionID, projectID }))[0]
  })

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

  function assertNoStoredConfigOverlayNull(value: unknown, path = "configOverlay"): void {
    if (value === null) {
      throw new Error(
        `Stored session overlay contains a null at ${path}; ` +
          `configOverlay must be normalized before it is persisted.`,
      )
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        assertNoStoredConfigOverlayNull(child, `${path}.${key}`)
      }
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

  export function mergeMetadataInTransaction(db: Database.TxOrDb, input: z.output<typeof MetadataPatchInput>): Info {
    Database.requireActiveTransaction("Session.mergeMetadataInTransaction")
    assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
    const row = db.select().from(SessionTable).where(eq(SessionTable.id, input.sessionID)).get()
    if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
    const current = (row.metadata ?? {}) as Record<string, unknown>
    const next = { ...current, ...input.patch }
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

  type PreparedConfigOverlayMerge = { commitInTransaction(db: Database.TxOrDb): Info }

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
    patch: z.output<typeof MergeConfigOverlayInput>["patch"]
  }): Promise<PreparedConfigOverlayMerge> {
        const initialRow = Database.use((db) =>
          db
            .select()
            .from(SessionTable)
            .where(and(eq(SessionTable.id, input.sessionID), eq(SessionTable.project_id, input.projectID)))
            .get(),
        )
        if (!initialRow) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
        const initialSession = fromRow(initialRow)
        assertConfigurableRoot(initialSession)
        const stored = (initialRow.metadata as Record<string, unknown> | null | undefined)?.configOverlay ?? {}
        assertNoStoredConfigOverlayNull(stored)
        const current = Config.Overlay.parse(stored)
        const owningProject = Project.get(input.projectID)
        if (!owningProject) throw new NotFoundError({ message: `Project not found: ${input.projectID}` })
        const capabilityProjectDirectory = owningProject.worktree
        const baseConfig = await Instance.provideProjectIdentity({
          directory: capabilityProjectDirectory,
          fn: () => Config.get(),
        })
        const { nextOverlay, effective } = Config.previewOverlayUpdate(baseConfig, current, input.patch)
        const currentProfileID = Config.mergeOverlay(baseConfig, current).prompt_profile.active
        const nextProfileID = effective.prompt_profile.active
        assertNoStoredConfigOverlayNull(nextOverlay)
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
        if (input.patch.skill_mounts !== undefined || currentProfileID !== nextProfileID) {
          const { PromptProfileResolver } = await import("@/expert-squad/prompt-profile-resolver")
          await PromptProfileResolver.assertSkillMountConfig({
            projectDirectory: capabilityProjectDirectory,
            config: effective,
            packageRevision: initialTask ? requireTaskResolvedPackageRevision(initialTask.id) : undefined,
          })
        }
        return {
          commitInTransaction(db: Database.TxOrDb): Info {
          assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
          const row = db
            .select()
            .from(SessionTable)
            .where(and(eq(SessionTable.id, input.sessionID), eq(SessionTable.project_id, input.projectID)))
            .get()
          if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
          assertConfigurableRoot(fromRow(row))
          const transactionStored = (row.metadata as Record<string, unknown> | null | undefined)?.configOverlay ?? {}
          assertNoStoredConfigOverlayNull(transactionStored)
          if (JSON.stringify(Config.Overlay.parse(transactionStored)) !== JSON.stringify(current)) {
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

  export const mergeConfigOverlayInProject = fn(
    MergeConfigOverlayInput.extend({
      projectID: z.string().min(1),
    }),
    async (input) => {
      const lockKey = `${input.projectID}:${input.sessionID}`
      return withKeyedLock(configOverlayLocks, lockKey, async () => {
        const prepared = await prepareConfigOverlayMergeInProject(input)
        return Database.immediateTransaction((db) => prepared.commitInTransaction(db))
      })
    },
  )

  export const mergeConfigOverlay = fn(MergeConfigOverlayInput, async (input) => {
    return mergeConfigOverlayInProject({ ...input, projectID: Instance.project.id })
  })

  export const setArchived = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      time: z.number().nullable(),
    }),
    async (input) => {
      const pauseGoal = input.time !== null
        ? (await import("@/continuous-goal/store")).pauseContinuousGoalForArchive
        : undefined
      return Database.immediateTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        pauseGoal?.({ sessionID: input.sessionID })
        const row = db
          .update(SessionTable)
          .set({ time_archived: input.time, time_updated: Date.now() })
          .where(eq(SessionTable.id, input.sessionID))
          .returning()
          .get()
        if (!row) throw new NotFoundError({ message: `Session not found: ${input.sessionID}` })
        const info = fromRow(row)
        Bus.publishOwnedInTransaction(Event.Updated, { info, archiveUpdated: true })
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
      limit: z.number().optional(),
    }),
    async (input) => {
      const result = [] as Message.WithParts[]
      for await (const msg of MessageStore.stream(input.sessionID)) {
        if (input.limit && result.length >= input.limit) break
        result.push(msg)
      }
      result.reverse()
      return SessionObservationMicroCompactor.projectLatchedReceipts(input.sessionID, result)
    },
  )

  /**
   * Observe one exact assistant-message fact for fact-check binding.
   *
   * Completion belongs to the addressed message rather than to a mutable
   * Session lifecycle projection. `contentHash` is SHA-256 (Secure Hash
   * Algorithm 256-bit) over the exact canonical text supplied to fact-check.
   * The parent user message supplies the worker-turn descriptor reference
   * that authored this response.
   */
  export const snapshotAssistantMessage = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message"),
    }),
    async (
      input,
    ): Promise<{
      finished: boolean
      messageID?: string
      contentHash?: string
      agentID?: string
      workerTurnDescriptor?: { id: string; hash: string }
      reason?:
        | "message_missing"
        | "message_not_assistant"
        | "assistant_incomplete"
        | "assistant_parent_missing"
        | "worker_descriptor_reference_missing"
    }> => {
      const message = await MessageStore.get(input).catch((error) => {
        if (NotFoundError.isInstance(error as Error)) return undefined
        throw error
      })
      if (!message) return { finished: false, reason: "message_missing" }
      const assistant = message.info
      if (assistant.role !== "assistant") return { finished: false, reason: "message_not_assistant" }
      if (assistant.time.completed === undefined) {
        return { finished: false, reason: "assistant_incomplete" }
      }
      if (!assistant.parentID) return { finished: false, reason: "assistant_parent_missing" }
      const source = await MessageStore.get({ sessionID: input.sessionID, messageID: assistant.parentID }).catch(
        (error) => {
          if (NotFoundError.isInstance(error as Error)) return undefined
          throw error
        },
      )
      if (!source) return { finished: false, reason: "assistant_parent_missing" }
      if (source.info.role !== "user") return { finished: false, reason: "assistant_parent_missing" }
      const descriptorValue = source.info.extra?.workerTurnDescriptor
      if (!descriptorValue || typeof descriptorValue !== "object" || Array.isArray(descriptorValue)) {
        return { finished: false, reason: "worker_descriptor_reference_missing" }
      }
      const descriptor = descriptorValue as { id?: unknown; hash?: unknown }
      if (typeof descriptor.id !== "string" || typeof descriptor.hash !== "string") {
        return { finished: false, reason: "worker_descriptor_reference_missing" }
      }
      const { canonicalAssistantMessageContent } = await import("./assistant-message-content")
      const content = canonicalAssistantMessageContent(message.parts)
      return {
        finished: true,
        messageID: assistant.id,
        contentHash: content.hash,
        agentID: assistant.agent,
        workerTurnDescriptor: { id: descriptor.id, hash: descriptor.hash },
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
    const conditions: SQL[] = [sessionNotDeletedSql(SessionTable.id)]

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
  export const tree = fn(Identifier.schema("session"), async (sessionID) => {
    return treeInProject({ sessionID, projectID: Instance.project.id })
  })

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
    const queue: string[] = [input.sessionID]
    const seen = new Set(ids)
    while (queue.length > 0) {
      const parentIDs = queue.splice(0, TREE_QUERY_PAGE_SIZE)
      let cursor: { timeCreated: number; id: string } | undefined
      while (true) {
        const children = db
          .select({ id: SessionTable.id, timeCreated: SessionTable.time_created })
          .from(SessionTable)
          .where(
            and(
              eq(SessionTable.project_id, input.projectID),
              inArray(SessionTable.parent_id, parentIDs),
              cursor
                ? or(
                    gt(SessionTable.time_created, cursor.timeCreated),
                    and(eq(SessionTable.time_created, cursor.timeCreated), gt(SessionTable.id, cursor.id)),
                  )
                : undefined,
            ),
          )
          .orderBy(SessionTable.time_created, SessionTable.id)
          .limit(TREE_QUERY_PAGE_SIZE)
          .all()
        input.observePage?.({ stage: "children", inputCount: parentIDs.length, rowCount: children.length })
        for (const child of children) {
          const childID = child.id
          if (seen.has(childID)) throw new Error(`Session tree cycle detected at ${childID}`)
          seen.add(childID)
          ids.push(childID)
          queue.push(childID)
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
      for (const row of deleted) {
        if (row.directory) deletedDirs.set(row.id, row.directory)
      }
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
        try {
          SystemPrompt.clearSession(sessionID)
          FileTime.clearSession(sessionID)
          await BackgroundProcessRegistry.disposeSession(sessionID).catch(() => undefined)
          await PersistentShellRegistry.disposeSession(sessionID).catch(() => undefined)
          await FileCheckpoints.clearSession(sessionID).catch(() => undefined)
          void dispatchLifecycleHook({
            name: "session.end",
            projectDir: deletedDirs.get(sessionID),
            input: { sessionID },
            output: {},
          }).catch(() => undefined)
          SessionStatusLifecycle.release(sessionID)
        } finally {
          await SessionPromptState.release(sessionID)
        }
      }
    })
    return deletedCount
  }

  export const childrenInProject = fn(
    z.object({
      parentID: Identifier.schema("session"),
      projectID: z.string().min(1),
    }),
    async ({ parentID, projectID }) => {
      const rows = Database.use((db) =>
        db
          .select()
          .from(SessionTable)
          .where(and(eq(SessionTable.project_id, projectID), eq(SessionTable.parent_id, parentID), sessionNotDeletedSql(SessionTable.id)))
          .all(),
      )
      return rows.map(fromRow)
    },
  )

  function messageWithPersistedCreated(msg: Message.Info, timeCreated: number): Message.VisibleInfo {
    const persisted = {
      ...msg,
      time: {
        ...msg.time,
        created: timeCreated,
      },
    } as Message.Info
    const orderKey = timelineMessageOrderKey({ info: persisted })
    if (typeof msg.orderKey === "string" && msg.orderKey.length > 0 && msg.orderKey !== orderKey) {
      throw new Error(
        `Session.updateMessage: message ${msg.id} orderKey drift between payload and persisted row: payload=${msg.orderKey}, persisted=${orderKey}, payloadCreated=${msg.time.created}, persistedCreated=${timeCreated}`,
      )
    }
    return { ...persisted, orderKey } as Message.VisibleInfo
  }

  function jsonEquivalent(left: unknown, right: unknown) {
    return isDeepStrictEqual(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)))
  }

  function upsertMessageRow(
    msg: Message.Info,
    options: {
      publishCreated: boolean
      publishUpdated: boolean
      preserveCreated?: true
    },
    commit?: (db: Database.TxOrDb) => void,
  ): Message.VisibleInfo {
    let persisted: Message.VisibleInfo | undefined
    Database.immediateTransaction((db) => {
      assertSessionDeletionAdmissionInTransaction(db, msg.sessionID)
      const existing = db
        .select({ time_created: MessageTable.time_created, data: MessageTable.data })
        .from(MessageTable)
        .where(eq(MessageTable.id, msg.id))
        .get()
      const latestSessionMessage = existing || options.preserveCreated
        ? undefined
        : db
            .select({ timeCreated: MessageTable.time_created })
            .from(MessageTable)
            .where(eq(MessageTable.session_id, msg.sessionID))
            .orderBy(desc(MessageTable.time_created), desc(MessageTable.id))
            .limit(1)
            .get()
      const persistedCreated = existing?.time_created ?? Math.max(
        msg.time.created,
        latestSessionMessage ? latestSessionMessage.timeCreated + 1 : msg.time.created,
      )
      const persistedMessage = messageWithPersistedCreated(msg, persistedCreated)
      let allowAcceptedActivitySettlement = false
      if (existing) {
        const prior = Message.Info.parse({
          ...existing.data,
          id: msg.id,
          sessionID: msg.sessionID,
        })
        if (prior.role === "assistant" && prior.time.completed !== undefined) {
          const { id: _id, sessionID: _sessionID, ...nextData } = persistedMessage
          if (!jsonEquivalent(existing.data, nextData)) {
            throw new Error(`Completed assistant Message ${msg.id} is immutable`)
          }
          persisted = messageWithPersistedCreated(prior, existing.time_created)
          PermissionAuthority.retireMessageContinuations({ sessionID: msg.sessionID, messageID: msg.id })
          return
        }
        if (prior.role === "assistant" && persistedMessage.role === "assistant") {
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
            sessionID: prior.sessionID,
            role: prior.role,
            author: prior.author,
            parentID: prior.parentID,
            acceptedInputMessageIDs: Message.acceptedInputMessageIDs(prior),
            activationID: prior.activationID,
            agent: prior.agent,
            modelID: prior.modelID,
            providerID: prior.providerID,
          }
          const nextIdentity = {
            sessionID: persistedMessage.sessionID,
            role: persistedMessage.role,
            author: persistedMessage.author,
            parentID: persistedMessage.parentID,
            acceptedInputMessageIDs: Message.acceptedInputMessageIDs(persistedMessage),
            activationID: persistedMessage.activationID,
            agent: persistedMessage.agent,
            modelID: persistedMessage.modelID,
            providerID: persistedMessage.providerID,
          }
          if (effectBound && !jsonEquivalent(priorIdentity, nextIdentity)) {
            throw new Error(`Assistant Message ${msg.id} effect causal/model identity is immutable`)
          }
        }
        const { id: _id, sessionID: _sessionID, ...nextData } = persistedMessage
        if (!jsonEquivalent(existing.data, nextData) && prior.role === "user") {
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
      persisted = persistedMessage
      const time_created = persistedMessage.time.created
      const { id, sessionID, ...data } = persistedMessage
      db.insert(MessageTable)
        .values({
          id,
          session_id: sessionID,
          time_created,
          data,
        })
        .onConflictDoUpdate({ target: MessageTable.id, set: { data } })
        .run()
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
      commit?.(db)
      if (persistedMessage.role === "assistant" && persistedMessage.time.completed !== undefined) {
        PermissionAuthority.retireMessageContinuations({ sessionID, messageID: id })
      }
      if (options.publishCreated && !existing) {
        Bus.publishOwnedInTransaction(Message.Event.Created, { info: persistedMessage })
      }
      if (options.publishUpdated) {
        Bus.publishOwnedInTransaction(Message.Event.Updated, { info: persistedMessage })
      }
    })
    if (!persisted) throw new Error(`Session message ${msg.id} was not persisted`)
    return persisted
  }

  export const updateMessage = fn(Message.Info, async (msg) => {
    return upsertMessageRow(msg, { publishCreated: true, publishUpdated: true })
  })

  /** Close a recovered assistant from its current complete invocation facts.
   * The caller holds the existing physical Prompt owner through model handoff. */
  export function completeRecoveredToolMessage(input: {
    sessionID: string
    messageID: string
    owner: SessionPromptOwner.Authority
  }): { status: "waiting" | "settled" | "completed"; info: Message.Assistant; disposition: ToolResultDisposition } {
    return Database.immediateTransaction((db) => {
      const owner = SessionPromptOwner.currentInTransaction(db, input.sessionID)
      if (input.owner.session_id !== input.sessionID || owner?.generation !== input.owner.generation) {
        throw new HostProcessingFaultError(`Session ${input.sessionID} permission recovery owner changed before settlement`)
      }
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
      const now = Date.now()
      settleAbandonedProviderActivity({ assistantMessageID: info.id, now,
        reason: `Previous Prompt owner ended before Provider activity for Message ${info.id} completed` })
      const providerFailure = db.select({ data: ProviderActivityOutcomeTable.data }).from(ProviderActivityRequestTable)
        .innerJoin(ProviderActivityOutcomeTable, eq(ProviderActivityOutcomeTable.request_id, ProviderActivityRequestTable.id))
        .where(eq(ProviderActivityRequestTable.assistant_message_id, info.id)).all()
        .find(({ data }) => data.outcome !== "done")
      if (providerFailure && !info.error) {
        const error = new Error(providerFailure.data.error?.message ?? `Provider activity ${providerFailure.data.outcome}`)
        error.name = providerFailure.data.error?.name ?? "ProcessExecutionInterruptedError"
        info.error = Message.fromError(error, { providerID: info.providerID })
      }
      info.finish = info.error ? "error" : "tool-calls"
      info.time.completed = now
      const completed = upsertMessageRow(info, { publishCreated: false, publishUpdated: true }) as Message.Assistant
      return { status: "completed", info: completed, disposition }
    })
  }

  /**
   * Persist one assistant Turn, consume its accepted delivery batch, and
   * commit one synchronous occurrence owner in the same transaction. The
   * owner callback must perform no I/O; Catalog binding uses it only after its
   * content-addressed blob has been fully published and verified.
   */
  export async function beginAssistantReplyWithCommit(
    raw: z.input<typeof Message.Assistant>,
    commit: (db: Database.TxOrDb) => void,
  ) {
    const msg = Message.Assistant.parse(raw)
    const acceptedInputMessageIDs = msg.acceptedInputMessageIDs
    if (!acceptedInputMessageIDs) {
      throw new Error(`New assistant Message ${msg.id} is missing its accepted input Message identities`)
    }
    return upsertMessageRow(msg, { publishCreated: true, publishUpdated: true }, (db) => {
      for (const messageID of acceptedInputMessageIDs) {
        const row = db
          .select({ data: MessageTable.data, sessionID: MessageTable.session_id, timeCreated: MessageTable.time_created })
          .from(MessageTable)
          .where(eq(MessageTable.id, messageID))
          .get()
        if (!row || row.sessionID !== msg.sessionID) {
          throw new Error(`Assistant Message ${msg.id} accepted missing Session input ${messageID}`)
        }
        const input = Message.Info.parse({ ...row.data, id: messageID, sessionID: row.sessionID })
        if (input.role !== "user") {
          throw new Error(`Assistant Message ${msg.id} accepted non-user Message ${messageID}`)
        }
        if (input.pendingDelivery !== true) continue
        // This narrow queue-to-accepted transition changes no authored input
        // data. The loop commits it before execution-status publication; the
        // database's causal-fact trigger remains authoritative if an earlier
        // owner has already frozen the Message.
        const delivered = { ...input }
        delete delivered.pendingDelivery
        const persisted = messageWithPersistedCreated(delivered, row.timeCreated)
        // Preserve the stored authored payload byte-for-field: schema parsing
        // supplies validation and the visible event projection, but must not
        // strip historical extension fields while consuming this one marker.
        const { pendingDelivery: _pendingDelivery, ...data } = row.data as typeof row.data & {
          pendingDelivery?: boolean
        }
        db.update(MessageTable).set({ data }).where(eq(MessageTable.id, messageID)).run()
        Bus.publishOwnedInTransaction(Message.Event.Updated, { info: persisted })
      }
      commit(db)
    })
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
    Database.immediateTransaction((db) => {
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
      for (const entry of input.part.covered_parts ?? []) {
        CompactionCoverage.assertSource(entry, MessageStore.getInTransaction(db, {
          sessionID: input.info.sessionID, messageID: entry.messageID,
        }))
      }
      info = upsertMessageRow(input.info, { publishCreated: false, publishUpdated: true })
      part = updatePartRow(input.part, { publish: true, completedCompactionCheckpoint: true }, db)
        .outputPart as Message.CompactionPart
    })
    if (!info || !part) throw new Error(`Compaction checkpoint ${input.info.id} was not persisted`)
    // Refresh the session-frozen calendar, environment, project memory, and
    // instruction baseline snapshots after a compaction boundary so post-compaction
    // history picks up recent edits cleanly.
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
  const PersistMessageInput = z.object({
    info: Message.Info,
    parts: z.array(Message.Part),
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

  function persistMessageBundleRows(
    input: PersistMessageInput,
    commit?: () => void,
    beforeVisibilityEffects?: () => void,
    preflightBundle?: () => void,
    options?: { preserveCreated: true },
  ) {
    for (const control of input.controls ?? []) {
      if (control.sessionID !== input.info.sessionID) {
        throw new Error(
          `Message-owned session control ${control.kind} targets ${control.sessionID}, not message session ${input.info.sessionID}`,
        )
      }
    }
    Database.immediateTransaction((db) => {
      // Let the caller report its exact admission boundary before the shared
      // deletion fence. Both guards run before the bundle is persisted.
      preflightBundle?.()
      assertSessionDeletionAdmissionInTransaction(db, input.info.sessionID)
      const existing = db
        .select({ id: MessageTable.id, timeCreated: MessageTable.time_created })
        .from(MessageTable)
        .where(eq(MessageTable.id, input.info.id))
        .get()
      const initialInfo = existing ? input.info : initialMessageForPartWrite(input.info)
      const initialPersisted = upsertMessageRow(initialInfo, {
        publishCreated: false,
        publishUpdated: false,
        ...options,
      })
      beforeVisibilityEffects?.()
      if (!existing) {
        const createdInfo = messageWithPersistedCreated(input.info, initialPersisted.time.created)
        Bus.publishOwnedInTransaction(Message.Event.Created, { info: createdInfo })
      }
      const finalPersistedInitialInfo = messageWithPersistedCreated(input.info, initialPersisted.time.created)
      const runtimeContextParts = existing || options?.preserveCreated
        ? []
        : SessionRuntimeContext.buildUserMessagePartsInTransaction(db, {
            info: finalPersistedInitialInfo,
            parts: input.parts,
          })
      const writtenParts: Message.Part[] = []
      for (const part of [...input.parts, ...runtimeContextParts]) {
        const written = updatePartRow(part, { publish: false })
        if (written.wrotePart) writtenParts.push(written.outputPart)
      }
      const finalPersisted = upsertMessageRow(input.info, { publishCreated: false, publishUpdated: true })
      const messageOrderKey = finalPersisted.orderKey
      for (const part of writtenParts) {
        Bus.publishOwnedInTransaction(Message.Event.PartUpdated, {
          orderKey: messageOrderKey,
          part: part as Message.VisiblePart,
        })
      }
      if (!existing) ProjectMemory.captureMessageInTransaction(db, { info: finalPersisted, parts: input.parts })
      for (const control of input.controls ?? []) SessionControl.createInTransaction(db, control)
      for (const patch of input.metadataPatches ?? []) mergeMetadataInTransaction(db, patch)
      if (input.touchSessionID) touch(input.touchSessionID)
      commit?.()
    })
  }

  async function hydratePersistedMessageBundle(input: PersistMessageInput) {
    const row = Database.use((db) =>
      db
        .select({ time_created: MessageTable.time_created })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, input.info.id), eq(MessageTable.session_id, input.info.sessionID)))
        .get(),
    )
    if (!row) throw new NotFoundError({ message: `Message not found: ${input.info.id}` })
    return {
      info: messageWithPersistedCreated(input.info, row.time_created),
      parts: await MessageStore.parts(input.info.id),
    }
  }

  async function persistMessageBundle(
    input: PersistMessageInput,
    commit?: () => void,
    beforeVisibilityEffects?: () => void,
  ) {
    const persisted = persistMessageWithCommitInTransaction(input, commit ?? (() => undefined), beforeVisibilityEffects)
    return persisted.complete()
  }

  /**
   * Append a visible, persisted runtime context `TextPart` (`kind: "context"`,
   * `source: "system"`) onto a still-mutable `role: "user"` message before its
   * first Provider request. Returns `undefined` without throwing when the
   * message is already immutable or already carries an identical `(kind, snapshot)`
   * runtime context part.
   */
  export function appendRuntimeContextPart(input: {
    sessionID: string
    messageID: string
    kind: RuntimeContextMetadata["kind"]
    snapshot: string
    text: string
  }): Message.TextPart | undefined {
    return Database.immediateTransaction((db) => {
      assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
      const message = db
        .select({ id: MessageTable.id, data: MessageTable.data, timeCreated: MessageTable.time_created })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
        .get()
      if (!message || message.data.role !== "user") return undefined
      if (taskRootMessageIsImmutable(db, input.messageID)) return undefined
      const existingParts = db
        .select({ data: PartTable.data })
        .from(PartTable)
        .where(eq(PartTable.message_id, input.messageID))
        .all()
      const duplicate = existingParts.some((row) => {
        if (row.data.type !== "text") return false
        const meta = SessionRuntimeContext.readMetadata(row.data.metadata)
        return meta?.kind === input.kind && meta.snapshot === input.snapshot
      })
      if (duplicate) return undefined
      const part = SessionRuntimeContext.buildContextPart(input)
      const written = updatePartRow(part, { publish: false })
      if (!written.wrotePart) return undefined
      const orderKey = timelineMessageOrderKey({
        info: messageWithPersistedCreated(
          { ...message.data, id: message.id, sessionID: input.sessionID } as Message.Info,
          message.timeCreated,
        ),
      })
      Bus.publishOwnedInTransaction(Message.Event.PartUpdated, {
        orderKey,
        part: written.outputPart as Message.VisiblePart,
      })
      return written.outputPart as Message.TextPart
    })
  }

  export const persistMessage = fn(PersistMessageInput, async (input) => persistMessageBundle(input))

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
    let claimed!: ReturnType<typeof persistMessageWithCommitInTransaction>
    let persistedDependent!: ReturnType<typeof persistMessageWithCommitInTransaction>
    Database.immediateTransaction(() => {
      claimed = persistMessageWithCommitInTransaction(
        claim,
        () => undefined,
        undefined,
        () => {
          assertMessageOccurrenceUnclaimed({ sessionID: claim.info.sessionID, messageID: claim.info.id })
        },
      )
      persistedDependent = persistMessageWithCommitInTransaction(dependent, input.commit ?? (() => undefined))
    })
    return {
      claim: await claimed.complete(),
      dependent: await persistedDependent.complete(),
    }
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
    beforeVisibilityEffects?: () => void,
    preflightBundle?: () => void,
  ) {
    const parsed = PersistMessageInput.parse(input)
    const persisted = persistMessageWithCommitInTransaction(parsed, commit, beforeVisibilityEffects, preflightBundle)
    return persisted.complete()
  }

  export function persistMessageWithCommitInTransaction(
    input: PersistMessageInput,
    commit: () => void,
    beforeVisibilityEffects?: () => void,
    preflightBundle?: () => void,
  ) {
    const parsed = PersistMessageInput.parse(input)
    persistMessageBundleRows(parsed, commit, beforeVisibilityEffects, preflightBundle)
    return {
      complete: () => hydratePersistedMessageBundle(parsed),
    }
  }

  export const removeMessage = fn(
    z.object({
      sessionID: Identifier.schema("session"),
      messageID: Identifier.schema("message"),
    }),
    async (input) => {
      // CASCADE delete handles parts automatically
      Database.immediateTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        assertTaskRootMessageMutable(db, input.messageID)
        const current = db
          .select({ data: MessageTable.data, timeCreated: MessageTable.time_created })
          .from(MessageTable)
          .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID)))
          .get()
        if (!current) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
        const info = messageWithPersistedCreated(
          { ...current.data, id: input.messageID, sessionID: input.sessionID } as Message.Info,
          current.timeCreated,
        )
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
      Database.immediateTransaction((db) => {
        assertSessionDeletionAdmissionInTransaction(db, input.sessionID)
        const message = db.select({ id: MessageTable.id }).from(MessageTable)
          .where(and(eq(MessageTable.id, input.messageID), eq(MessageTable.session_id, input.sessionID))).get()
        if (!message) throw new NotFoundError({ message: `Message not found: ${input.messageID}` })
        assertTaskRootMessageMutable(db, input.messageID)
        const removed = db
          .delete(PartTable)
          .where(
            and(
              eq(PartTable.id, input.partID),
              eq(PartTable.message_id, input.messageID),
            ),
          )
          .returning({ id: PartTable.id, data: PartTable.data })
          .get()
        const removedTool = removed
          ? undefined
          : db.delete(ToolPartRequestTable).where(and(
              eq(ToolPartRequestTable.id, input.partID),
              eq(ToolPartRequestTable.message_id, input.messageID),
            )).returning({ id: ToolPartRequestTable.id }).get()
        if (!removed && !removedTool) throw new NotFoundError({ message: `Part not found: ${input.partID}` })
        const partType = removed ? String((removed.data as { type?: unknown }).type || "") : "tool"
        if (!partType) throw new HostProcessingFaultError(`Removed Part ${input.partID} is missing its persisted type`)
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

  /** Detector for inline base64 image / pdf / audio / video data URLs inside
   *  a part's serialized data. Single source for the write-boundary guard
   *  (see attachment-store single-source contract):
   *
   *  - This is the inverse pattern of `AttachmentStore` refs
   *    (`/attachment/<projectID>/<sha>.<ext>`). Every inline-base64 producer
   *    that survived the migration must route through `AttachmentStore.write`
   *    instead of stuffing data URLs into `part.state.attachments[].url`
   *    (or `part.url`, for user file parts).
   *
   *  - rule 6.1 second branch: this is a data-integrity gate, not an
   *    LLM-decision shortcut. The producer code path is the bug; this
   *    guard surfaces the regression at the write boundary so it cannot
   *    silently bloat the DB. */
  export class InlineBase64InPartError extends Error {
    constructor(
      public readonly partID: string,
      snippet: string,
    ) {
      super(
        `Session.updatePart: refusing inline base64 data URL in part ${partID}. ` +
          `Route the producer through AttachmentStore.write so part.data stores a ` +
          `/attachment/<sha>.<ext> ref instead of MB of inline bytes. ` +
          `(attachment-store single-source contract). ` +
          `Offending snippet: ${snippet}`,
      )
      this.name = "InlineBase64InPartError"
    }
  }

  function assertPartDataHasNoInlineBase64(partID: string, data: unknown): void {
    // Cheap regex on the serialized string is O(N) over the part payload,
    // dominated by the JSON.stringify cost the insert below would pay
    // anyway. Triggers before the row touches SQLite — keeps the DB clean.
    const span = findNextInlineBase64DataUrl(JSON.stringify(data))
    if (span) throw new InlineBase64InPartError(partID, inlineBase64DataUrlSnippet(span))
  }

  export function assertPartHasNoInlineBase64(part: Message.Part): void {
    const { id } = part
    const data = { ...part } as Record<string, unknown>
    delete data.id
    delete data.messageID
    delete data.sessionID
    delete data.orderKey
    assertPartDataHasNoInlineBase64(id, data)
  }

  const UpdatePartDataInput = z.object({
    partID: z.string(),
    data: z.custom<PartData>(),
  })

  export const updatePartData = fn(UpdatePartDataInput, async (input) => {
    assertPartDataHasNoInlineBase64(input.partID, input.data)
    const row = Database.immediateTransaction((db) => {
      const toolRequest = db
        .select({ id: ToolPartRequestTable.id })
        .from(ToolPartRequestTable)
        .where(eq(ToolPartRequestTable.id, input.partID))
        .get()
      if (toolRequest) {
        throw new Error(`Tool request Part ${input.partID} is immutable; append its exact outcome fact instead`)
      }
      const existing = db.select().from(PartTable).where(eq(PartTable.id, input.partID)).get()
      if (!existing) return undefined
      const message = db
        .select({ sessionID: MessageTable.session_id, data: MessageTable.data })
        .from(MessageTable)
        .where(eq(MessageTable.id, existing.message_id))
        .get()
      if (!message) return undefined
      assertSessionDeletionAdmissionInTransaction(db, message.sessionID)
      if (jsonEquivalent(existing.data, input.data)) return { id: existing.id }
      assertTaskRootMessageMutable(db, existing.message_id)
      const current = existing.data as { type?: string }
      const next = input.data as { type?: string }
      if (!(["text", "reasoning"].includes(current.type ?? "") && current.type === next.type)) {
        throw new Error(`Non-streaming Part ${input.partID} is immutable`)
      }
      const parentData = message.data as { role?: string; time?: { completed?: number } } | undefined
      if (parentData?.role === "assistant" && parentData.time?.completed !== undefined) {
        throw new Error(`Part ${input.partID} is immutable after assistant completion`)
      }
      assertTaskRootAssistantActivationFenceInTransaction(db, {
        assistantMessageID: existing.message_id,
        now: Date.now(),
      })
      const updated = db.update(PartTable).set({ data: input.data, time_updated: Date.now() })
        .where(eq(PartTable.id, input.partID)).returning({ id: PartTable.id }).get()
      if (updated) {
        ConversationHistory.syncPartInTransaction(db, {
          partID: input.partID,
          messageID: existing.message_id,
          sessionID: message.sessionID,
          messageData: message.data,
          partData: input.data,
          isNewPart: false,
        })
      }
      return updated
    })
    if (!row) throw new NotFoundError({ message: `Part not found: ${input.partID}` })
  })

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
    let publishAfterCommit = Database.hasActiveTransaction()
    let projected: Message.ToolPart | undefined
    let orderKey = ""
    const write = (db: Database.TxOrDb) => {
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
      const projectRequest = () => {
        const part = projectToolPartInTransaction(db, request)
        if (!part) throw new HostProcessingFaultError(`Tool request Part ${input.partID} cannot be projected`)
        return {
          ...part,
          orderKey: timelinePartOrderKey({ id: request.id, timeCreated: request.time_created }),
        }
      }
      const outcome = db
        .select({ id: ToolPartOutcomeTable.id })
        .from(ToolPartOutcomeTable)
        .where(eq(ToolPartOutcomeTable.request_part_id, input.partID))
        .get()
      if (outcome) {
        projected = projectRequest()
        return false
      }
      const latest = db
        .select()
        .from(ToolPartProgressTable)
        .where(eq(ToolPartProgressTable.request_part_id, input.partID))
        .orderBy(desc(ToolPartProgressTable.time_created), desc(ToolPartProgressTable.id))
        .get()
      if (latest && latest.title === input.title && isDeepStrictEqual(latest.metadata ?? undefined, input.metadata)) {
        projected = projectRequest()
        return false
      }
      db.insert(ToolPartProgressTable)
        .values({
          id: Identifier.ascending("part"),
          request_part_id: input.partID,
          title: input.title,
          metadata: input.metadata,
          time_created: Date.now(),
        })
        .run()
      projected = projectRequest()
      orderKey = timelineMessageOrderKey({ info: { id: input.messageID, time: { created: message.timeCreated } } })
      if (publishAfterCommit) {
        Bus.publishOwnedInTransaction(Message.Event.PartUpdated, { orderKey, part: projected as Message.VisiblePart })
      }
      return true
    }
    const persisted = Database.immediateTransaction((db) => {
      publishAfterCommit = true
      return write(db)
    })
    if (!projected) throw new HostProcessingFaultError(`Tool request Part ${input.partID} cannot be projected`)
    if (persisted && !publishAfterCommit) {
      await Bus.publish(Message.Event.PartUpdated, { orderKey, part: projected as Message.VisiblePart })
    }
    return { part: projected, persisted }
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
    /** Provider definitions actually added by the committing capability owner. */
    addedProviderTools?: number
  }

  function updatePartRow(
    part: Message.Part,
    options: TransactionPartWriteOptions & { completedCompactionCheckpoint?: boolean; settledToolPartID?: string },
    transaction?: Database.TxOrDb,
  ): { outputPart: Message.Part; wrotePart: boolean } {
    assertPartHasNoInlineBase64(part)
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
      assertSessionDeletionAdmissionInTransaction(db, sessionID)
      const message = db
        .select({ id: MessageTable.id, timeCreated: MessageTable.time_created, data: MessageTable.data })
        .from(MessageTable)
        .where(and(eq(MessageTable.id, messageID), eq(MessageTable.session_id, sessionID)))
        .get()
      if (!message) throw new NotFoundError({ message: `Message not found: ${messageID}` })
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
      const time = Math.max(requestedTime, message.timeCreated)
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
        const request = toolRequestData(part)
        const parent = message.data as { role?: string; time?: { completed?: number } }
        if (!existingToolRequest && parent.role === "assistant" && parent.time?.completed !== undefined) {
          throw new HostProcessingFaultError(`Tool request Part ${id} cannot be appended after assistant completion`)
        }
        if (existingPart) throw new HostProcessingFaultError(`Tool request Part identity ${id} is occupied by a non-Tool fact`)
        if (!existingToolRequest) {
          assertTaskRootAssistantActivationFenceInTransaction(db, {
            assistantMessageID: messageID,
            now: time,
          })
        }
        if (existingToolRequest) {
          const reconciled = reconcileToolRequestFact(existingToolRequest.data, request)
          if (reconciled.kind === "conflict") {
            throw new HostProcessingFaultError(
              `Tool request Part ${id} conflicts with its immutable request fact — ${reconciled.description}`,
            )
          }
        } else {
          db.insert(ToolPartRequestTable).values({
            id,
            message_id: messageID,
            time_created: time,
            data: request,
          }).run()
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
        let outcome = toolOutcomeData(part)
        if (outcome?.outcome === "completed" && part.state.status === "completed") {
          const resultReceipt = completedToolExecutionResult(db, part)
          if (resultReceipt) {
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
              throw new HostProcessingFaultError(`Tool outcome Part ${outcomeID} conflicts with its immutable receipt`)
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
        if (wrotePart && publishAfterCommit) publishPartUpdated()
        return
      }
      if (existingToolRequest) throw new HostProcessingFaultError(`Part identity ${id} is occupied by an immutable Tool request fact`)
      const parentData = message.data as { role?: string }
      if (parentData.role === "user") assertTaskRootMessageMutable(db, messageID)
      const canonicalOrderKey = timelinePartOrderKey({ id, timeCreated: existingPart?.timeCreated ?? time })
      assertProvidedPartOrderKey(canonicalOrderKey)
      outputPart = {
        ...part,
        orderKey: canonicalOrderKey,
      } as Message.Part
      if (existingPart && JSON.stringify(existingPart.data) === JSON.stringify(data)) return
      const parent = message.data as { role?: string; time?: { completed?: number } }
      if (parent.role === "assistant" && parent.time?.completed !== undefined) {
        const isCheckpointAppend =
          options.completedCompactionCheckpoint === true &&
          part.type === "compaction" &&
          existingPart === undefined
        if (!isCheckpointAppend && !acceptedToolResult) {
          throw new HostProcessingFaultError(`Part ${id} is immutable after assistant completion`)
        }
      }
      if (existingPart) {
        const current = existingPart.data as { type?: string }
        if (!(["text", "reasoning"].includes(current.type ?? "") && current.type === part.type)) {
          throw new HostProcessingFaultError(`Non-streaming Part ${id} is immutable`)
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
          time_created: time,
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
    else Database.immediateTransaction(write)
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
    const existing = new Set(MessageStore.sourcePartsInTransaction(db, input)
      .map((part) => `${part.type}\0${part.sourceId}`))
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
    return Database.immediateTransaction((db) => writeMessageSourcesInTransaction(db, { ...input, sources }))
  }

  /** Settle the complete result of one accepted Tool invocation in one commit. */
  export async function persistCompletedToolResult(input: {
    tool: Message.ToolPart
    display?: readonly unknown[]
    sources?: readonly unknown[]
    expectedResultAttemptID?: string
  }): Promise<{ tool: Message.ToolPart; parts: Message.Part[] }> {
    const tool = Message.ToolPart.parse(input.tool)
    if (tool.state.status !== "completed") throw new HostProcessingFaultError("Completed Tool result required")
    const display = (input.display ?? []).map((candidate) => Message.InteractiveArtifactPart.parse(candidate))
    const sources = (input.sources ?? []).map((source) => Message.SourcePayload.parse(source))
    for (const part of display) {
      if (part.sessionID !== tool.sessionID || part.messageID !== tool.messageID) {
        throw new HostProcessingFaultError(`Tool result display Part ${part.id} belongs to a different Message or Session`)
      }
      if (part.toolPartID !== undefined && part.toolPartID !== tool.id) {
        throw new HostProcessingFaultError(`Tool result display Part ${part.id} belongs to a different Tool invocation`)
      }
    }
    return Database.immediateTransaction((db) => {
      if (input.expectedResultAttemptID !== undefined) {
        const receipt = completedToolExecutionResult(db, tool)
        if (receipt?.attemptID !== input.expectedResultAttemptID) {
          throw new HostProcessingFaultError(`Tool ${tool.id} recovered result identity changed before commit`)
        }
        const outcome = db.select({ data: ToolPartOutcomeTable.data }).from(ToolPartOutcomeTable)
          .where(eq(ToolPartOutcomeTable.request_part_id, tool.id)).get()
        if (outcome?.data.outcome === "completed" && outcome.data.resultAttemptID === receipt.attemptID) {
          const request = db.select().from(ToolPartRequestTable).where(eq(ToolPartRequestTable.id, tool.id)).get()!
          return { tool: projectToolPartInTransaction(db, request)!, parts: [] }
        }
      }
      const completed = updatePartRow(tool, { publish: true }, db).outputPart as Message.ToolPart
      const parts: Message.Part[] = []
      for (const part of display) {
        const written = updatePartRow({ ...part, toolPartID: tool.id }, { publish: true, settledToolPartID: tool.id }, db)
        if (written.wrotePart) parts.push(written.outputPart)
      }
      parts.push(...writeMessageSourcesInTransaction(db, {
        sessionID: tool.sessionID, messageID: tool.messageID, sources,
      }, tool.id))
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
    if (part.sessionID !== info.sessionID || part.messageID !== info.id) {
      throw new Error(`Part ${part.id} does not belong to Message ${info.id}`)
    }
    let persistedInfo!: Message.VisibleInfo
    let persistedPart!: Message.Part
    Database.immediateTransaction((db) => {
      beforeWrite(db)
      persistedPart = writePartInTransaction(db, part, { publish: true }).outputPart
      persistedInfo = upsertMessageRow(info, { publishCreated: true, publishUpdated: true })
      afterWrite?.(db)
    })
    return { info: persistedInfo, part: persistedPart }
  }

  async function updatePartImpl(part: Message.Part, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const publishAfterCommit = Database.hasActiveTransaction()
    const { outputPart, wrotePart } = updatePartRow(part, { publish: true })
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
      await Bus.publish(
        Message.Event.PartUpdated,
        {
          orderKey: messageOrderKey,
          part: outputPart as Message.VisiblePart,
        },
        { signal },
      )
    }
    signal?.throwIfAborted()
    return outputPart
  }

  export const updatePart = fn(UpdatePartInput, async (part) => updatePartImpl(part))

  /** Persist and publish one streamed Part under its physical activity owner. */
  export function updatePartWithSignal(signal: AbortSignal, part: Message.Part): Promise<Message.Part> {
    return updatePartImpl(UpdatePartInput.parse(part), signal)
  }

  export const importSnapshot = fn(
    z.object({
      info: Info,
      messages: z.array(
        z.object({
          info: Message.Info,
          parts: z.array(Message.Part),
        }),
      ),
    }),
    async (input) => {
      Database.immediateTransaction((db) => {
        Project.assertDurableAdmissionOpen(db, input.info.projectID)
        assertSessionDeletionAdmissionInTransaction(db, input.info.id)
        if (input.info.parentID) assertSessionDeletionAdmissionInTransaction(db, input.info.parentID)
        const sessionRow = toRow(input.info)
        const { id: _sessionID, ...sessionSet } = sessionRow
        db.insert(SessionTable)
          .values(sessionRow)
          .onConflictDoUpdate({ target: SessionTable.id, set: sessionSet })
          .run()

        for (const msg of input.messages) {
          const { orderKey: _messageOrderKey, ...messageInfo } = {
            ...msg.info,
            sessionID: input.info.id,
          } as Message.Info & { orderKey?: string }
          const existing = db.select({ id: MessageTable.id }).from(MessageTable)
            .where(eq(MessageTable.id, messageInfo.id)).get()
          const initialInfo = existing ? messageInfo : initialMessageForPartWrite(messageInfo)
          upsertMessageRow(initialInfo, { publishCreated: false, publishUpdated: false })
          for (const part of msg.parts) {
            const { orderKey: _partOrderKey, ...partInfo } = {
              ...part,
              messageID: messageInfo.id,
              sessionID: input.info.id,
            } as Message.Part & { orderKey?: string }
            updatePartRow(partInfo as Message.Part, { publish: false })
          }
          upsertMessageRow(messageInfo, { publishCreated: false, publishUpdated: false })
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
  export function isTaskRootCausalMessage(messageID: string): boolean {
    return Database.use((db) => taskRootMessageIsImmutable(db, messageID))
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

  function taskRootMessageIsImmutable(db: Database.TxOrDb, messageID: string): boolean {
    if (acceptedIngressMessage(db, messageID) || protocolCausalMessage(db, messageID)) return true
    const row = db.select({ data: MessageTable.data }).from(MessageTable).where(eq(MessageTable.id, messageID)).get()
    const data = row?.data as { activationID?: unknown } | undefined
    if (typeof data?.activationID === "string" && data.activationID) return true
    return Boolean(db.select({ id: MessageTable.id }).from(MessageTable)
      .where(sql`
        json_extract(${MessageTable.data}, '$.role') = 'assistant'
        AND (
          json_extract(${MessageTable.data}, '$.parentID') = ${messageID}
          OR EXISTS (
            SELECT 1
            FROM json_each(json_extract(${MessageTable.data}, '$.acceptedInputMessageIDs')) AS accepted
            WHERE accepted.value = ${messageID}
          )
        )
      `).get())
  }

  function assertTaskRootMessageMutable(db: Database.TxOrDb, messageID: string): void {
    if (taskRootMessageIsImmutable(db, messageID)) {
      throw new Error(`Task-root causal Message ${messageID} is immutable`)
    }
  }
