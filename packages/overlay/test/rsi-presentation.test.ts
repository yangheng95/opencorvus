import { describe, expect, test } from "bun:test"
import type { RsiOverviewResponse, RsiPointerSummary } from "../src/services/rsi-genome"
import type { RsiProactiveOpportunity } from "../src/services/rsi-proactive-bubbles"
import { resolvePanelTab, summarizeRsiReadiness } from "../src/components/settings/rsi-presentation"

function basePointer(overrides: Partial<RsiPointerSummary> = {}): RsiPointerSummary {
  return {
    scope: "global",
    scopeKey: "global",
    projectID: null,
    activeCommit: "factory",
    lastKnownGoodCommit: "factory",
    stagedCommit: null,
    stagedOperationID: null,
    factoryMode: false,
    autoEvolveEnabled: true,
    projectAutoActivation: false,
    allowBuiltinToolEvolution: false,
    cycleCounter: 0,
    activeCommitVerifiedRuns: 0,
    consecutiveBootFailures: 0,
    dailyBudgetUsd: 5,
    spentTodayUsd: 0,
    reservedBudgetUsd: 0,
    uncertainMicro: 0,
    timeUpdated: 1_700_000_000_000,
    deployment: {
      scopeKey: "global",
      activationID: "act-1",
      commitSha: "factory",
      revision: 1,
    },
    triggerPolicy: {
      minOccurrences: 15,
      minSignals: 4,
      cooldownHours: 24,
    },
    triggerLimits: {
      minimum: { minOccurrences: 2, minSignals: 1, cooldownHours: 0 },
      maximum: { minOccurrences: 1000, minSignals: 200, cooldownHours: 720 },
    },
    triggerReadiness: {
      ready: false,
      reason: "window_accumulating",
      newOccurrences: 3,
      requiredOccurrences: 15,
      freshSignals: 1,
      recurringSignals: 1,
      requiredSignals: 4,
      activeDays: 1,
      requiredActiveDays: 2,
      qualifyingProjects: 1,
      requiredProjects: 5,
      signalSessions: 1,
      signalSpanHours: 1,
      windowElapsedHours: 2,
      windowRequiredHours: 24,
      cooldownHours: 24,
      lastAutoEvolutionAt: null,
      nextEligibleAt: 1_700_080_000_000,
    },
    ...overrides,
  }
}

function baseOverview(pointer: RsiPointerSummary, overrides: Partial<RsiOverviewResponse> = {}): RsiOverviewResponse {
  return {
    gatewayInstanceID: "gw-1",
    global: pointer,
    project: pointer.scope === "project" ? pointer : null,
    globalInventory: {
      prompts: 0,
      skills: 0,
      expertSquads: 0,
      microTools: 0,
      hooks: 0,
      meta: 0,
      totalBytes: 0,
    },
    projectInventory: null,
    evalBank: {
      total: 0,
      hot: 0,
      anchorHoldout: 0,
      oodHoldout: 0,
      assistedPerGroup: 10,
      automaticDevelopment: 40,
      automaticHoldout: 30,
    },
    eliteCommits: [],
    skills: [],
    expertSquads: [],
    recentGenerations: [],
    assets: [],
    frictionClusters: [],
    operations: [],
    plans: [],
    lineage: [],
    recentLogs: [],
    replaySources: [],
    ...overrides,
  } as RsiOverviewResponse
}

describe("rsi-presentation", () => {
  test("maps all legacy dock sub-tabs to the streamlined 4-tab layout", () => {
    expect(resolvePanelTab("friction")).toEqual({ tab: "insights" })
    expect(resolvePanelTab("skills")).toEqual({ tab: "capabilities" })
    expect(resolvePanelTab("expert_squads")).toEqual({ tab: "capabilities" })
    expect(resolvePanelTab("generations")).toEqual({ tab: "history" })
    expect(resolvePanelTab("operations")).toEqual({ tab: "history", disclosure: "operations" })
    expect(resolvePanelTab("logs")).toEqual({ tab: "history", disclosure: "logs" })
    expect(resolvePanelTab("assets")).toEqual({ tab: "settings", disclosure: "assets" })
    expect(resolvePanelTab("skills", true)).toEqual({ tab: "settings", disclosure: "assets" })
  })

  test("prioritizes staged approval and links the matching candidate generation", () => {
    const pointer = basePointer({ stagedCommit: "abc12345def", stagedOperationID: "op-stage" })
    const overview = baseOverview(pointer, {
      recentGenerations: [
        {
          commitSha: "abc12345def",
          title: "Streamline build prompt",
          versionNotes: "Avoid redundant verification retries",
          hypothesis: "Reduce repeated test runs",
          tier: 2,
          status: "staged_l2",
          origin: "slow_evolve",
          isActive: false,
          isStaged: true,
          activationID: null,
          modules: ["prompt"],
          passRate: 0.9,
          holdoutPassRate: 0.85,
          genomeBytes: 1200,
          timeCreated: 1_700_000_000_000,
          evaluationStatus: "evaluated",
          criticVerdict: "approved",
        },
      ] as RsiOverviewResponse["recentGenerations"],
    })

    const summary = summarizeRsiReadiness({ overview, pointer, scope: "global", opportunities: [] })
    expect(summary.state).toBe("staged")
    expect(summary.primaryAction).toBe("approve")
    expect(summary.stagedGeneration?.title).toBe("Streamline build prompt")
  })

  test("explains concrete reasons why evolution is ready from real signals", () => {
    const pointer = basePointer({
      scope: "project",
      scopeKey: "project:demo",
      projectID: "demo",
      triggerReadiness: {
        ...basePointer().triggerReadiness,
        ready: true,
        reason: "ready",
        newOccurrences: 18,
        recurringSignals: 5,
        activeDays: 3,
      },
    })
    const overview = baseOverview(pointer, {
      skills: [
        {
          skillName: "legacy-helper",
          scope: "project",
          lifecycle: "prune_candidate",
          description: "Outdated checklist",
          invocations: 8,
          winRate: 0.2,
          helpedCount: 1,
          failedCount: 4,
          associations: 5,
          pairedSamples: 2,
          contribution: -0.25,
          bundleOID: "oid-1234567890",
        },
      ] as RsiOverviewResponse["skills"],
      frictionClusters: [
        {
          kind: "verified_error_recovery",
          severity: "high",
          summary: "Repeated import path corrections before build passes",
          occurrences: 6,
          projectCount: 1,
          latestAt: 1_700_000_000_000,
          fingerprint: "fp-abcdef123456",
        },
      ] as RsiOverviewResponse["frictionClusters"],
    })
    const opportunities: RsiProactiveOpportunity[] = [
      {
        id: "crystallize_skill",
        signature: "project:demo:skill:18:5:1",
        scope: "project",
        scopeKey: "project:demo",
        projectID: "demo",
        projectDirectory: "d:/demo",
        metrics: { occurrences: 18, signals: 5, frictionCount: 1, pruneCount: 1, skillName: "legacy-helper" },
      },
    ]

    const summary = summarizeRsiReadiness({ overview, pointer, scope: "project", opportunities })
    expect(summary.state).toBe("ready")
    expect(summary.primaryAction).toBe("curate")
    expect(summary.reasons.map((r) => r.kind)).toEqual(["prune_skills", "friction_clusters", "crystallize_skill"])
  })

  test("explains why evolution is waiting during observation window accumulation", () => {
    const pointer = basePointer()
    const overview = baseOverview(pointer)

    const summary = summarizeRsiReadiness({ overview, pointer, scope: "global", opportunities: [] })
    expect(summary.state).toBe("collecting")
    expect(summary.primaryAction).toBe("curate")
    expect(summary.reasons).toEqual([
      { kind: "waiting_window", nextEligibleAt: 1_700_080_000_000 },
      { kind: "need_more_runs", remaining: 12, current: 3, required: 15 },
    ])
  })

  test("reflects paused and factory-locked states distinctly", () => {
    const pausedPtr = basePointer({ autoEvolveEnabled: false })
    const paused = summarizeRsiReadiness({
      overview: baseOverview(pausedPtr),
      pointer: pausedPtr,
      scope: "global",
      opportunities: [],
    })
    expect(paused.state).toBe("paused")
    expect(paused.canTriggerDirectly).toBe(true)

    const lockedPtr = basePointer({ factoryMode: true })
    const locked = summarizeRsiReadiness({
      overview: baseOverview(lockedPtr),
      pointer: lockedPtr,
      scope: "global",
      opportunities: [],
    })
    expect(locked.state).toBe("locked")
    expect(locked.primaryAction).toBe("none")
  })
})
