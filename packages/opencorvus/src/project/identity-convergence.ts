import { convergeProjectMemory } from "@/memory/project/convergence"
import { acquireRegistrationAdmissions, capturePhysicalRegistrationAuthority } from "./registration-authority"
import { ProjectDirectoryAdmission } from "./directory-admission"
import { ArtifactSpaceChangeTable, ArtifactSpaceEntryTable, ArtifactSpacePinTable } from "@/artifact-space/artifact-space.sql"
import { lstatSync } from "node:fs"
import { randomUUID } from "node:crypto"
import path from "node:path"
import z from "zod"
import { and, inArray, type AnyColumn } from "drizzle-orm"
import type { AnySQLiteTable } from "drizzle-orm/sqlite-core"
import { NamedError } from "@opencorvus-ai/util/error"
import { Database, eq, sql } from "@/storage/db"
import { AttachmentStore } from "@/storage/attachment-store"
import { AutomationProjectTargetTable, AutomationTable } from "@/scheduler/automation.sql"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { ChannelDeliveryRejectionTable, ChannelDeliveryTable, ChannelIngressAcceptedTable } from "@/channel/channel.sql"
import {
  EngineArtifactTable,
  EngineTaskRootIngressTable,
  EngineTaskTable,
  EngineTaskWaitRegistrationTable,
} from "@/engine/engine.sql"
import { EventJobTable, EventOccurrenceTable } from "@/scheduler/event.sql"
import {
  MemoryChunkTable,
  MemoryFileTable,
  MemoryRolloutSummaryTable,
  WelcomeSuggestionCacheTable,
} from "@/memory/memory.sql"
import * as SessionRolloutMemory from "@/memory/rollout-summary-facts"
import { PermissionLedgerTable, PermissionPolicyTable } from "@/permission/permission.sql"
import { QuickNoteTable } from "@/quicknote/quicknote.sql"
import {
  RsiActivationTable,
  RsiAuditLogTable,
  RsiCapsuleRevisionTable,
  RsiFrictionEventTable,
  RsiGenomeGenerationTable,
  RsiGenomePointerTable,
  RsiOperationTable,
} from "@/rsi/rsi.sql"
import { SessionPromptOwnerTable, SessionTable, WorkerTurnDescriptorTable } from "@/session/session.sql"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProviderUnmeasuredAttemptTable, ProviderUsageEventTable } from "@/usage/usage.sql"
import { WorkspaceLifecycleAdmissionTable, WorkspaceTable } from "@/workspace/workspace.sql"
import { ProjectRuntimePaths } from "./runtime-paths"
import { ProjectTable, registeredProject } from "./project.sql"
import { Project } from "./project"
import {
  acquireProjectMaintenanceFencesInTransaction,
  releaseProjectMaintenanceFencesInTransaction,
} from "./deletion-registry"

export namespace ProjectIdentityConvergence {
  export const ConflictError = NamedError.create(
    "ProjectIdentityConvergenceConflictError",
    z.object({
      worktree: z.string(),
      canonicalProjectID: z.string(),
      projectIDs: z.array(z.string()).min(2),
      message: z.string(),
    }),
  )

  export const Receipt = z.object({
    worktree: z.string(),
    canonicalProjectID: z.string(),
    removedProjectIDs: z.array(z.string()).min(1),
    migratedRows: z.record(z.string(), z.number().int().nonnegative()),
  })
  export type Receipt = z.infer<typeof Receipt>

  type ProjectRow = typeof ProjectTable.$inferSelect
  type ProjectReferenceTable = AnySQLiteTable & { project_id: AnyColumn }
  type MutableDomainMapping = {
    name: string
    referencedRows(db: Database.TxOrDb, projectIDs: string[]): number
    migrate(db: Database.TxOrDb, canonicalProjectID: string, projectIDs: string[]): void
  }

  function mutableDomain(name: string, table: ProjectReferenceTable): MutableDomainMapping {
    return {
      name,
      referencedRows(db, projectIDs) {
        return db.select({ projectID: table.project_id }).from(table).where(inArray(table.project_id, projectIDs)).all()
          .length
      },
      migrate(db, canonicalProjectID, projectIDs) {
        db.update(table)
          .set({ project_id: canonicalProjectID } as never)
          .where(inArray(table.project_id, projectIDs))
          .run()
      },
    }
  }

  /**
   * Every entry names one domain whose mutable Project foreign key may be
   * corrected by the explicit repair occurrence. Append-only audit facts and
   * publication outboxes are intentionally absent and handled by blockers.
   */
  const MUTABLE_DOMAIN_MAPPINGS: readonly MutableDomainMapping[] = [
    {
      ...mutableDomain("artifact_space_entry", ArtifactSpaceEntryTable),
      migrate(db, canonicalProjectID, projectIDs) {
        const canonical = db.select({ directory: ProjectTable.worktree }).from(ProjectTable)
          .where(eq(ProjectTable.id, canonicalProjectID)).get()!
        db.update(ArtifactSpaceEntryTable).set({ project_id: canonicalProjectID, directory: canonical.directory })
          .where(inArray(ArtifactSpaceEntryTable.project_id, projectIDs)).run()
        for (const id of projectIDs) {
          db.run(sql`UPDATE artifact_space_fts SET project_id = ${canonicalProjectID} WHERE project_id = ${id}`)
        }
      },
    },
    mutableDomain("artifact_space_pin", ArtifactSpacePinTable),
    mutableDomain("engine_task", EngineTaskTable),
    mutableDomain("memory_file", MemoryFileTable),
    {
      name: "memory_chunk",
      referencedRows: (db, projectIDs) => referencedRows(db, MemoryChunkTable, projectIDs),
      migrate(db, canonicalProjectID, projectIDs) {
        // File ownership cascades to the chunks. Only the search projection needs an explicit move.
        for (const id of projectIDs) {
          db.run(sql`UPDATE memory_fts SET project_id = ${canonicalProjectID} WHERE project_id = ${id}`)
        }
      },
    },
    {
      name: "memory_rollout_summary",
      referencedRows(db, projectIDs) {
        return db
          .select({ projectID: MemoryRolloutSummaryTable.project_id })
          .from(MemoryRolloutSummaryTable)
          .where(inArray(MemoryRolloutSummaryTable.project_id, projectIDs))
          .all().length
      },
      migrate(db, canonicalProjectID, projectIDs) {
        const rows = db
          .select({
            sessionID: MemoryRolloutSummaryTable.session_id,
            slug: MemoryRolloutSummaryTable.slug,
            title: MemoryRolloutSummaryTable.title,
            handoffSummary: MemoryRolloutSummaryTable.handoff_summary,
            rolloutSummary: MemoryRolloutSummaryTable.rollout_summary,
            keywords: MemoryRolloutSummaryTable.keywords,
            pointers: MemoryRolloutSummaryTable.pointers,
            status: MemoryRolloutSummaryTable.extraction_status,
          })
          .from(MemoryRolloutSummaryTable)
          .where(inArray(MemoryRolloutSummaryTable.project_id, projectIDs))
          .all()
        if (rows.length === 0) return
        db.update(MemoryRolloutSummaryTable)
          .set({ project_id: canonicalProjectID })
          .where(inArray(MemoryRolloutSummaryTable.project_id, projectIDs))
          .run()
        for (const row of rows) {
          SessionRolloutMemory.syncFtsInTransaction(db, {
            sessionID: row.sessionID,
            projectID: canonicalProjectID,
            slug: row.slug,
            title: row.title,
            handoffSummary: row.handoffSummary,
            rolloutSummary: row.rolloutSummary,
            keywords: Array.isArray(row.keywords) ? row.keywords : [],
            pointers: Array.isArray(row.pointers) ? row.pointers : [],
            status: row.status,
          })
        }
      },
    },
    mutableDomain("permission_policy", PermissionPolicyTable),
    mutableDomain("quick_note", QuickNoteTable),
    mutableDomain("session", SessionTable),
    mutableDomain("workspace", WorkspaceTable),
  ]

  const EPHEMERAL_CACHE_MAPPINGS = [
    { name: "artifact_space_change", table: ArtifactSpaceChangeTable },
    { name: "welcome_suggestion_cache", table: WelcomeSuggestionCacheTable },
  ] as const satisfies readonly { name: string; table: ProjectReferenceTable }[]

  const IMMUTABLE_DOMAIN_MAPPINGS = [
    { name: "bus_publication_outbox", label: "durable publication outbox", table: BusPublicationOutboxTable },
    { name: "channel_delivery", label: "Channel delivery history", table: ChannelDeliveryTable },
    { name: "channel_delivery_rejection", label: "Channel rejection receipts", table: ChannelDeliveryRejectionTable },
    { name: "channel_ingress_accepted", label: "immutable Channel ingress facts", table: ChannelIngressAcceptedTable },
    { name: "permission_ledger", label: "append-only permission ledger", table: PermissionLedgerTable },
    { name: "automation", label: "immutable Automation definitions", table: AutomationTable },
    {
      name: "automation_project_target",
      label: "immutable Automation Project targets",
      table: AutomationProjectTargetTable,
    },
    { name: "engine_task_root_ingress", label: "immutable Task-root ingress facts", table: EngineTaskRootIngressTable },
    {
      name: "engine_task_wait_registration",
      label: "immutable Task wait registrations",
      table: EngineTaskWaitRegistrationTable,
    },
    { name: "event_job", label: "immutable Event definitions", table: EventJobTable },
    { name: "event_occurrence", label: "immutable Event occurrences", table: EventOccurrenceTable },
    { name: "protocol_event", label: "append-only Protocol events", table: ProtocolEventTable },
    { name: "provider_usage_event", label: "Provider usage receipts", table: ProviderUsageEventTable },
    { name: "provider_unmeasured_attempt", label: "Unmeasured Provider attempts", table: ProviderUnmeasuredAttemptTable },
    { name: "rsi_audit_log", label: "append-only RSI audit log", table: RsiAuditLogTable },
    { name: "rsi_friction_event", label: "immutable RSI friction events", table: RsiFrictionEventTable },
    { name: "rsi_genome_generation", label: "immutable RSI genome generations", table: RsiGenomeGenerationTable },
    { name: "rsi_genome_pointer", label: "immutable RSI genome pointers", table: RsiGenomePointerTable },
    { name: "session_prompt_owner", label: "durable Session prompt ownership", table: SessionPromptOwnerTable },
    {
      name: "worker_turn_descriptor",
      label: "immutable Worker Turn descriptors",
      table: WorkerTurnDescriptorTable,
    },
  ] as const satisfies readonly { name: string; label: string; table: ProjectReferenceTable }[]

  export const PROJECT_REFERENCE_CONTRACTS = [
    ...MUTABLE_DOMAIN_MAPPINGS.map((mapping) => ({ table: mapping.name, settlement: "migrate" as const })),
    ...EPHEMERAL_CACHE_MAPPINGS.map((mapping) => ({ table: mapping.name, settlement: "invalidate" as const })),
    ...IMMUTABLE_DOMAIN_MAPPINGS.map((mapping) => ({ table: mapping.name, settlement: "preserve" as const })),
    { table: "project_maintenance_fence", settlement: "maintenance_fence" as const },
    { table: "workspace_lifecycle_admission", settlement: "block" as const },
  ]

  function conflict(input: {
    worktree: string
    canonicalProjectID: string
    projectIDs: string[]
    message: string
    cause?: unknown
  }): never {
    throw new ConflictError(
      {
        worktree: input.worktree,
        canonicalProjectID: input.canonicalProjectID,
        projectIDs: [...input.projectIDs].sort(),
        message: input.message,
      },
      input.cause instanceof Error ? { cause: input.cause } : undefined,
    )
  }

  function referencedRows(db: Database.TxOrDb, table: ProjectReferenceTable, projectIDs: string[]): number {
    return db.select({ projectID: table.project_id }).from(table).where(inArray(table.project_id, projectIDs)).all()
      .length
  }

  function assertImmutableDomainFactsAbsent(input: {
    worktree: string
    canonicalProjectID: string
    projectIDs: string[]
    duplicateProjectIDs: string[]
    db: Database.TxOrDb
  }) {
    for (const duplicateProjectID of input.duplicateProjectIDs) {
      const pin = input.db.get<{ sessionID: string }>(sql`
        SELECT session_id AS sessionID FROM session_event
        WHERE kind='session_control' AND json_extract(payload, '$.control_kind')='genome_pin'
          AND json_extract(payload,'$.project_id')=${duplicateProjectID} LIMIT 1`)
      if (pin) conflict({
        ...input, message: `Immutable genome pin in Session ${pin.sessionID} references duplicate Project ${duplicateProjectID}`,
      })
    }
    const duplicateTasks = input.db
      .select({ id: EngineTaskTable.id, projectID: EngineTaskTable.project_id })
      .from(EngineTaskTable)
      .where(inArray(EngineTaskTable.project_id, input.duplicateProjectIDs))
      .all()
    for (const task of duplicateTasks) {
      const bindings = input.db
        .select({ id: EngineArtifactTable.id })
        .from(EngineArtifactTable)
        .where(
          and(eq(EngineArtifactTable.task_id, task.id), eq(EngineArtifactTable.kind, "task_execution_capsule_binding")),
        )
        .all()
      if (bindings.length > 0) {
        conflict({
          ...input,
          message: `Task ${task.id} has an immutable process authority binding for Project ${task.projectID}`,
        })
      }
      if (AttachmentStore.hasProjectIdentityReference(task.projectID)) continue
      const artifactRoot = ProjectRuntimePaths.taskArtifactRoot(input.worktree, task.id)
      try {
        lstatSync(artifactRoot)
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT") continue
        conflict({ ...input, message: `Task Artifact identity could not be inspected for Task ${task.id}`, cause })
      }
      conflict({
        ...input,
        message: `Task ${task.id} has immutable Artifact files for Project ${task.projectID}`,
      })
    }

    for (const mapping of IMMUTABLE_DOMAIN_MAPPINGS) {
      const count = referencedRows(input.db, mapping.table, input.duplicateProjectIDs)
      if (count === 0) continue
      conflict({
        ...input,
        message: `${mapping.label} contains ${count} immutable fact(s) for duplicate Project identity`,
      })
    }
  }

  function assertNoEmbeddedProjectIDReferences(input: {
    worktree: string
    canonicalProjectID: string
    projectIDs: string[]
    duplicateProjectIDs: string[]
    db: Database.TxOrDb
  }): void {
    const duplicateScopeKeys = input.duplicateProjectIDs.map((id) => "project:" + id)
    for (const [label, table] of [
      ["immutable RSI operations", RsiOperationTable],
      ["immutable RSI activations", RsiActivationTable],
      ["immutable RSI evaluation revisions", RsiCapsuleRevisionTable],
    ] as const) {
      const count = input.db
        .select({ scopeKey: table.scope_key })
        .from(table)
        .where(inArray(table.scope_key, duplicateScopeKeys))
        .all().length
      if (count > 0) {
        conflict({
          ...input,
          message: `${label} contains ${count} immutable fact(s) for duplicate Project scope`,
        })
      }
    }
    for (const duplicateProjectID of input.duplicateProjectIDs) {
      if (AttachmentStore.hasProjectIdentityReference(duplicateProjectID)) {
        conflict({
          ...input,
          message: `Embedded attachment identity remains for duplicate Project ${duplicateProjectID}`,
        })
      }
    }
  }

  async function physicalMatches(rows: ProjectRow[], worktree: string): Promise<ProjectRow[]> {
    const matches: ProjectRow[] = []
    for (const row of rows) {
      if (await Project.sameFilesystemLocation(row.worktree, worktree)) matches.push(row)
    }
    return matches
  }

  function assertDirectoryAuthorityAvailable(input: {
    canonical: ProjectRow
    duplicates: ProjectRow[]
    otherProjects: ProjectRow[]
    worktree: string
    projectIDs: string[]
  }): string[] {
    const sandboxes = [...new Set([input.canonical, ...input.duplicates].flatMap((row) => row.sandboxes))]
    for (const directory of [input.worktree, ...sandboxes]) {
      const owner = input.otherProjects.find((row) =>
        [row.worktree, ...row.sandboxes].some((candidate) => Project.samePath(candidate, directory)),
      )
      if (!owner) continue
      conflict({
        worktree: input.worktree,
        canonicalProjectID: input.canonical.id,
        projectIDs: [...input.projectIDs, owner.id],
        message: `Directory ${directory} is also owned by Project ${owner.id}`,
      })
    }
    return sandboxes
  }

  function nullableField<K extends keyof ProjectRow>(canonical: ProjectRow, duplicates: ProjectRow[], key: K) {
    return canonical[key] ?? duplicates.find((row) => row[key] !== null && row[key] !== undefined)?.[key]
  }

  export async function converge(input: { worktree: string; canonicalProjectID: string }): Promise<Receipt> {
    const worktree = path.resolve(input.worktree)
    const canonicalProjectID = input.canonicalProjectID.trim()
    if (!canonicalProjectID) {
      conflict({
        worktree,
        canonicalProjectID,
        projectIDs: ["<missing>", "<missing>"],
        message: "Canonical Project ID is required",
      })
    }

    const observedRows = Database.use((db) => db.select().from(ProjectTable).where(registeredProject).all())
    const observedMatches = await physicalMatches(observedRows, worktree)
    const observedProjectIDs = observedMatches.map((row) => row.id).sort()

    let tokens: ProjectDirectoryAdmission.Token[] = []
    try {
      const roots = [worktree, ...observedMatches.flatMap(row => [row.worktree, ...row.sandboxes])]
      const physical = await capturePhysicalRegistrationAuthority(canonicalProjectID, roots, observedProjectIDs)
      tokens = await acquireRegistrationAdmissions(roots)
      await physical.revalidate()
      const verified = await physicalMatches(observedRows, worktree)
      let receipt!: Receipt
      ProjectDirectoryAdmission.settleMany(tokens, (db) => {
        const all = db.select().from(ProjectTable).where(registeredProject).all()
        const matches = all.filter((row) => observedProjectIDs.includes(row.id))
        const unchanged = JSON.stringify(Project.ownershipProjection(observedRows)) === JSON.stringify(Project.ownershipProjection(all))
          && JSON.stringify(Project.ownershipProjection(observedMatches)) === JSON.stringify(Project.ownershipProjection(verified))
        const canonical = matches.find((row) => row.id === canonicalProjectID)
        if (!unchanged || matches.length < 2 || !canonical) {
          conflict({
            worktree,
            canonicalProjectID,
            projectIDs:
              observedProjectIDs.length >= 2 ? observedProjectIDs : [canonicalProjectID, "<duplicate-required>"],
            message: `Expected one unchanged duplicate Project occurrence set for ${worktree}`,
          })
        }
        const workspaceAdmission = db
          .select({ occurrenceID: WorkspaceLifecycleAdmissionTable.occurrence_id })
          .from(WorkspaceLifecycleAdmissionTable)
          .where(inArray(WorkspaceLifecycleAdmissionTable.project_id, observedProjectIDs))
          .get()
        if (workspaceAdmission) {
          conflict({
            worktree,
            canonicalProjectID,
            projectIDs: observedProjectIDs,
            message: `Workspace creation admission ${workspaceAdmission.occurrenceID} blocks Project identity convergence`,
          })
        }
        const maintenanceOperationID = randomUUID()
        acquireProjectMaintenanceFencesInTransaction(db, {
          projectRows: matches,
          operationID: maintenanceOperationID,
          kind: "identity_convergence",
        })
        const duplicates = matches.filter((row) => row.id !== canonicalProjectID)
        const duplicateProjectIDs = duplicates.map((row) => row.id)
        const sandboxes = assertDirectoryAuthorityAvailable({
          canonical,
          duplicates,
          otherProjects: all.filter((row) => !observedProjectIDs.includes(row.id)),
          worktree,
          projectIDs: observedProjectIDs,
        })
        assertImmutableDomainFactsAbsent({
          worktree,
          canonicalProjectID,
          projectIDs: observedProjectIDs,
          duplicateProjectIDs,
          db,
        })
        assertNoEmbeddedProjectIDReferences({
          worktree,
          canonicalProjectID,
          projectIDs: observedProjectIDs,
          duplicateProjectIDs,
          db,
        })

        const migratedRows: Record<string, number> = {
          bus_publication_outbox: 0,
          channel_ingress_accepted: 0,
          permission_ledger: 0,
        }
        for (const mapping of MUTABLE_DOMAIN_MAPPINGS) {
          migratedRows[mapping.name] = mapping.referencedRows(db, duplicateProjectIDs)
        }
        convergeProjectMemory(db, canonicalProjectID, duplicateProjectIDs)
        for (const mapping of MUTABLE_DOMAIN_MAPPINGS) {
          mapping.migrate(db, canonicalProjectID, duplicateProjectIDs)
        }
        for (const mapping of EPHEMERAL_CACHE_MAPPINGS) {
          db.delete(mapping.table).where(inArray(mapping.table.project_id, duplicateProjectIDs)).run()
        }
        db.update(ProjectTable)
          .set({
            name: nullableField(canonical, duplicates, "name") as string | null,
            icon_url: nullableField(canonical, duplicates, "icon_url") as string | null,
            icon_color: nullableField(canonical, duplicates, "icon_color") as string | null,
            time_updated: Date.now(),
            time_initialized: nullableField(canonical, duplicates, "time_initialized") as number | null,
            sandboxes,
            commands: nullableField(canonical, duplicates, "commands") as { start?: string } | null,
          })
          .where(eq(ProjectTable.id, canonicalProjectID))
          .run()
        for (const duplicateProjectID of duplicateProjectIDs) {
          db.delete(ProjectTable).where(eq(ProjectTable.id, duplicateProjectID)).run()
        }
        releaseProjectMaintenanceFencesInTransaction(db, { operationID: maintenanceOperationID })
        receipt = Receipt.parse({
          worktree,
          canonicalProjectID,
          removedProjectIDs: duplicateProjectIDs.sort(),
          migratedRows,
        })
      })
      tokens = []
      return receipt
    } catch (cause) {
      if (ConflictError.isInstance(cause)) throw cause
      return conflict({
        worktree,
        canonicalProjectID,
        projectIDs:
          observedProjectIDs.length >= 2 ? observedProjectIDs : [canonicalProjectID, "<transaction-conflict>"],
        message: `Project identity convergence failed atomically: ${cause instanceof Error ? cause.message : String(cause)}`,
        cause,
      })
    } finally {
      if (tokens.length) ProjectDirectoryAdmission.settleMany(tokens, () => undefined)
    }
  }
}
