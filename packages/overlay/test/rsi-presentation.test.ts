import { captureApiAuthority, renewApiAuthority } from "../src/services/api"
import { settingsStore, setSettingsStore } from "../src/store/settings"
import { setRsiOverviewState } from "../src/store/rsi-dock"
import {
  syncLiveProactiveOverview, rsiDockLiveStatus, liveProactiveOpportunities, dismissProactiveOpportunity,
} from "../src/services/rsi-proactive-bubbles"
import { describe, expect, test } from "bun:test"
import type { RsiConversationSummary, RsiOverviewResponse, RsiPointerSummary } from "../src/services/rsi-genome"
import { detectProactiveOpportunities, type RsiProactiveOpportunity } from "../src/services/rsi-proactive-bubbles"
import {
  findConversationForGeneration,
  isManualWindowReady,
  recommendedSkillAction,
  resolveDockTarget,
  summarizeRsiReadiness,
} from "../src/components/settings/rsi-presentation"
import {
  canCommitRsiAssetDraft,
  isAssetDraftDirty,
  isBudgetDraftDirty,
  isTriggerPolicyDirty,
} from "../src/components/settings/rsi-genome/model"

function basePointer(overrides: Partial<RsiPointerSummary> = {}): RsiPointerSummary {
  return {
    scope: "global",
    scopeKey: "global",
    projectID: null,
    repoPath: "d:/demo",
    activeCommit: "factory",
    lastKnownGoodCommit: "factory",
    stagedCommit: null,
    stagedOperationID: null,
    factoryMode: false,
    autoEvolveEnabled: true,
    projectAutoActivation: false,
    allowBuiltinToolEvolution: false,
    operatorPolicy: {
      allowedModules: null,
      gatewayDailyLimitUsd: null,
      minEvidence: null,
      operationLimitUsd: null,
      planLimitUsd: null,
    },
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
      nextEligibleAt: null,
    },
    ...overrides,
  }
}

function baseOverview(pointer: RsiPointerSummary, overrides: Partial<RsiOverviewResponse> = {}): RsiOverviewResponse {
  return {
    gatewayInstanceID: "gw-1",
    replayIsolation: {
      available: true,
      backend: "bubblewrap",
      shellFilesystemEnforcement: "kernel-workspace-write",
      networkEnforcement: "kernel-isolated",
    },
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
  test("routes user sections to the main feed and developer tools into settings", () => {
    expect(resolveDockTarget()).toEqual({ view: "main" })
    expect(resolveDockTarget("friction")).toEqual({ view: "main", section: "insights" })
    expect(resolveDockTarget("skills")).toEqual({ view: "main", section: "capabilities" })
    expect(resolveDockTarget("expert_squads")).toEqual({ view: "main", section: "capabilities" })
    expect(resolveDockTarget("generations")).toEqual({ view: "main", section: "history" })
    expect(resolveDockTarget("operations")).toEqual({ view: "settings", devTool: "operations" })
    expect(resolveDockTarget("logs")).toEqual({ view: "settings", devTool: "logs" })
    expect(resolveDockTarget("assets")).toEqual({ view: "settings", devTool: "assets" })
    expect(resolveDockTarget("skills", true)).toEqual({ view: "settings", devTool: "assets" })
  })

  test("maps deployed skill scope and lifecycle to promotion or archival", () => {
    expect(recommendedSkillAction({ scope: "global", lifecycle: "prune_candidate" })).toBe("archive")
    expect(recommendedSkillAction({ scope: "project", lifecycle: "candidate_global" })).toBe("promote_global")
    expect(recommendedSkillAction({ scope: "global", lifecycle: "experimental" })).toBe("archive")
    expect(recommendedSkillAction({ scope: "project", lifecycle: "experimental" })).toBe("archive")
    expect(recommendedSkillAction({ scope: "global", lifecycle: "active" })).toBe("archive")
  })

  test("prioritizes one-click approval for staged candidates", () => {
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

  test("maps ready state to one-click evolve with concrete plain-language reasons", () => {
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
    expect(isManualWindowReady(pointer)).toBe(true)
    expect(summary.autoEvolveEnabled).toBe(true)
    expect(summary.state).toBe("ready")
    expect(summary.primaryAction).toBe("evolve")
    expect(summary.reasons.map((r) => r.kind)).toEqual(["prune_skills", "friction_clusters", "crystallize_skill"])
  })

  test("opens the live conversation throughout an operation", () => {
    const pointer = basePointer()
    for (const state of ["queued", "running", "cancelling", "reconciling"] as const) {
      const operation = {
        state,
        activationID: null,
        auditID: null,
        candidateCommit: null,
        correlationID: "correlation-1",
        costMicro: 1500,
        evaluation: null,
        eventSeq: null,
        evidence: null,
        operationID: "op-1",
        pendingMicro: 0,
        phase: state,
        reasonCode: state,
        scopeKey: pointer.scopeKey,
      }
      const overview = baseOverview(pointer, { operations: [operation] })
      expect(summarizeRsiReadiness({ overview, pointer, scope: "global", opportunities: [] })).toMatchObject({
        state: "running",
        activeOperation: operation,
        primaryAction: "open_conversation",
      })
    }
  })

  test("keeps the current scope and the gateway observation period authoritative across refreshes", () => {
    const opportunity: RsiProactiveOpportunity = {
      id: "crystallize_skill",
      signature: "project:demo:skill:18:5:0",
      scope: "project",
      scopeKey: "project:demo",
      projectID: "demo",
      projectDirectory: "d:/demo",
      metrics: { occurrences: 18, signals: 5, frictionCount: 0, pruneCount: 0 },
    }
    const summarize = (pointer: RsiPointerSummary) =>
      summarizeRsiReadiness({
        overview: baseOverview(pointer),
        pointer,
        scope: pointer.scope,
        opportunities: [opportunity],
      })

    expect(summarize(basePointer())).toMatchObject({ state: "collecting", primaryAction: "check" })
    const project = basePointer({ scope: "project", scopeKey: opportunity.scopeKey, projectID: "demo" })
    const during = (reason: "cooldown_active" | "operation_in_flight") =>
      summarize({ ...project, triggerReadiness: { ...project.triggerReadiness, reason } })
    expect(during("cooldown_active")).toMatchObject({
      state: "cooling",
      primaryAction: "check",
      reasons: [{ kind: "cooldown", nextEligibleAt: project.triggerReadiness.nextEligibleAt }],
    })
    expect(during("operation_in_flight")).toMatchObject({ state: "running", primaryAction: "open_conversation" })
  })

  test("maps collecting and locked states to single clear actions", () => {
    const collectingPtr = basePointer()
    const collecting = summarizeRsiReadiness({
      overview: baseOverview(collectingPtr),
      pointer: collectingPtr,
      scope: "global",
      opportunities: [],
    })
    expect(collecting.state).toBe("collecting")
    expect(collecting.primaryAction).toBe("check")
    expect(collecting.reasons).toEqual([
      { kind: "waiting_window", nextEligibleAt: null },
      { kind: "need_more_runs", remaining: 12, current: 3, required: 15 },
    ])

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

  function manual(stats: Partial<RsiPointerSummary["triggerReadiness"]> = {}) {
    return basePointer({
      autoEvolveEnabled: false,
      triggerReadiness: {
        ...basePointer().triggerReadiness,
        reason: "auto_evolve_disabled",
        newOccurrences: 15,
        activeDays: 2,
        windowElapsedHours: 24,
        qualifyingProjects: 5,
        recurringSignals: 4,
        ...stats,
      },
    })
  }

  test("projects badges, opportunities and dismissals for the accepted gateway and project", () => {
    const original = settingsStore.directory
    const pointer = { ...manual({ qualifyingProjects: 1 }), scope: "project" as const, scopeKey: "project:p", projectID: "p" }
    const publish = (gatewayInstanceID: string) => syncLiveProactiveOverview(
      baseOverview(pointer, { gatewayInstanceID }), "project", "D:/P", captureApiAuthority().revision,
    )
    try {
      setSettingsStore("directory", "d:/p")
      publish("gateway-1")
      expect(rsiDockLiveStatus().activeOpportunityCount).toBe(1)
      dismissProactiveOpportunity(liveProactiveOpportunities()[0]!)
      expect(rsiDockLiveStatus().activeOpportunityCount).toBe(0)
      publish("gateway-2")
      expect(rsiDockLiveStatus().activeOpportunityCount).toBe(1)
      setSettingsStore("directory", "D:/B")
      expect([rsiDockLiveStatus().updatedAt, liveProactiveOpportunities()]).toEqual([0, []])
      setSettingsStore("directory", "D:/P")
      renewApiAuthority()
      expect(rsiDockLiveStatus().updatedAt).toBe(0)
      publish("gateway-1")
      expect(rsiDockLiveStatus().activeOpportunityCount).toBe(1)
    } finally {
      setRsiOverviewState({ status: "retired" })
      setSettingsStore("directory", original)
    }
  })

  test("offers manual confirmation from the measured window and project opportunities", () => {
    const pointer = {
      ...manual({ qualifyingProjects: 1 }),
      scope: "project" as const,
      scopeKey: "project:p",
      projectID: "p",
    }
    const overview = baseOverview(pointer)
    const opportunities = detectProactiveOpportunities(overview, pointer.scope, "d:/p")
    expect(isManualWindowReady(pointer)).toBe(true)
    expect(opportunities.map((item) => item.id)).toEqual(["crystallize_skill"])
    expect(summarizeRsiReadiness({ overview, pointer, scope: pointer.scope, opportunities })).toMatchObject({
      state: "ready",
      autoEvolveEnabled: false,
      primaryAction: "evolve",
      reasons: [
        { kind: "crystallize_skill", signals: 4 },
        { kind: "window_ready", runs: 15, days: 2 },
      ],
    })
    expect(isManualWindowReady(manual({ nextEligibleAt: 100 }), false, 100)).toBe(true)
    expect(isManualWindowReady(manual({ recurringSignals: 0, freshSignals: 0 }), true)).toBe(true)
  })

  test("keeps manual checks available while explaining each unmet threshold", () => {
    const nextEligibleAt = Date.now() + 3600_000
    const summarize = (pointer: RsiPointerSummary) =>
      summarizeRsiReadiness({ overview: baseOverview(pointer), pointer, scope: "global", opportunities: [] })
    expect(summarize(manual({ nextEligibleAt, newOccurrences: 0 }))).toMatchObject({
      state: "cooling",
      primaryAction: "check",
      reasons: [{ kind: "cooldown", nextEligibleAt }],
    })
    for (const [pointer, kind] of [
      [manual({ nextEligibleAt }), "waiting_window"],
      [manual({ activeDays: 1 }), "waiting_window"],
      [manual({ windowElapsedHours: 23 }), "waiting_window"],
      [manual({ newOccurrences: 10 }), "need_more_runs"],
      [manual({ qualifyingProjects: 4 }), "need_more_projects"],
      [manual({ freshSignals: 0 }), "no_recurring_signal"],
      [manual({ recurringSignals: 3 }), "no_recurring_signal"],
    ] as const) {
      expect(summarize(pointer)).toMatchObject({ state: "collecting", primaryAction: "check", reasons: [{ kind }] })
    }
  })

  test("matches an activation before a shared commit and a staged generation by commit", () => {
    const conversations = [
      { correlationID: "other", activationID: null, commitSha: "other" },
      { correlationID: "stage", activationID: null, commitSha: "abc" },
      { correlationID: "live", activationID: "act", commitSha: "abc" },
    ] as RsiConversationSummary[]
    expect(findConversationForGeneration({ activationID: "act", commitSha: "abc" }, conversations)?.correlationID).toBe(
      "live",
    )
    expect(findConversationForGeneration({ activationID: null, commitSha: "abc" }, conversations)?.correlationID).toBe(
      "stage",
    )
  })

  test("marks evolution budget and trigger policy drafts dirty only when valid values differ from saved policy", () => {
    expect(isBudgetDraftDirty(2, 2)).toBe(false)
    expect(isBudgetDraftDirty(undefined, 2)).toBe(false)
    expect(isBudgetDraftDirty(2, undefined)).toBe(false)
    expect(isBudgetDraftDirty(3.5, 2)).toBe(true)

    const saved = { minOccurrences: 15, minSignals: 4, cooldownHours: 24 }
    expect(isTriggerPolicyDirty({ ...saved }, saved)).toBe(false)
    expect(isTriggerPolicyDirty(undefined, saved)).toBe(false)
    expect(isTriggerPolicyDirty({ ...saved, minSignals: 5 }, saved)).toBe(true)
    expect(isTriggerPolicyDirty({ ...saved, cooldownHours: 12 }, saved)).toBe(true)
  })

  test("canCommitRsiAssetDraft requires real content changes and non-blank commit title", () => {
    const base = {
      draftContent: "line 1\nline 2",
      baseContent: "line 1\nline 2",
      commitTitle: "Edit prompts/system.txt",
      busy: false,
      hasConflict: false,
      saving: false,
      protectedBuiltinPrompt: false,
    }
    expect(isAssetDraftDirty(base.draftContent, base.baseContent)).toBe(false)
    expect(isAssetDraftDirty("line 1\nline 2 updated", base.baseContent)).toBe(true)

    expect(canCommitRsiAssetDraft(base)).toBe(false)
    expect(canCommitRsiAssetDraft({ ...base, draftContent: "line 1\nline 2 updated" })).toBe(true)
    expect(canCommitRsiAssetDraft({ ...base, draftContent: "changed", commitTitle: "   " })).toBe(false)
    expect(canCommitRsiAssetDraft({ ...base, draftContent: "changed", protectedBuiltinPrompt: true })).toBe(false)
    expect(canCommitRsiAssetDraft({ ...base, draftContent: "changed", hasConflict: true })).toBe(false)
    expect(canCommitRsiAssetDraft({ ...base, draftContent: "changed", busy: true })).toBe(false)
    expect(canCommitRsiAssetDraft({ ...base, draftContent: "changed", saving: true })).toBe(false)
  })
})
