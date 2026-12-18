import { GlobalBus } from "@/bus/global"
import { acquireControlLease, releaseControlLease, type ControlLeaseFence } from "@/engine/control-lease"
import { runWithInitializedIndependentProject } from "@/project/independent-project-owner"
import { ProjectInstanceContext } from "@/project/instance-context"
import { Project } from "@/project/project"
import { currentRuntimeProcessOccurrence } from "@/runtime/process-occurrence"
import { SessionTable } from "@/session/session.sql"
import { Database, and, desc, eq, inArray, isNull } from "@/storage/db"
import { Log } from "@/util/log"
import { RsiEvolutionEngine } from "./evolution-engine"
import { FrictionCollector } from "./friction-collector"
import { GenomeRepository } from "./genome-repo"
import { GenomeOverlayResolver } from "./overlay-resolver"
import { SkillCrystallizer } from "./skill-crystallizer"
import {
  RsiEvolveResponseSchema,
  RsiGenerationDiffResponseSchema,
  RsiOverviewResponseSchema,
  classifyGenomeAssetPath,
  type RsiEvolveRequest,
  type RsiEvolveResponse,
  type RsiGenerationDiffResponse,
  type RsiOverviewResponse,
  type RsiPolicyUpdateRequest,
  type RsiPointerSummary,
  type RsiPromoteRequest,
  type RsiRollbackRequest,
  type RsiScope,
  type RsiSkillActionRequest,
  type RsiSkillItem,
} from "./types"

const log = Log.create({ service: "rsi.gateway-daemon" })

const SLEEP_TIME_CHECK_INTERVAL_MS = 30 * 60_000
const DAEMON_TICK_LEASE_MS = 10 * 60_000
const ELIGIBLE_ROOT_KINDS = ["assistant", "root", "mission"] as const

let daemonTimer: ReturnType<typeof setInterval> | undefined
let unsubscribePointerEvents: (() => void) | undefined
let tickInFlight = false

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
    return { id, directory: input.directory?.trim() || "" }
  }
  if (!input.directory?.trim()) return null
  const found = Project.findByRegisteredDirectory(input.directory.trim())
  if (found) return { id: found.id, directory: found.worktree }
  return null
}

async function runInProjectContextIfNeeded<R>(projectDirectory: string, fn: () => Promise<R>): Promise<R> {
  const active = ProjectInstanceContext.tryUse()
  if (active || !projectDirectory) {
    return await fn()
  }
  return await runWithInitializedIndependentProject({
    directory: projectDirectory,
    fn,
  })
}

export namespace GatewayRsiDaemon {
  export function ensureStarted(): void {
    if (!unsubscribePointerEvents) {
      unsubscribePointerEvents = GenomeRepository.onPointerChanged(async (evt) => {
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
        GlobalBus.emit("event", {
          directory: "global",
          payload: {
            type: "rsi.genome.updated",
            properties: evt,
          },
        })
      })
    }

    if (daemonTimer) return
    void GenomeRepository.ensureInitialized({ scope: "global" }).catch((err) => {
      log.warn("global genome background init skipped", {
        error: err instanceof Error ? err.message : String(err),
      })
    })

    daemonTimer = setInterval(() => {
      void runScheduledMaintenance().catch((err) => {
        log.warn("gateway sleep-time RSI maintenance tick failed", {
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }, SLEEP_TIME_CHECK_INTERVAL_MS)
    daemonTimer.unref?.()
  }

  export function stop(): void {
    if (daemonTimer) {
      clearInterval(daemonTimer)
      daemonTimer = undefined
    }
    unsubscribePointerEvents?.()
    unsubscribePointerEvents = undefined
  }

  /**
   * Cross-process fenced scheduled maintenance occurrence using the canonical `ControlLease`
   * (`automation` / `rsi:daemon:global`) plus single-flight protection so overlapping ticks
   * and competing backend processes never double-run global evolution.
   */
  export async function runScheduledMaintenance(): Promise<{ ran: boolean; reason?: string }> {
    if (GenomeRepository.isFactoryMode()) return { ran: false, reason: "factory_mode" }
    if (tickInFlight) return { ran: false, reason: "already_running_in_process" }

    const ownerOccurrenceID = currentRuntimeProcessOccurrence().occurrenceID
    const acquisition = acquireControlLease({
      target: "automation",
      targetID: "rsi:daemon:global",
      ownerOccurrenceID,
      leaseMilliseconds: DAEMON_TICK_LEASE_MS,
      now: Date.now(),
    })
    if (!acquisition.acquired) {
      return { ran: false, reason: `lease_held_by_${acquisition.lease.owner_occurrence_id}` }
    }

    const fence: ControlLeaseFence = {
      target: "automation",
      targetID: "rsi:daemon:global",
      leaseID: acquisition.lease.id,
      ownerOccurrenceID,
      now: Date.now(),
    }

    tickInFlight = true
    try {
      SkillCrystallizer.refreshLifecycleCandidates({ scope: "global" })
      const globalPtr = await GenomeRepository.ensureInitialized({ scope: "global" })
      if (!globalPtr.autoEvolveEnabled) {
        return { ran: false, reason: "auto_evolve_disabled" }
      }
      if (globalPtr.dailyBudgetUsd > 0 && globalPtr.spentTodayUsd + globalPtr.reservedBudgetUsd >= globalPtr.dailyBudgetUsd) {
        return { ran: false, reason: "budget_exhausted" }
      }

      const clusters = FrictionCollector.listFrictionClusters({ limit: 5 })
      const policy = GenomeOverlayResolver.resolveMetaPolicy({ ignoreAmbientPin: true })
      const hasCrossProjectCluster = clusters.some((c) => c.projectCount >= policy.min_cross_project_count_for_global)
      if (hasCrossProjectCluster) {
        await RsiEvolutionEngine.runEvolutionCycle({ scope: "global", maxTier: 2 })
        return { ran: true }
      }
      return { ran: false, reason: "no_cross_project_cluster" }
    } finally {
      tickInFlight = false
      try {
        releaseControlLease({ ...fence, now: Date.now() })
      } catch {}
    }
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
      assets: GenomeOverlayResolver.listEffectiveAssetFiles({
        scope: activeViewScope,
        projectID: activeViewScope === "project" ? projectID : null,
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

  export async function triggerEvolution(
    request: RsiEvolveRequest & { projectID?: string | null },
  ): Promise<RsiEvolveResponse> {
    ensureStarted()
    const resolvedProject = resolveRegisteredProject({
      directory: request.directory,
      projectID: request.projectID,
    })
    const projectID = request.scope === "project" ? (resolvedProject?.id ?? null) : null
    if (request.scope === "project" && !projectID) {
      throw new Error("Project-scoped RSI execution requires a registered project directory or projectID")
    }

    if (request.mode === "crystallize") {
      const targetProject =
        resolvedProject ?? (Project.list()[0] ? { id: Project.list()[0]!.id, directory: Project.list()[0]!.worktree } : null)
      if (!targetProject) {
        throw new Error("Skill crystallization requires an active project with settled root sessions")
      }
      const targetSessionID =
        request.sessionID ??
        Database.use((db) =>
          db
            .select({ id: SessionTable.id })
            .from(SessionTable)
            .where(
              and(
                eq(SessionTable.project_id, targetProject.id),
                inArray(SessionTable.kind, [...ELIGIBLE_ROOT_KINDS]),
                isNull(SessionTable.parent_id),
              ),
            )
            .orderBy(desc(SessionTable.time_updated))
            .limit(1)
            .get(),
        )?.id
      if (!targetSessionID) {
        const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID: targetProject.id })
        return RsiEvolveResponseSchema.parse({
          ok: true,
          outcome: "noop",
          mode: "crystallize",
          scope: "project",
          action: "noop",
          summary: "No eligible root sessions found in project to crystallize yet.",
          generation: null,
          pointer: ptr,
        })
      }

      return await runInProjectContextIfNeeded(targetProject.directory, async () => {
        FrictionCollector.observeSettledSession({ projectID: targetProject.id, sessionID: targetSessionID })
        const outcome = await SkillCrystallizer.crystallizeFromSession({
          projectID: targetProject.id,
          sessionID: targetSessionID,
          force: true,
        })
        const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID: targetProject.id })
        return RsiEvolveResponseSchema.parse({
          ok: outcome.ok,
          outcome: outcome.outcome,
          mode: "crystallize",
          scope: "project",
          action: outcome.action,
          summary: outcome.summary,
          generation: outcome.generation,
          pointer: ptr,
        })
      })
    }

    if (request.mode === "prune") {
      const runPrune = () =>
        RsiEvolutionEngine.runAblationPrunerCycle({
          scope: request.scope,
          projectID,
        })
      const res =
        request.scope === "project" && resolvedProject?.directory
          ? await runInProjectContextIfNeeded(resolvedProject.directory, runPrune)
          : await runPrune()
      return RsiEvolveResponseSchema.parse({
        ok: res.ok,
        outcome: res.outcome,
        mode: "prune",
        scope: request.scope,
        action: res.action,
        summary: res.summary,
        generation: res.generation,
        pointer: res.pointer,
      })
    }

    const runEvolve = () =>
      RsiEvolutionEngine.runEvolutionCycle({
        scope: request.scope,
        projectID,
        maxTier: request.maxTier,
        force: true,
      })
    const res =
      request.scope === "project" && resolvedProject?.directory
        ? await runInProjectContextIfNeeded(resolvedProject.directory, runEvolve)
        : await runEvolve()
    return RsiEvolveResponseSchema.parse({
      ok: res.ok,
      outcome: res.outcome,
      mode: "evolve",
      scope: request.scope,
      action: res.action,
      summary: res.summary,
      generation: res.generation,
      pointer: res.pointer,
    })
  }

  export async function promote(
    input: RsiPromoteRequest & { projectID?: string | null },
  ): Promise<RsiPointerSummary> {
    const projectID =
      input.scope === "project"
        ? (resolveRegisteredProject({ directory: input.directory, projectID: input.projectID })?.id ?? null)
        : null
    return GenomeRepository.promoteCommit({
      scope: input.scope,
      projectID,
      commitSha: input.commitSha,
      expectedActiveCommit: input.expectedActiveCommit,
    })
  }

  export async function rollback(
    input: RsiRollbackRequest & { projectID?: string | null },
  ): Promise<RsiPointerSummary> {
    const projectID =
      input.scope === "project"
        ? (resolveRegisteredProject({ directory: input.directory, projectID: input.projectID })?.id ?? null)
        : null
    return GenomeRepository.rollback({
      scope: input.scope,
      projectID,
      target: input.target,
      expectedActiveCommit: input.expectedActiveCommit,
    })
  }

  export async function updatePolicyAndAsset(
    input: RsiPolicyUpdateRequest & { projectID?: string | null },
  ): Promise<RsiPointerSummary> {
    const projectID =
      input.scope === "project"
        ? (resolveRegisteredProject({ directory: input.directory, projectID: input.projectID })?.id ?? null)
        : null
    if (input.scope === "project" && !projectID) {
      throw new Error("Project-scoped policy or asset edit requires a registered project directory or projectID")
    }

    if (input.autoEvolveEnabled !== undefined || input.dailyBudgetUsd !== undefined) {
      await GenomeRepository.updateSettings({
        scope: input.scope,
        projectID,
        autoEvolveEnabled: input.autoEvolveEnabled,
        dailyBudgetUsd: input.dailyBudgetUsd,
      })
    }

    if (input.assetEdit) {
      const cleanPath = input.assetEdit.path.replaceAll("\\", "/").replace(/^\/+/, "")
      const classified = classifyGenomeAssetPath(cleanPath, {
        hookHasExecutableCommand: cleanPath === "hooks/hooks.json",
      })
      await GenomeRepository.commitCandidate({
        scope: input.scope,
        projectID,
        expectedActiveCommit: input.assetEdit.baseCommit,
        tier: classified.tier,
        origin: "manual",
        title: input.assetEdit.title,
        hypothesis: input.assetEdit.hypothesis ?? `Operator manual update to ${cleanPath}`,
        allowManualBudgetBypass: true,
        evaluationStatus: "unevaluated",
        passRate: null,
        criticVerdict: "approved",
        criticNotes: "Direct operator edit committed via Gateway RSI control plane",
        autoActivate: true,
        mutate(draft) {
          if (input.assetEdit!.content === null) {
            draft.delete(cleanPath)
          } else {
            draft.set(cleanPath, input.assetEdit!.content)
          }
        },
      })
    }

    return GenomeRepository.ensureInitialized({ scope: input.scope, projectID })
  }

  export async function skillAction(
    input: RsiSkillActionRequest & { projectID?: string | null },
  ): Promise<RsiSkillItem | null> {
    const projectID = resolveRegisteredProject({ directory: input.directory, projectID: input.projectID })?.id ?? null
    return SkillCrystallizer.applySkillAction({
      scope: input.scope,
      projectID,
      skillName: input.skillName,
      action: input.action,
    })
  }
}
