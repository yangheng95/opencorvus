import { ProjectDirectoryAdmission } from "@/project/directory-admission"
import z from "zod"
import { Project } from "../project/project"
import { Database, eq } from "../storage/db"
import { ProjectDirectoryAdmissionTable } from "../project/project.sql"
import { observeRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { WorktreeReadiness } from "./readiness"
import path from "path"

const HistoricalResetOperationIdentity = z.object({
  version: z.literal(2),
  projectID: z.string().min(1),
  directoryKey: z.string().min(1),
  ...ProjectDirectoryAdmission.PhysicalOccurrence.shape,
  branch: z.string(),
  requestedRef: z.string().min(1),
  targetCommit: z.string().regex(/^[0-9a-f]{40,64}$/),
})
const ResetOperationIdentity = z.union([
  HistoricalResetOperationIdentity.extend({ version: z.literal(3), requestOperationID: z.string().min(1).max(200) }),
  HistoricalResetOperationIdentity,
])
export type ResetOperationIdentity = z.infer<typeof ResetOperationIdentity>

export function resetOperationID(identity: ResetOperationIdentity): string {
  return `worktree-reset:${Buffer.from(JSON.stringify(identity), "utf8").toString("base64url")}`
}

export function parseResetOperationID(operationID: string): ResetOperationIdentity | undefined {
  const prefix = "worktree-reset:"
  if (!operationID.startsWith(prefix)) return undefined
  try {
    return ResetOperationIdentity.parse(
      JSON.parse(Buffer.from(operationID.slice(prefix.length), "base64url").toString("utf8")),
    )
  } catch {
    return undefined
  }
}

/** Resolve only this domain's abandoned fence, before Project registration
 * needs the namespace. No Git or startup action is part of recovery. */
export async function recoverAbandonedResets(input: { projectID: string; directory: string }): Promise<void> {
  const project = Project.occurrence(input.projectID)
  if (!project) return
  const directoryKey = await ProjectDirectoryAdmission.key(input.directory)
  const rows = Database.use((db) =>
    db
      .select()
      .from(ProjectDirectoryAdmissionTable)
      .where(eq(ProjectDirectoryAdmissionTable.kind, "reclamation"))
      .all(),
  )
  for (const row of rows) {
    if (!ProjectDirectoryAdmission.overlaps(directoryKey, row.directory_key)) continue
    const source = parseResetOperationID(
      ProjectDirectoryAdmission.domainOperationID(input.projectID, row.operation_id) ?? "",
    )
    if (!source || source.projectID !== input.projectID || source.directoryKey !== row.directory_key) continue
    const token: ProjectDirectoryAdmission.Token & { timeCreated: number } = {
      directory: row.directory,
      directoryKey: row.directory_key,
      generation: row.generation,
      operationID: row.operation_id,
      kind: "reclamation",
      timeCreated: row.time_created,
      owner: {
        pid: row.owner_pid,
        processInstanceID: row.owner_process_instance_id,
        occurrenceID: row.owner_occurrence_id,
      },
    }
    if (observeRuntimeProcessOccurrence(token.owner) !== "dead_or_reused") continue
    await WorktreeReadiness.withHistoricalOwner(row.directory_key, async () => {
      const stillCurrent = Database.use((db) =>
        db
          .select()
          .from(ProjectDirectoryAdmissionTable)
          .where(eq(ProjectDirectoryAdmissionTable.directory_key, row.directory_key))
          .get(),
      )
      if (!stillCurrent || stillCurrent.generation !== row.generation) return
      ProjectDirectoryAdmission.assertOwnedNow(token)
      if (observeRuntimeProcessOccurrence(token.owner) !== "dead_or_reused") return
      const resource = await ProjectDirectoryAdmission.resolve(source.directoryKey)
      const physical = await ProjectDirectoryAdmission.observeDirectory(resource.physicalPath).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined
          throw error
        },
      )
      const samePhysical =
        resource.directoryKey === row.directory_key &&
        physical &&
        ProjectDirectoryAdmission.sameOccurrence(source, physical)
      const exact = samePhysical
        ? await WorktreeReadiness.inspect({
            directory: source.directoryKey,
            projectID: input.projectID,
            projectGeneration: project.generation,
          })
        : undefined
      if (exact?.resetOperationID === row.operation_id && exact.resetAdmission?.generation === row.generation) {
        if (exact.populated) await WorktreeReadiness.commitReady(exact.id)
        else await WorktreeReadiness.preserve(exact.id)
      } else {
        const history = await WorktreeReadiness.history(
          row.directory,
          { projectID: input.projectID, projectGeneration: project.generation },
          row.directory_key,
        )
        const prior = history.find((item) => {
          const admission = item.intent.payload.resetAdmission as { generation?: string } | undefined
          return admission?.generation === row.generation && item.terminal?.payload.disposition === "resource_retired"
        })
        const id =
          prior?.intent.occurrenceID ??
          (await WorktreeReadiness.begin(
            {
              projectID: input.projectID,
              projectGeneration: project.generation,
              directory: row.directory,
              branch: source.branch.replace(/^refs\/heads\//, ""),
              name: path.basename(row.directory),
              primaryBranch: source.requestedRef,
              startup: { project: "", extra: "" },
              resetOperationID: row.operation_id,
              resetAdmission: {
                directory: token.directory,
                directoryKey: token.directoryKey,
                generation: token.generation,
                operationID: token.operationID,
                kind: "reclamation",
                owner: token.owner,
                timeCreated: row.time_created,
              },
              resetOrigin: "historical_unknown",
            },
            {
              physicalPath: samePhysical ? resource.physicalPath : source.directoryKey,
              directoryKey: row.directory_key,
            },
          ))
        if (samePhysical) {
          await WorktreeReadiness.markCreated(id, source)
          await WorktreeReadiness.preserve(id)
        } else await WorktreeReadiness.retire(id)
      }
      // Domain evidence is durable before this exact old generation is released.
      ProjectDirectoryAdmission.settleAbandoned(token)
    })
  }
}
