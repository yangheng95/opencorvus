import { runOutsideInstanceContext } from "@/project/instance"
import { sql as querySQL } from "@/storage/db"
import { EvalBank } from "./eval-bank"
import { RsiOperationStore as Store, withRsiLease, type Command, type Operation } from "./operation-store"
import { RsiPublicationAuthority } from "./publication-authority"
import { RsiRecovery } from "./recovery"
import { RsiDomainError, errorStatuses, type RsiErrorCode } from "./types"
import { assertControlLeaseInTransaction } from "@/engine/control-lease"
import { runWithInitializedIndependentProject } from "@/project/independent-project-owner"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Project } from "@/project/project"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"
import { QualityDiversity } from "./quality-diversity"
import { evolutionLimits, pointer } from "./operator-policy"
import { assessAutoEvolutionTrigger, scheduleAutomaticEvolution } from "./learning-queue"
import { FactoryGenomeAssets } from "./factory-assets"
import { revertEdits } from "./revert"
import type { ScopeRef } from "./types"
import { RsiEventFeed } from "./event-feed"
import { applyRsiRetention, reclaimReplayWorkspaces } from "./retention"
import { FrictionCollector } from "./friction-collector"
import { GenomeRepository } from "./genome-repo"
import { EffectiveGenome } from "./effective-genome"
import { SkillCrystallizer } from "./skill-crystallizer"
import {
  RsiGenerationDiffResponseSchema,
  RsiOverviewResponseSchema,
  type RsiGenerationDiffResponse,
  type RsiOverviewResponse,
  type RsiPointerSummary,
  type RsiScope,
} from "./types"

const log = Log.create({ service: "rsi.gateway-daemon" })

const SLEEP_TIME_CHECK_INTERVAL_MS = 30 * 60_000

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
        await RsiRecovery.scan(resume)
        applyRsiRetention()
        await reclaimReplayWorkspaces()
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
    shutdown = drain().finally(() => {
      shutdown = undefined
    })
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

  async function schedulePruning() {
    const scopes = Database.use((db) =>
      db.all<{ key: string; projectID: string | null; cycles: number }>(querySQL`
      SELECT p.scope_key key,p.project_id projectID,count(*) cycles FROM rsi_genome_pointer p
      JOIN rsi_operation o ON o.scope_key=p.scope_key
      LEFT JOIN project pr ON pr.id=p.project_id
      WHERE json_extract(p.policy,'$.autoEvolveEnabled')=1 AND pr.replay_run_id IS NULL
      AND o.kind='evolve' AND json_extract(o.request,'$.mode') IN ('evolve','crystallize')
      AND o.state IN ('activated','promoted','noop','rejected') GROUP BY p.scope_key`),
    )
    for (const { key, projectID, cycles } of scopes) {
      const scope = projectID ? "project" : "global"
      const pointer = GenomeRepository.getPointerSync(scope, projectID)
      if (!pointer || pointer.stagedOperationID) continue
      const policy = EffectiveGenome.resolveMetaPolicy({ projectID, ignoreAmbientPin: true })
      const period = Math.floor(cycles / policy.prune_every_n_cycles)
      if (period < 1) continue
      const idempotencyKey = "prune:" + policy.prune_every_n_cycles + ":" + period
      if (
        Database.use((db) =>
          db.get(querySQL`SELECT 1 FROM rsi_operation WHERE scope_key=${key} AND idem=${idempotencyKey}`),
        )
      )
        continue
      if (
        !SkillCrystallizer.listSkills({ projectID }).some(
          (s) => s.scopeKey === key && s.lifecycle === "prune_candidate",
        )
      )
        continue
      await submit("evolve", {
        scope,
        projectID,
        expected: pointer.deployment,
        idempotencyKey,
        automatic: true,
        mode: "prune",
        maxTier: 2,
      })
    }
  }
  export async function runScheduledMaintenance(): Promise<{ ran: boolean; reason?: string }> {
    if (tick) return { ran: false, reason: "already_running_in_process" }
    tick = withRsiLease("daemon", "global", async (fence) => {
      await RsiRecovery.scan(resume)
      applyRsiRetention()
      await schedulePruning()
      const projectScopes = Database.use((db) =>
        db.all<{ projectID: string }>(querySQL`
          SELECT p.project_id AS projectID
          FROM rsi_genome_pointer p
          JOIN project pr ON pr.id = p.project_id
          WHERE p.project_id IS NOT NULL
            AND pr.replay_run_id IS NULL
            AND json_extract(p.policy, '$.autoEvolveEnabled') = 1
        `),
      )
      for (const { projectID } of projectScopes) {
        Database.immediateTransaction((db) => {
          assertControlLeaseInTransaction(db, fence)
          scheduleAutomaticEvolution(db, { scope: "project", projectID, mode: "crystallize" })
        })
      }
      const ptr = await GenomeRepository.ensureInitialized({ scope: "global" })
      if (ptr.factoryMode || !ptr.autoEvolveEnabled) return { ran: false, reason: "disabled" }
      const policy = EffectiveGenome.resolveMetaPolicy({ ignoreAmbientPin: true })
      const minProjects = Math.max(evolutionLimits.minProjects, policy.min_cross_project_count_for_global)
      const outcome = Database.immediateTransaction((db) => {
        assertControlLeaseInTransaction(db, fence)
        return scheduleAutomaticEvolution(db, {
          scope: "global",
          projectID: null,
          mode: "evolve",
          minProjects,
        })
      })
      if (!outcome.scheduled) return { ran: false, reason: outcome.readiness.reason }
      await resume(outcome.scheduled)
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

    const key = activeViewScope === "project" ? projectPtr!.scopeKey : "global"
    return RsiOverviewResponseSchema.parse({
      gatewayInstanceID: Database.Identity(),
      eliteCommits: Database.transaction((db) => QualityDiversity.commits(db, key)),
      lineage: Database.use((db) =>
        db.all(
          querySQL`SELECT a.id,a.prior_id priorID,a.commit_sha commitSha,b.commit_sha priorCommit,o.updated_ms time FROM rsi_activation a JOIN rsi_operation o ON o.id=a.id LEFT JOIN rsi_activation b ON b.id=a.prior_id WHERE a.scope_key=${key} ORDER BY a.rowid DESC`,
        ),
      ),
      plans: Database.use((db) =>
        db
          .all<{
            id: string
            operationID: string
            state: string
            base: number
            candidate: number
            total: number
            reason: string | null
            verifiers: string
          }>(
            querySQL`
      SELECT p.id,p.op_id operationID,p.state,
       count(*) FILTER(WHERE r.arm='base' AND r.state IN ('pass','fail')) base,
       count(*) FILTER(WHERE r.arm='candidate' AND r.state IN ('pass','fail')) candidate,
       count(*) FILTER(WHERE r.arm='base' AND r.attempt=1) total,
       max(json_extract(r.evidence_ref,'$.reason')) FILTER(WHERE NOT EXISTS(
        SELECT 1 FROM rsi_capsule_run retry WHERE retry.plan_id=r.plan_id AND retry.pair_id=r.pair_id
        AND retry.arm=r.arm AND retry.rep=r.rep AND retry.attempt>r.attempt)) reason,
       json_group_array(distinct json_extract(m.context_ref,'$.verifier.kind')) FILTER(WHERE m.plan_id IS NOT NULL) verifiers
      FROM rsi_evaluation_plan p JOIN rsi_operation o ON p.op_id=o.id LEFT JOIN rsi_plan_member m ON m.plan_id=p.id LEFT JOIN rsi_capsule_run r ON r.plan_id=p.id AND r.pair_id=m.pair_id
      WHERE o.scope_key=${activeViewScope === "project" ? projectPtr!.scopeKey : "global"} GROUP BY p.id ORDER BY p.rowid DESC LIMIT 12`,
          )
          .map((p) => ({ ...p, verifiers: JSON.parse(p.verifiers) })),
      ),
      operations: Store.recent(activeViewScope === "project" ? projectPtr!.scopeKey : "global"),
      global: globalPtr,
      project: projectPtr,
      globalInventory: EffectiveGenome.computeInventory(globalTree),
      projectInventory: projectTree ? EffectiveGenome.computeInventory(projectTree) : null,
      frictionClusters: FrictionCollector.listFrictionClusters({
        projectID: activeViewScope === "project" ? projectID : null,
        limit: 15,
      }),
      replaySources: projectID
        ? Database.use((db) =>
            db.all(querySQL`
        SELECT o.idem occurrenceID,coalesce(t.title,s.title) title,o.updated_ms time,
          json_extract(o.request,'$.kind') kind,json_extract(o.request,'$.terminalAssistantMessageID') delivery,
          json_extract(m.data,'$.agent') agent,
          (SELECT json_extract(w.payload,'$.workspace.snapshotTreeOID') FROM session_event w
            WHERE w.session_id=s.id AND w.kind='session_control' AND json_extract(w.payload,'$.control_kind')='rsi_workspace'
              AND w.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq')
              ORDER BY w.seq LIMIT 1) initialTree
        FROM rsi_operation o JOIN session s ON s.id=json_extract(o.request,'$.sessionID')
        JOIN message m ON m.session_id=s.id AND m.id=json_extract(o.request,'$.terminalAssistantMessageID')
        LEFT JOIN engine_task t ON t.id=json_extract(o.request,'$.taskID')
        WHERE o.kind='observe' AND o.scope_key=${"project:" + projectID} AND s.project_id=${projectID}
        AND json_extract(o.result,'$.terminal') IN ('completed','accepted','resolved')
        AND EXISTS (SELECT 1 FROM session_event e JOIN message u ON u.id=e.ref_id
          WHERE e.session_id=s.id AND e.kind='user_input' AND json_extract(u.data,'$.author')='user'
            AND e.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq'))
        ORDER BY o.updated_ms DESC,o.id LIMIT 20`),
          )
        : [],
      evalBank: EvalBank.summary({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
      }),
      skills: SkillCrystallizer.listSkills({ projectID: activeViewScope === "project" ? projectID : null }).filter(
        (skill) => skill.scopeKey === key,
      ),
      recentGenerations,
      recentLogs: RsiEventFeed.logs({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
        limit: 40,
      }).logs,
      assets: EffectiveGenome.listEffectiveAssetFiles({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
        includeBuiltinToolPrompts: (activeViewScope === "project" ? projectPtr! : globalPtr).allowBuiltinToolEvolution,
      }),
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

  export function wake(op: Operation) {
    if (!daemonTimer || shutdown) return
    void resume(op).catch((error) => {
      if (!(error instanceof RsiDomainError && error.code === "lease_busy"))
        log.error("RSI execution failed", { operationID: op.id, error })
    })
  }
  function resume(op: Operation) {
    return Database.runOutsideContext(() =>
      runOutsideInstanceContext(() =>
        Store.launch(op, async (ctx) => {
          const request = op.request as Command
          const execute = () => RsiPublicationAuthority.execute(ctx)
          const target = request.projectID ? resolveRegisteredProject({ projectID: request.projectID }) : null
          if (target && ["edit", "evolve", "skill", "revert", "approve"].includes(op.kind))
            return runWithInitializedIndependentProject({
              directory: target.directory,
              signal: ctx.signal,
              fn: execute,
            })
          return execute()
        }),
      ),
    )
  }
  export async function submit(kind: string, request: Command, wait = false) {
    if (request.scope === "project" && !request.projectID) throw new RsiDomainError("project_identity_required")
    if (request.scope === "global" && request.projectID !== null) throw new RsiDomainError("invalid_request")
    if (request.projectID) resolveRegisteredProject({ projectID: request.projectID })
    if (GenomeRepository.isFactoryMode()) throw new RsiDomainError("factory_mode_locked")
    ensureStarted()
    const { op, created } = Store.enqueue(
      kind,
      request,
      undefined,
      kind === "revert"
        ? (db) =>
            revertEdits(
              db,
              { scope: request.scope, projectID: request.projectID } as ScopeRef,
              request.expected,
              String(request.revertedActivationID),
            )
        : kind === "edit"
          ? (db) => {
              const current = pointer(db, request.expected.scopeKey)
              const assetPath = String(request.path ?? "")
              if (
                request.content !== null &&
                !current.policy.allowBuiltinToolEvolution &&
                FactoryGenomeAssets.isBuiltinToolPromptPath(assetPath)
              ) {
                throw new RsiDomainError("builtin_tool_evolution_disabled", {
                  affectedAssets: [assetPath],
                })
              }
            }
          : kind === "evolve" && request.automatic === true && request.mode !== "prune"
            ? (db) => {
                const readiness = assessAutoEvolutionTrigger(db, request.expected.scopeKey)
                if (!readiness.ready) {
                  throw new RsiDomainError(
                    readiness.reason === "auto_evolve_disabled"
                      ? "operator_policy_denied"
                      : readiness.reason === "factory_mode"
                        ? "factory_mode_locked"
                        : "insufficient_evidence",
                    { scopeKey: request.expected.scopeKey },
                    readiness.reason,
                  )
                }
              }
            : undefined,
    )
    if (created) {
      if (wait) await resume(op)
      else wake(op)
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
}
