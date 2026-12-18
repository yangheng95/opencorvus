import { RsiBudgetLedger } from "./budget-ledger"
import { RsiOperationTable } from "./rsi.sql"
import { RsiOperationStore as Store, withRsiLease, type Command, type Operation } from "./operation-store"
import { RsiPublicationAuthority } from "./publication-authority"
import { RsiRecovery } from "./recovery"
import { RsiDomainError, errorStatuses, type RsiErrorCode } from "./types"
import { assertControlLeaseInTransaction } from "@/engine/control-lease"
import { runWithInitializedIndependentProject } from "@/project/independent-project-owner"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Project } from "@/project/project"
import { SessionTable } from "@/session/session.sql"
import { Database, and, desc, eq, inArray, isNull } from "@/storage/db"
import { Log } from "@/util/log"
import { RsiAuditLog } from "./audit-log"
import { FrictionCollector } from "./friction-collector"
import { GenomeRepository } from "./genome-repo"
import { GenomeOverlayResolver } from "./overlay-resolver"
import { SkillCrystallizer } from "./skill-crystallizer"
import {
  RsiGenerationDiffResponseSchema,
  RsiOverviewResponseSchema,
  type RsiAuditAction,
  type RsiAuditLogItem,
  type RsiGenerationDiffResponse,
  type RsiOverviewResponse,
  type RsiPointerSummary,
  type RsiScope,
} from "./types"

const log = Log.create({ service: "rsi.gateway-daemon" })

const SLEEP_TIME_CHECK_INTERVAL_MS = 30 * 60_000
const ELIGIBLE_ROOT_KINDS = ["assistant", "root", "mission"] as const

let daemonTimer: ReturnType<typeof setInterval> | undefined
let unsubscribePointerEvents: (() => void) | undefined

function resolveRegisteredProject(input: { directory?: string; projectID?: string | null }): {
  id: string
  directory: string
} | null {
  if (input.projectID?.trim()) {
    const id = input.projectID.trim()
    const row = Project.list().find((p) => p.id === id)
    if (row) return { id: row.id, directory: row.worktree }
    const active = ProjectInstanceContext.tryUse()
    if (active?.project?.id === id) return { id, directory: active.directory }
    throw new RsiDomainError("project_not_found")
  }
  if (!input.directory?.trim()) return null
  const found = Project.findByRegisteredDirectory(input.directory.trim())
  if (found) return { id: found.project.id, directory: found.project.worktree }
  return null
}

async function runInProjectContextIfNeeded<R>(
  targetProjectID: string,
  projectDirectory: string,
  fn: () => Promise<R>,
): Promise<R> {
  const active = ProjectInstanceContext.tryUse()
  if ((active && active.project.id === targetProjectID) || !projectDirectory) {
    return await fn()
  }
  return await runWithInitializedIndependentProject({
    directory: projectDirectory,
    fn,
  })
}

export namespace GatewayRsiDaemon {
  let shutdown: Promise<void> | undefined
  export function ensureStarted(): void {
    if (shutdown) throw new RsiDomainError("provider_unavailable")
    if (!unsubscribePointerEvents) {
      unsubscribePointerEvents = GenomeRepository.onPointerChanged(async () => {
        try {
          const [{ PrimaryAssistantRegistry }, { HelperAgentRegistry }, { Skill }] = await Promise.all([
            import("@/agent/primary-assistant-registry"),
            import("@/agent/helper-agent-registry"),
            import("@/skill/skill"),
          ])
          PrimaryAssistantRegistry.resetAll()
          HelperAgentRegistry.resetAll()
          await Skill.state.resetAll().catch(() => undefined)
        } catch {}
      })
    }

    if (daemonTimer) return
    Store.start()
    startup = GenomeRepository.ensureInitialized({ scope: "global" })
      .then(async () => {
        await RsiRecovery.replay()
        await RsiRecovery.scan(resume)
      })
      .catch((error) => log.error("RSI startup failed", { error }))
    daemonTimer = setInterval(() => {
      void runScheduledMaintenance().catch((error) => log.warn("RSI maintenance failed", { error }))
    }, SLEEP_TIME_CHECK_INTERVAL_MS)
    daemonTimer.unref?.()
  }

  let startup: Promise<void> | undefined
  let tick: Promise<{ ran: boolean; reason?: string }> | undefined
  export async function stop(): Promise<void> {
    if (shutdown) return shutdown
    shutdown = drain().finally(() => { shutdown = undefined })
    await shutdown
  }

  async function drain(): Promise<void> {
    if (daemonTimer) {
      clearInterval(daemonTimer)
      daemonTimer = undefined
    }
    unsubscribePointerEvents?.()
    unsubscribePointerEvents = undefined
    await Store.stop()
    await Promise.allSettled([startup, tick])
  }

  export async function runScheduledMaintenance(): Promise<{ ran: boolean; reason?: string }> {
    if (tick) return { ran: false, reason: "already_running_in_process" }
    tick = withRsiLease("daemon", "global", async (fence) => {
      await RsiRecovery.scan(resume)
      const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
      if (ptr.factoryMode || !ptr.autoEvolveEnabled) return { ran: false, reason: "disabled" }
      const clusters = FrictionCollector.listFrictionClusters({ limit: 5 })
      const policy = GenomeOverlayResolver.resolveMetaPolicy({ ignoreAmbientPin: true })
      if (!clusters.some((c) => c.projectCount >= policy.min_cross_project_count_for_global))
        return { ran: false, reason: "no_cross_project_cluster" }
      Database.immediateTransaction((db) => assertControlLeaseInTransaction(db, fence))
      await submit(
        "evolve",
        {
          scope: "global",
          projectID: null,
          expected: ptr.deployment,
          idempotencyKey: "maintenance:" + Math.floor(Date.now() / SLEEP_TIME_CHECK_INTERVAL_MS),
          automatic: true,
          mode: "evolve",
          maxTier: 2,
        },
        true,
      )
      return { ran: true }
    }).finally(() => {
      tick = undefined
    })
    return tick
  }

  export async function overview(input?: {
    directory?: string
    projectID?: string | null
    scope?: RsiScope
  }): Promise<RsiOverviewResponse> {
    ensureStarted()
    const resolvedProject = resolveRegisteredProject({
      directory: input?.directory,
      projectID: input?.projectID,
    })
    const projectID = resolvedProject?.id ?? null
    const globalPtr = await GenomeRepository.ensureInitialized({ scope: "global" })
    const globalTree = await GenomeRepository.readTree({
      scope: "global",
      commitSha: globalPtr.activeCommit,
    })

    let projectPtr: RsiPointerSummary | null = null
    let projectTree: ReadonlyMap<string, string> | null = null
    if (projectID) {
      projectPtr = await GenomeRepository.ensureInitialized({ scope: "project", projectID })
      projectTree = await GenomeRepository.readTree({
        scope: "project",
        commitSha: projectPtr.activeCommit,
        projectID,
      })
    }

    const activeViewScope: RsiScope = input?.scope === "project" && projectID ? "project" : "global"
    const recentGenerations = await GenomeRepository.listGenerations({
      scope: activeViewScope,
      projectID: activeViewScope === "project" ? projectID : null,
      limit: 20,
    })

    return RsiOverviewResponseSchema.parse({
      operations: Store.recent(activeViewScope === "project" ? projectPtr!.scopeKey : "global"),
      global: globalPtr,
      project: projectPtr,
      globalInventory: GenomeOverlayResolver.computeInventory(globalTree),
      projectInventory: projectTree ? GenomeOverlayResolver.computeInventory(projectTree) : null,
      frictionClusters: FrictionCollector.listFrictionClusters({
        projectID: activeViewScope === "project" ? projectID : null,
        limit: 15,
      }),
      evalBank: FrictionCollector.evalBankSummary({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
      }),
      skills: SkillCrystallizer.listSkills({ projectID }),
      recentGenerations,
      recentLogs: RsiAuditLog.list({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
        limit: 40,
      }),
      assets: GenomeOverlayResolver.listEffectiveAssetFiles({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
      }),
    })
  }

  export function listLogs(input?: {
    scope?: RsiScope
    directory?: string
    projectID?: string | null
    before?: number
    action?: RsiAuditAction
    limit?: number
  }): RsiAuditLogItem[] {
    const projectID =
      input?.scope === "project"
        ? (resolveRegisteredProject({ directory: input.directory, projectID: input.projectID })?.id ?? null)
        : null
    return RsiAuditLog.list({
      scope: input?.scope,
      projectID,
      action: input?.action,
      before: input?.before,
      limit: input?.limit,
    })
  }

  export async function generationDiff(input: {
    scope: RsiScope
    directory?: string
    projectID?: string | null
    commitSha: string
    baseCommitSha?: string
  }): Promise<RsiGenerationDiffResponse> {
    const projectID =
      input.scope === "project"
        ? (resolveRegisteredProject({ directory: input.directory, projectID: input.projectID })?.id ?? null)
        : null
    const diff = await GenomeRepository.diffCommit({
      scope: input.scope,
      projectID,
      commitSha: input.commitSha,
      baseCommitSha: input.baseCommitSha,
    })
    return RsiGenerationDiffResponseSchema.parse({
      scope: input.scope,
      commitSha: input.commitSha,
      baseCommitSha: diff.baseCommitSha,
      diffText: diff.diffText,
      generation: diff.generation,
    })
  }

  function resume(op: Operation) {
    return Store.launch(op, async (ctx) => {
      const request = op.request as Command
      const execute = async () => {
        if (request.mode === "crystallize" && request.projectID) {
          const sessionID =
            request.sessionID ??
            ctx.op.result?.sessionID ??
            Database.use((db) =>
              db
                .select({ id: SessionTable.id })
                .from(SessionTable)
                .where(
                  and(
                    eq(SessionTable.project_id, request.projectID!),
                    inArray(SessionTable.kind, [...ELIGIBLE_ROOT_KINDS]),
                    isNull(SessionTable.parent_id),
                  ),
                )
                .orderBy(desc(SessionTable.time_updated))
                .limit(1)
                .get(),
            )?.id
          if (!sessionID) throw new RsiDomainError("invalid_request")
          Database.immediateTransaction((db) => {
            RsiBudgetLedger.assertRunning(db, ctx)
            ctx.op.result = { ...ctx.op.result, sessionID }
            db.update(RsiOperationTable).set({ result: ctx.op.result }).where(eq(RsiOperationTable.id, op.id)).run()
          })
        }
        await RsiPublicationAuthority.execute(ctx)
      }
      const target = request.projectID ? resolveRegisteredProject({ projectID: request.projectID }) : null
      if (target && ["edit", "evolve", "skill", "revert", "approve"].includes(op.kind))
        return runInProjectContextIfNeeded(target.id, target.directory, execute)
      return execute()
    })
  }
  export async function submit(kind: string, request: Command, wait = false) {
    if (request.scope === "project" && !request.projectID) throw new RsiDomainError("project_identity_required")
    if (request.scope === "global" && request.projectID !== null) throw new RsiDomainError("invalid_request")
    if (request.projectID) resolveRegisteredProject({ projectID: request.projectID })
    if (GenomeRepository.isFactoryMode()) throw new RsiDomainError("factory_mode_locked")
    ensureStarted()
    const { op, created } = Store.enqueue(kind, request)
    if (created) {
      const running = resume(op)
      if (wait) await running
      else void running.catch((error) => log.error("RSI execution failed", { operationID: op.id, error }))
    }
    const result = Store.get(op.id)
    if (
      wait &&
      ["failed", "rejected", "conflict"].includes(result.state) &&
      Object.hasOwn(errorStatuses, result.reasonCode)
    )
      throw new RsiDomainError(result.reasonCode as RsiErrorCode, {
        scopeKey: op.scope_key,
        operationID: op.id,
        correlationID: op.correlation_id,
      })
    return kind === "cancel" ? Store.get(String(request.operationID)) : result
  }
  export async function crystallizeFromSession(input: { projectID: string; sessionID: string; abort?: AbortSignal }) {
    const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID: input.projectID })
    input.abort?.throwIfAborted()
    if (!ptr.autoEvolveEnabled) return
    return submit(
      "evolve",
      {
        scope: "project",
        projectID: input.projectID,
        sessionID: input.sessionID,
        automatic: true,
        mode: "crystallize",
        maxTier: 2,
        expected: ptr.deployment,
        idempotencyKey: "crystallize:" + input.sessionID,
      },
      true,
    )
  }
}
