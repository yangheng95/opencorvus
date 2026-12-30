import { runOutsideInstanceContext } from "@/project/instance"
import { runtimeProfileID } from "@/snapshot/materialize"
import { liveRsiOperation } from "./rsi.sql"
import { sql as querySQL } from "@/storage/db"
import { EvalBank } from "./eval-bank"
import { RsiOperationStore as Store, withRsiLease, type Command, type Operation } from "./operation-store"
import { RsiPublicationAuthority } from "./publication-authority"
import { RsiRecovery } from "./recovery"
import { RsiDomainError } from "./types"
import { assertMutationIdentity } from "./contracts/mutations"
import { assertControlLeaseInTransaction } from "@/engine/control-lease"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Project } from "@/project/project"
import { Database } from "@/storage/db"
import { Log } from "@/util/log"
import { QualityDiversity } from "./quality-diversity"
import { evolutionPolicy, pointer } from "./operator-policy"
import { daemonLimits } from "./kernel-limits"
import { assessPatrol, assessAutoEvolutionTrigger, scheduleGatewayCuration } from "./learning-queue"
import { assertToolPromptWrites, assertValidGenomeEditPath, manualAssetEdits } from "./generation-basis"
import { revertEdits } from "./revert"
import type { ScopeRef } from "./types"
import { RsiEventFeed } from "./event-feed"
import { applyRsiRetention, maintainGenomeRepositories, reclaimReplayWorkspaces } from "./retention"
import { ReplayHarness } from "./replay-harness"
import { FrictionCollector } from "./friction-collector"
import { GenomeRepository } from "./genome-repo"
import { EffectiveGenome } from "./effective-genome"
import { ensureGenomeExpertSquadBridge } from "./expert-squad-bridge"
import { SkillCrystallizer } from "./skill-crystallizer"
import {
  RsiAssetEditRequestSchema,
  RsiQualificationSchema,
  RsiGenerationDiffResponseSchema,
  RsiOverviewResponseSchema,
  type RsiGenerationDiffResponse,
  type RsiOverviewResponse,
  type RsiPointerState,
  type RsiPointerSummary,
  type RsiScope,
} from "./types"

const log = Log.create({ service: "rsi.gateway-daemon" })

const GENOME_GC_INTERVAL_MS = 6 * 3_600_000

type PatrolResult = { ran: boolean; reason?: string }
interface DaemonRuntime {
  generation: number
  abort: AbortController
  invalidations: Set<Promise<void>>
  unsubscribe?: () => void
  timer?: ReturnType<typeof setTimeout>
  wakeAt?: number
  firstPatrolAt: number
  lastGenomeGcAt?: number
  tick?: Promise<PatrolResult>
}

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
  let generation = 0
  let runtime: DaemonRuntime | undefined
  let shutdown: Promise<void> | undefined
  let settling = false

  function active(owner: DaemonRuntime) {
    return runtime?.generation === owner.generation && !owner.abort.signal.aborted && !shutdown && !settling
  }

  export function acquireProcessSettlementGate() {
    if (settling) throw new RsiDomainError("provider_unavailable")
    settling = true
    const restart = !!runtime
    let released = false
    function release(rollback: boolean) {
      if (released) return
      released = true
      settling = false
      if (rollback && restart) ensureStarted()
    }
    return {
      commit: () => release(false),
      rollback: () => release(true),
      [Symbol.dispose]: () => release(true),
    }
  }

  async function invalidate() {
    const [{ PrimaryAssistantRegistry }, { HelperAgentRegistry }, { Skill }, { ExpertSquadRegistry }] =
      await Promise.all([
        import("@/agent/primary-assistant-registry"),
        import("@/agent/helper-agent-registry"),
        import("@/skill/skill"),
        import("@/expert-squad/registry"),
      ])
    PrimaryAssistantRegistry.resetAll()
    HelperAgentRegistry.resetAll()
    await Skill.state.resetAll().catch((error) => log.warn("Skill invalidation failed", { error }))
    await ExpertSquadRegistry.invalidateAvailable().catch((error) => log.warn("Squad invalidation failed", { error }))
  }

  export function ensureStarted(): void {
    if (shutdown || settling) throw new RsiDomainError("provider_unavailable")
    if (runtime) return
    ensureGenomeExpertSquadBridge()
    Store.start()
    const owner: DaemonRuntime = {
      generation: ++generation,
      abort: new AbortController(),
      invalidations: new Set(),
      firstPatrolAt: Date.now() + daemonLimits.initialPatrolDelayMs,
    }
    runtime = owner
    owner.unsubscribe = GenomeRepository.onPointerChanged(() => {
      const pending = invalidate()
        .catch((error) => log.warn("RSI cache invalidation failed", { error }))
        .finally(() => owner.invalidations.delete(pending))
      owner.invalidations.add(pending)
      return pending
    })
    Database.runOutsideContext(() => runOutsideInstanceContext(() => startCycle(owner, false)))
  }

  export function stop(): Promise<void> {
    if (shutdown) return shutdown
    const owner = runtime
    // Publish the admission fence before abort listeners can re-enter.
    shutdown = Promise.resolve()
      .then(async () => {
        if (owner) {
          owner.abort.abort()
          if (owner.timer) clearTimeout(owner.timer)
          owner.unsubscribe?.()
        }
        try {
          await Store.stop()
        } finally {
          await Promise.allSettled([owner?.tick, ...(owner?.invalidations ?? [])])
        }
      })
      .finally(() => {
        runtime = undefined
        shutdown = undefined
      })
    return shutdown
  }

  function hasDuePruneCandidate(ptr: RsiPointerState | undefined): boolean {
    if (!ptr || ptr.stagedOperationID || !ptr.autoEvolveEnabled || !ptr.cycleCounter) return false
    const { projectID, scopeKey } = ptr
    const policy = EffectiveGenome.resolveMetaPolicy({ projectID, ignoreAmbientPin: true })
    if (ptr.cycleCounter < policy.prune_every_n_cycles) return false
    const operator = Database.use((db) => pointer(db, scopeKey))
    if (!evolutionPolicy(operator.policy, operator.daily_micro, policy).allowedModules.includes("skill")) return false
    return SkillCrystallizer.listSkills({ projectID }).some(
      (s) => s.scopeKey === scopeKey && s.lifecycle === "prune_candidate",
    )
  }

  function schedule(owner: DaemonRuntime, at: number) {
    if (!active(owner) || (owner.wakeAt !== undefined && owner.wakeAt <= at)) return
    if (owner.timer) clearTimeout(owner.timer)
    owner.wakeAt = at
    if (owner.tick) return
    owner.timer = setTimeout(
      () => {
        owner.timer = undefined
        owner.wakeAt = undefined
        if (active(owner)) startCycle(owner, Date.now() >= owner.firstPatrolAt)
      },
      Math.max(1, at - Date.now()),
    )
    owner.timer.unref?.()
  }

  function retry(owner: DaemonRuntime, error?: unknown, scopeKey?: string) {
    if (error) log.warn("RSI maintenance failed", { scopeKey, error })
    schedule(owner, Date.now() + daemonLimits.maintenanceRetryMs)
  }

  export function automaticPatrolScopes() {
    return Database.use((db) =>
      db.all<{
        key: string
        projectID: string | null
        last: number | null
        failedAt: number | null
      }>(querySQL`
      SELECT p.scope_key key,p.project_id projectID,
        (SELECT max(created_ms) FROM rsi_operation WHERE scope_key=p.scope_key AND kind='evolve'
          AND ${liveRsiOperation()} AND json_extract(request,'$.retiredProjectGeneration') IS NULL
          AND json_extract(request,'$.automatic')=1 AND json_extract(request,'$.curation') IS NULL) last,
        (SELECT updated_ms FROM rsi_operation WHERE scope_key=p.scope_key AND kind='evolve'
          AND ${liveRsiOperation()} AND json_extract(request,'$.retiredProjectGeneration') IS NULL
          AND json_extract(request,'$.automatic')=1 AND json_extract(request,'$.mode')='curate'
          AND state IN ('failed','conflict','rejected') ORDER BY rowid DESC LIMIT 1) failedAt
      FROM rsi_genome_pointer p LEFT JOIN project pr ON pr.id=p.project_id
      WHERE (p.scope_key='global' OR (pr.id IS NOT NULL AND pr.replay_run_id IS NULL))
        AND json_extract(p.policy,'$.autoEvolveEnabled')=1 ORDER BY p.scope_key DESC`),
    )
  }

  function patrol(owner: DaemonRuntime) {
    const now = Date.now()
    const scopes = automaticPatrolScopes()
    const ready: {
      key: string
      scope: RsiScope
      projectID: string | null
      hasPruneCandidate: boolean
      last: number
      mature: number
    }[] = []
    let reason = "disabled"
    for (const { key, projectID, last, failedAt } of scopes) {
      try {
        const scope = projectID === null ? "global" : "project"
        const hasPruneCandidate = hasDuePruneCandidate(GenomeRepository.getPointerSync(scope, projectID))
        const { readiness, matureAt } = Database.transaction((db) => assessPatrol(db, key, { now, hasPruneCandidate }))
        if (readiness.nextEligibleAt && readiness.nextEligibleAt > now) schedule(owner, readiness.nextEligibleAt)
        if (!readiness.ready) {
          reason = readiness.reason
          continue
        }
        if (failedAt && failedAt + daemonLimits.maintenanceRetryMs > now) {
          schedule(owner, failedAt + daemonLimits.maintenanceRetryMs)
          reason = "retry_pending"
          continue
        }
        ready.push({ key, scope, projectID, hasPruneCandidate, last: last ?? -1, mature: matureAt ?? now })
      } catch (error) {
        retry(owner, error, key)
      }
    }
    ready.sort((a, b) => a.last - b.last || a.mature - b.mature || a.key.localeCompare(b.key))
    return { ready, reason }
  }

  async function cycle(owner: DaemonRuntime, allowPatrol: boolean, admitted: Operation[]) {
    const signal = owner.abort.signal
    try {
      await GenomeRepository.ensureInitialized({ scope: "global", reportIntegrityFault: allowPatrol })
    } catch (error) {
      retry(owner, error, "global")
    }
    if (allowPatrol && active(owner)) {
      const deployedProjects = Database.use((db) =>
        db.all<{ project_id: string }>(querySQL`
          SELECT p.project_id
          FROM rsi_genome_pointer p
          JOIN rsi_activation a ON a.id = p.active_id
          JOIN project pr ON pr.id = p.project_id
          WHERE p.project_id IS NOT NULL AND pr.replay_run_id IS NULL AND a.commit_sha != 'factory'
        `),
      )
      for (const { project_id: projectID } of deployedProjects) {
        if (!active(owner)) break
        try {
          await GenomeRepository.ensureInitialized({ scope: "project", projectID, reportIntegrityFault: true })
        } catch (error) {
          retry(owner, error, "project:" + projectID)
        }
      }
    }
    if (!active(owner)) return { ran: false, reason: "provider_unavailable" }
    const { ready, failures, nextWakeAt } = await RsiRecovery.collectRecoverable(signal)
    if (!active(owner)) return { ran: false, reason: "provider_unavailable" }
    for (const failure of failures) retry(owner, failure.error, failure.scopeKey)
    if (nextWakeAt) schedule(owner, nextWakeAt)
    for (const op of ready) wake(op)
    try {
      applyRsiRetention(Date.now(), signal)
      await reclaimReplayWorkspaces(signal)
      const now = Date.now()
      if (allowPatrol && (!owner.lastGenomeGcAt || now - owner.lastGenomeGcAt >= GENOME_GC_INTERVAL_MS)) {
        owner.lastGenomeGcAt = now
        await maintainGenomeRepositories(signal)
      }
    } catch (error) {
      retry(owner, error)
    }
    if (!allowPatrol || !active(owner)) return { ran: false, reason: "recovery" }
    const candidates = patrol(owner)
    if (candidates.ready.length) {
      await withRsiLease("daemon", "global", async (fence) => {
        for (const candidate of candidates.ready) {
          if (!active(owner)) break
          try {
            const outcome = Database.immediateTransaction((db) => {
              assertControlLeaseInTransaction(db, fence)
              if (Store.automaticCapacity(db, true) <= 0) return
              return scheduleGatewayCuration(db, candidate)
            })
            if (!outcome) {
              retry(owner)
              candidates.reason = "automatic_capacity"
              break
            }
            if (outcome.scheduled) admitted.push(outcome.scheduled)
            else candidates.reason = outcome.readiness.reason
          } catch (error) {
            retry(owner, error, candidate.key)
          }
        }
      })
    }
    return admitted.length ? { ran: true } : { ran: false, reason: candidates.reason }
  }

  function startCycle(owner: DaemonRuntime, allowPatrol: boolean, waitForPatrol = false) {
    if (owner.timer) clearTimeout(owner.timer)
    owner.timer = undefined
    // Every scan re-derives eligibility, lease expiry and future due times.
    owner.wakeAt = undefined
    const admitted: Operation[] = []
    const executions: Promise<void>[] = []
    owner.tick = cycle(owner, allowPatrol, admitted)
      .catch((error) => {
        retry(owner, error)
        return { ran: false, reason: error instanceof RsiDomainError ? error.code : "maintenance_failed" }
      })
      .finally(() => {
        owner.tick = undefined
        if (!active(owner)) return
        const periodic = allowPatrol ? Date.now() + daemonLimits.maximumPatrolIntervalMs : owner.firstPatrolAt
        const next = Math.min(owner.wakeAt ?? Infinity, periodic)
        owner.wakeAt = undefined
        schedule(owner, next)
        // The scheduling lease has already been released. Only explicit callers
        // wait for the accepted decisions, never the timer or another scope.
        for (const op of admitted) executions.push(dispatch(owner, op))
      })
    return owner.tick.then(async (result) => {
      if (waitForPatrol) await Promise.allSettled(executions)
      return result
    })
  }

  export async function runScheduledMaintenance(): Promise<PatrolResult> {
    ensureStarted()
    const owner = runtime!
    if (owner.tick) await owner.tick
    if (!active(owner)) throw new RsiDomainError("provider_unavailable")
    if (owner.tick) return { ran: false, reason: "already_running_in_process" }
    return startCycle(owner, true, true)
  }

  function summarizePointer(state: RsiPointerState): RsiPointerSummary {
    return Database.transaction((db) => ({
      ...state,
      triggerReadiness: assessAutoEvolutionTrigger(db, state.scopeKey, {
        hasPruneCandidate: hasDuePruneCandidate(state),
      }),
    }))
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
    if (input?.scope === "project" && !projectID) throw new RsiDomainError("project_identity_required")
    await GenomeRepository.ensureInitialized({ scope: "global" })
    if (projectID) await GenomeRepository.ensureInitialized({ scope: "project", projectID })
    const gatewayInstanceID = Database.Identity()
    // All reads below (including effective assets and the log cursor) share
    // one SQLite snapshot. Immutable tree lookups are synchronous by commit.
    return Database.readSnapshot(() =>
      overviewSnapshot(gatewayInstanceID, projectID, input?.scope, resolvedProject?.directory ?? process.cwd()),
    )
  }

  function overviewSnapshot(gatewayInstanceID: string, projectID: string | null, scope: RsiScope | undefined, isolationRoot: string) {
    const globalPtr = GenomeRepository.getPointerSync("global")
    const projectPtr = projectID ? GenomeRepository.getPointerSync("project", projectID) ?? null : null
    if (!globalPtr || (projectID && !projectPtr)) throw new RsiDomainError("genome_conflict")
    const globalTree = GenomeRepository.readTreeSync({ scope: "global", commitSha: globalPtr.activeCommit })
    const projectTree = projectPtr
      ? GenomeRepository.readTreeSync({ scope: "project", projectID, commitSha: projectPtr.activeCommit })
      : null
    const activeViewScope: RsiScope = scope === "project" && projectID ? "project" : "global"
    const recentGenerations = GenomeRepository.generationPage({
      scope: activeViewScope,
      projectID: activeViewScope === "project" ? projectID : null,
      limit: 20,
    })

    const key = activeViewScope === "project" ? projectPtr!.scopeKey : "global"
    return RsiOverviewResponseSchema.parse({
      gatewayInstanceID,
      replayIsolation: ReplayHarness.executor().describeIsolation(isolationRoot),
      eliteCommits: Database.transaction((db) => QualityDiversity.commits(db, key)),
      lineage: Database.use((db) =>
        db.all(
          querySQL`SELECT a.id,a.prior_id priorID,a.commit_sha commitSha,b.commit_sha priorCommit,o.updated_ms time FROM rsi_activation a JOIN rsi_operation o ON o.id=a.id LEFT JOIN rsi_activation b ON b.id=a.prior_id WHERE a.scope_key=${key} AND json_extract(o.result,'$.retiredProjectGeneration') IS NULL ORDER BY a.rowid DESC LIMIT 200`,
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
      WHERE o.scope_key=${activeViewScope === "project" ? projectPtr!.scopeKey : "global"} AND json_extract(o.result,'$.retiredProjectGeneration') IS NULL GROUP BY p.id ORDER BY p.rowid DESC LIMIT 12`,
          )
          .map((p) => ({ ...p, verifiers: JSON.parse(p.verifiers) })),
      ),
      operations: Store.recent(activeViewScope === "project" ? projectPtr!.scopeKey : "global"),
      global: summarizePointer(globalPtr),
      project: projectPtr && summarizePointer(projectPtr),
      globalInventory: EffectiveGenome.computeInventory(globalTree),
      projectInventory: projectTree ? EffectiveGenome.computeInventory(projectTree) : null,
      frictionClusters: FrictionCollector.listFrictionClusters({
        projectID: activeViewScope === "project" ? projectID : null,
        limit: 15,
      }),
      replaySources: projectID
        ? Database.use((db) =>
            db
              .all<{
                occurrenceID: string
                title: string
                time: number
                kind: "session" | "task" | "mission"
                delivery: string
                agent: string
                requestText: string | null
                initialTree: string | null
                finalTree: string | null
                hasInitialSessionMemory: number
              }>(querySQL`
        SELECT o.idem occurrenceID,coalesce(t.title,s.title) title,o.updated_ms time,
          json_extract(o.request,'$.kind') kind,json_extract(o.request,'$.terminalAssistantMessageID') delivery,
          json_extract(m.data,'$.agent') agent,
          (SELECT json_extract(p.data,'$.text') FROM part p
            WHERE p.message_id=json_extract(o.request,'$.userMessageID')
              AND json_extract(p.data,'$.type')='text'
              AND coalesce(json_extract(p.data,'$.synthetic'),0)<>1
              AND trim(coalesce(json_extract(p.data,'$.text'),''))<>''
            ORDER BY p.time_created ASC,p.id ASC LIMIT 1) requestText,
          json_extract(${EvalBank.initialWorkspace},'$.snapshotTreeOID') initialTree,
          json_extract(${EvalBank.finalWorkspace},'$.snapshotTreeOID') finalTree,
          (json_extract(o.request,'$.kind')='session' AND s.parent_id IS NULL AND EXISTS (
            SELECT 1 FROM session_event mem
            WHERE mem.session_id=s.id AND mem.kind='session_control'
              AND json_extract(mem.payload,'$.control_kind')='active_prefix_snapshot'
              AND json_extract(mem.payload,'$.inherited_from_session_id') IS NULL
              AND json_type(mem.payload,'$.provider_id')='text' AND json_type(mem.payload,'$.model_id')='text'
              AND mem.seq > (SELECT seq FROM session_event WHERE session_id=s.id AND kind='user_input'
                AND ref_id=json_extract(o.request,'$.userMessageID')
                AND seq=(SELECT min(seq) FROM session_event WHERE session_id=s.id AND kind='user_input'))
              AND mem.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq')
              AND mem.seq < (SELECT min(seq) FROM session_event WHERE session_id=s.id AND kind='session_control'
                AND json_extract(payload,'$.control_kind')='rsi_prefix')
          )) hasInitialSessionMemory
        FROM rsi_operation o JOIN session s ON s.id=json_extract(o.request,'$.sessionID')
        JOIN message m ON m.session_id=s.id AND m.id=json_extract(o.request,'$.terminalAssistantMessageID')
        LEFT JOIN engine_task t ON t.id=json_extract(o.request,'$.taskID')
        WHERE o.kind='observe' AND o.scope_key=${"project:" + projectID} AND s.project_id=${projectID}
        AND json_extract(o.result,'$.terminal') IN ('completed','accepted','resolved')
        AND EXISTS (SELECT 1 FROM session_event e JOIN message u ON u.id=e.ref_id
          WHERE e.session_id=s.id AND e.kind='user_input' AND json_extract(u.data,'$.author')='user'
            AND e.seq BETWEEN json_extract(o.result,'$.from_seq') AND json_extract(o.result,'$.through_seq'))
        ORDER BY o.updated_ms DESC,o.id LIMIT 20`)
              .map(({ requestText, ...row }) => {
                const collapsed = typeof requestText === "string" ? requestText.replace(/\s+/g, " ").trim() : ""
                const requestExcerpt = collapsed.length > 80 ? `${Array.from(collapsed).slice(0, 79).join("")}…` : collapsed
                return {
                  ...row,
                  hasInitialSessionMemory: Boolean(row.hasInitialSessionMemory),
                  ...(requestExcerpt ? { requestExcerpt } : {}),
                }
              }),
          )
        : [],
      evalBank: EvalBank.summary({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
        runtimeProfile: runtimeProfileID(),
      }),
      skills: SkillCrystallizer.listSkills({ projectID: activeViewScope === "project" ? projectID : null }).filter(
        (skill) => skill.scopeKey === key,
      ),
      expertSquads: EffectiveGenome.listExpertSquadItems({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
      }),
      recentGenerations,
      recentLogs: RsiEventFeed.logs({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
        activeGenerationOnly: activeViewScope === "project",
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
    if (input.scope === "project" && !projectID) throw new RsiDomainError("project_identity_required")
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

  async function dispatch(owner: DaemonRuntime, op: Operation) {
    try {
      await resume(op)
      if (active(owner) && op.request.automatic === true) {
        const state = Database.use((db) => Store.row(db, op.id).state)
        if (["failed", "conflict", "rejected", "reconciling"].includes(state)) retry(owner)
      }
    } catch (error) {
      retry(owner, error, op.scope_key)
    }
  }

  export function wake(op: Operation) {
    if (runtime && active(runtime)) void dispatch(runtime, op)
  }
  function resume(op: Operation) {
    const owner = runtime
    const onReviewExpiry = (deadline: number) => {
      if (owner) schedule(owner, deadline)
    }
    return Database.runOutsideContext(() =>
      runOutsideInstanceContext(() =>
        Store.launch(op, async (ctx) => {
          const request = op.request as Command
          const execute = async () => {
            await RsiPublicationAuthority.execute(ctx, { wake })
            // Reconsider the existing patrol deadline after a committed schedule change.
            // The normal patrol still owns admission across all scopes.
            if (
              owner && op.kind === "policy" &&
              (request.cooldownHours !== undefined || request.minTriggerOccurrences !== undefined ||
                request.minTriggerSignals !== undefined || request.autoEvolveEnabled !== undefined)
            ) schedule(owner, Math.max(Date.now(), owner.firstPatrolAt))
          }
          const target = request.projectID ? resolveRegisteredProject({ projectID: request.projectID }) : null
          if (target && ["edit", "evolve", "skill", "revert", "approve"].includes(op.kind))
            return runWithInitializedIndependentProject({
              directory: target.directory,
              signal: ctx.signal,
              fn: execute,
            })
          return execute()
        }, onReviewExpiry),
      ),
    )
  }
  export async function submit(kind: string, request: Command, wait = false) {
    if (shutdown || settling) throw new RsiDomainError("provider_unavailable")
    assertMutationIdentity(request)
    if (request.projectID) resolveRegisteredProject({ projectID: request.projectID })
    if (GenomeRepository.isFactoryMode()) throw new RsiDomainError("factory_mode_locked")
    if (kind === "evolve") {
      if (request.mode === "qualify") {
        const qualification = RsiQualificationSchema.safeParse(request.qualification)
        if (!qualification.success) throw new RsiDomainError("invalid_request")
        EvalBank.validate(qualification.data.verifier)
      } else if (request.qualification !== undefined) throw new RsiDomainError("invalid_request")
      if (request.mode === "ablate" && !String(request.skillName ?? "").trim())
        throw new RsiDomainError("invalid_request")
      if (request.mode === "crystallize" && request.scope !== "project") throw new RsiDomainError("invalid_request")
    }
    if (kind === "skill") {
      const source = request.source as { scopeKey: string } | undefined
      if (request.action === "promote_global") {
        if (request.scope !== "global" || !source?.scopeKey.startsWith("project:") || !source.scopeKey.slice(8).trim())
          throw new RsiDomainError("invalid_request")
      } else if (source) throw new RsiDomainError("invalid_request")
    }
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
              const edits = manualAssetEdits(RsiAssetEditRequestSchema.parse(request))
              const seen = new Set<string>()
              for (const edit of edits) {
                assertValidGenomeEditPath(edit.path, seen)
                seen.add(edit.path)
              }
              assertToolPromptWrites(
                edits.filter((edit) => edit.content !== null).map((edit) => edit.path),
                current.policy.allowBuiltinToolEvolution,
              )
            }
          : kind === "evolve" && request.automatic === true
            ? (db, now) => {
                const state = GenomeRepository.getPointerSync(request.scope, request.projectID)
                const readiness = assessAutoEvolutionTrigger(db, request.expected.scopeKey, {
                  now,
                  hasPruneCandidate: hasDuePruneCandidate(state),
                })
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
    // A concurrent retry of a synchronous mutation must join the original owner.
    if (wait && (op.state === "queued" || op.state === "running")) await resume(op)
    else if (created) wake(op)
    const result = Store.get(op.id)
    const targetID = kind === "cancel" ? String(request.operationID) : undefined
    if (wait) Store.assertMutationResult(op, result, targetID)
    return targetID && targetID !== op.id ? Store.get(targetID) : result
  }
}
