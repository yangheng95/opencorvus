import { GlobalBus } from "@/bus/global"
import { Project } from "@/project/project"
import { SessionTable } from "@/session/session.sql"
import { Database, desc, eq } from "@/storage/db"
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

let daemonTimer: ReturnType<typeof setInterval> | undefined
let unsubscribePointerEvents: (() => void) | undefined

function resolveProjectIDFromDirectory(directory?: string): string | null {
  if (!directory?.trim()) return null
  const normalized = directory.trim()
  for (const item of Project.list()) {
    if (item.worktree === normalized || item.sandboxes?.includes(normalized)) {
      return item.id
    }
  }
  return null
}

export namespace GatewayRsiDaemon {
  export function ensureStarted(): void {
    if (!unsubscribePointerEvents) {
      unsubscribePointerEvents = GenomeRepository.onPointerChanged(async (evt) => {
        try {
          const [{ PrimaryAssistantRegistry }, { HelperAgentRegistry }] = await Promise.all([
            import("@/agent/primary-assistant-registry"),
            import("@/agent/helper-agent-registry"),
          ])
          PrimaryAssistantRegistry.resetAll()
          HelperAgentRegistry.resetAll()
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
    // Initialize global genome repository lazily in background
    void GenomeRepository.ensureInitialized({ scope: "global" }).catch((err) => {
      log.warn("global genome background init skipped", {
        error: err instanceof Error ? err.message : String(err),
      })
    })

    daemonTimer = setInterval(() => {
      void runSleepTimeMaintenanceTick().catch((err) => {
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

  async function runSleepTimeMaintenanceTick(): Promise<void> {
    if (GenomeRepository.isFactoryMode()) return
    SkillCrystallizer.refreshLifecycleCandidates()
    const globalPtr = await GenomeRepository.ensureInitialized({ scope: "global" })
    if (!globalPtr.autoEvolveEnabled || globalPtr.spentTodayUsd >= globalPtr.dailyBudgetUsd) return

    const clusters = FrictionCollector.listFrictionClusters({ limit: 5 })
    const policy = GenomeOverlayResolver.resolveMetaPolicy()
    const hasCrossProjectCluster = clusters.some((c) => c.projectCount >= policy.min_cross_project_count_for_global)
    if (hasCrossProjectCluster) {
      await RsiEvolutionEngine.runEvolutionCycle({ scope: "global", maxTier: 2 })
    }
  }

  export async function overview(input?: {
    directory?: string
    projectID?: string | null
    scope?: RsiScope
  }): Promise<RsiOverviewResponse> {
    ensureStarted()
    const projectID = input?.projectID ?? resolveProjectIDFromDirectory(input?.directory)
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
        projectID,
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
        ? (input.projectID ?? resolveProjectIDFromDirectory(input.directory))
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
    const projectID =
      request.scope === "project"
        ? (request.projectID ?? resolveProjectIDFromDirectory(request.directory))
        : null
    if (request.scope === "project" && !projectID) {
      throw new Error("Project-scoped RSI execution requires a valid project directory or projectID")
    }

    if (request.mode === "crystallize") {
      const targetProjectID = projectID ?? Project.list()[0]?.id
      if (!targetProjectID) {
        throw new Error("Skill crystallization requires an active project with settled sessions")
      }
      const targetSessionID =
        request.sessionID ??
        Database.use((db) =>
          db
            .select({ id: SessionTable.id })
            .from(SessionTable)
            .where(eq(SessionTable.project_id, targetProjectID))
            .orderBy(desc(SessionTable.time_updated))
            .limit(1)
            .get(),
        )?.id
      if (!targetSessionID) {
        const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID: targetProjectID })
        return RsiEvolveResponseSchema.parse({
          ok: true,
          mode: "crystallize",
          scope: "project",
          action: "noop",
          summary: "No settled sessions found in project to crystallize yet.",
          generation: null,
          pointer: ptr,
        })
      }

      FrictionCollector.observeSettledSession({ projectID: targetProjectID, sessionID: targetSessionID })
      const outcome = await SkillCrystallizer.crystallizeFromSession({
        projectID: targetProjectID,
        sessionID: targetSessionID,
        force: true,
      })
      const ptr = await GenomeRepository.ensureInitialized({ scope: "project", projectID: targetProjectID })
      return RsiEvolveResponseSchema.parse({
        ok: true,
        mode: "crystallize",
        scope: "project",
        action: outcome.action,
        summary: outcome.summary,
        generation: outcome.generation,
        pointer: ptr,
      })
    }

    if (request.mode === "prune") {
      const res = await RsiEvolutionEngine.runAblationPrunerCycle({
        scope: request.scope,
        projectID,
      })
      return RsiEvolveResponseSchema.parse({
        ok: res.ok,
        mode: "prune",
        scope: request.scope,
        action: res.action,
        summary: res.summary,
        generation: res.generation,
        pointer: res.pointer,
      })
    }

    const res = await RsiEvolutionEngine.runEvolutionCycle({
      scope: request.scope,
      projectID,
      maxTier: request.maxTier,
      force: true,
    })
    return RsiEvolveResponseSchema.parse({
      ok: res.ok,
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
        ? (input.projectID ?? resolveProjectIDFromDirectory(input.directory))
        : null
    return GenomeRepository.promoteCommit({
      scope: input.scope,
      projectID,
      commitSha: input.commitSha,
    })
  }

  export async function rollback(
    input: RsiRollbackRequest & { projectID?: string | null },
  ): Promise<RsiPointerSummary> {
    const projectID =
      input.scope === "project"
        ? (input.projectID ?? resolveProjectIDFromDirectory(input.directory))
        : null
    return GenomeRepository.rollback({
      scope: input.scope,
      projectID,
      target: input.target,
    })
  }

  export async function updatePolicyAndAsset(
    input: RsiPolicyUpdateRequest & { projectID?: string | null },
  ): Promise<{ pointer: RsiPointerSummary }> {
    const projectID =
      input.scope === "project"
        ? (input.projectID ?? resolveProjectIDFromDirectory(input.directory))
        : null
    if (input.scope === "project" && !projectID) {
      throw new Error("Project RSI update requires a valid project directory")
    }

    let pointer = await GenomeRepository.updateSettings({
      scope: input.scope,
      projectID,
      autoEvolveEnabled: input.autoEvolveEnabled,
      dailyBudgetUsd: input.dailyBudgetUsd,
    })

    if (input.assetEdit) {
      const edit = input.assetEdit
      const cleanPath = edit.path.replaceAll("\\", "/").replace(/^\/+/, "")
      const classified = classifyGenomeAssetPath(cleanPath)
      const committed = await GenomeRepository.commitCandidate({
        scope: input.scope,
        projectID,
        tier: classified.tier,
        origin: "manual",
        title: edit.title,
        hypothesis: edit.hypothesis ?? `Operator authored update to ${cleanPath}`,
        allowManualBudgetBypass: true,
        autoActivate: true,
        criticVerdict: "approved",
        mutate(draft) {
          if (edit.content === null) draft.delete(cleanPath)
          else draft.set(cleanPath, edit.content)
        },
      })
      pointer = committed.pointer
    }

    return { pointer }
  }

  export async function skillAction(
    input: RsiSkillActionRequest & { projectID?: string | null },
  ): Promise<{ skill: RsiSkillItem | null }> {
    const projectID = input.projectID ?? resolveProjectIDFromDirectory(input.directory)
    const skill = await SkillCrystallizer.applySkillAction({
      scope: input.scope,
      projectID,
      skillName: input.skillName,
      action: input.action,
    })
    return { skill }
  }
}
