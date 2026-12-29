import { type AutomationTarget } from "./contracts"
import { Config } from "@/config/config"
import { GlobalConversationService } from "@/chat/global-chat-service"
import { GlobalCreationAllocation } from "@/project/global-creation-allocation"
import { latestAutomationDefinitionInTransaction, type AutomationRow } from "../automation-projection"
import { Database, NotFoundError, eq } from "@/storage/db"
import { targetForRevision } from "./views"
import { Session } from "@/session"
import { ProjectTable } from "@/project/project.sql"
import { deterministicAutomationID } from "../automation-identity"
import { AutomationRunTable } from "../automation.sql"

export type ExecutionTarget = {
  scope: AutomationTarget["scope"]
  projectID: string | null
  directory?: string
  generation?: string
  allocation?: ReturnType<typeof GlobalCreationAllocation.reserve>
  sessionID?: string
  disposition?: "target_deleted" | "target_archived"
  preflightError?: unknown
}

export function classifySessionTarget(session: {
  kind: string
  timeArchived: number | null | undefined
  projectID?: string
} | undefined, expectedProjectID?: string | null): "target_deleted" | "target_archived" | undefined {
  if (!session || session.kind === "root") return "target_deleted"
  if (expectedProjectID && session.projectID !== expectedProjectID) return "target_deleted"
  if (session.timeArchived !== null && session.timeArchived !== undefined) return "target_archived"
  return undefined
}

export async function executionTargets(job: AutomationRow, fireID: string): Promise<ExecutionTarget[]> {
  const target = Database.use((db) =>
    targetForRevision(db, { revisionID: job.revision_id, scope: job.scope, sessionID: job.session_id }),
  )
  if (target.scope === "session") {
    const session = await Session.get(target.sessionId).catch((error) => {
      if (error instanceof NotFoundError) return undefined
      throw error
    })
    const disposition = classifySessionTarget(
      session ? { kind: session.kind, timeArchived: session.time.archived, projectID: session.projectID } : undefined,
    )
    return !disposition && session
      ? [
          {
            scope: "session",
            projectID: session.projectID,
            directory: session.directory,
            sessionID: session.id,
            generation: Database.use(
              (db) =>
                db
                  .select({ generation: ProjectTable.generation })
                  .from(ProjectTable)
                  .where(eq(ProjectTable.id, session.projectID))
                  .get()?.generation,
            ),
          },
        ]
      : [{ scope: "session", projectID: null, sessionID: target.sessionId, disposition: disposition ?? "target_deleted" }]
  }
  if (target.scope === "global") {
    const runID = deterministicAutomationID("atr", fireID, "global")
    const reserved = Database.use((db) =>
      db.select().from(AutomationRunTable).where(eq(AutomationRunTable.id, runID)).get(),
    )
    if (reserved && !reserved.target_project_generation)
      return [{ scope: "global", projectID: reserved.target_project_id }]
    if (!reserved) {
      try {
        await GlobalConversationService.preflight({
          model: job.model_provider_id && job.model_id ? `${job.model_provider_id}/${job.model_id}` : undefined,
          variant: job.reasoning_effort ?? undefined,
          configSnapshot: await Config.getGlobal(),
        })
      } catch (preflightError) {
        return [{ scope: "global", projectID: null, preflightError }]
      }
    }
    const requestContract = { protocol: "automation-run-project-v1", revisionID: job.revision_id, fireID, runID }
    const allocation = reserved
      ? GlobalCreationAllocation.find({ kind: "automation_run", requestID: runID, requestContract })
      : GlobalCreationAllocation.reserve({
          kind: "automation_run",
          requestID: runID,
          requestContract,
          resolutionSeed: {},
        })
    if (!allocation) throw new Error(`Automation global Run ${runID} has no original Project allocation`)
    if (reserved) {
      const project = reserved.target_project_id
        ? Database.use((db) =>
            db.select().from(ProjectTable).where(eq(ProjectTable.id, reserved.target_project_id!)).get(),
          )
        : undefined
      return [
        {
          scope: "global",
          projectID: reserved.target_project_id,
          generation: reserved.target_project_generation ?? undefined,
          directory: project?.worktree,
          allocation,
        },
      ]
    }
    const created = await GlobalCreationAllocation.materializeProject(allocation)
    const project = Database.use((db) =>
      db.select().from(ProjectTable).where(eq(ProjectTable.id, created.project.id)).get(),
    )
    if (!project) throw new Error(`Automation global allocation ${allocation.id} lost its Project before reservation`)
    return [
      {
        scope: "global",
        projectID: project.id,
        generation: project.generation,
        directory: project.worktree,
        allocation,
      },
    ]
  }
  return Database.readSnapshot(db => {
    // A retired revision can still be read in history. It cannot bind a new generation.
    const current = latestAutomationDefinitionInTransaction(db, job.id)
    return target.projectIds.map((projectID): ExecutionTarget => {
      const project = current?.id === job.revision_id
        ? db.select().from(ProjectTable).where(eq(ProjectTable.id, projectID)).get()
        : undefined
      if (!project) return { scope: "project", projectID, disposition: "target_deleted" }
      return { scope: "project", projectID, generation: project.generation, directory: project.worktree }
    })
  })
}
