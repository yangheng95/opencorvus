import { describe, expect, test } from "bun:test"
import { resolveMissionDraftModelPatch, selectMissionDraftSavedModel } from "../src/services/composer-model"
import { hasBlockingModalLayer } from "../src/utils/top-layer"
import { resolveChatTitleUsage, type SessionUsageSummary } from "../src/services/usage"
import {
  isApplyingWorkspaceHistoryNavigation,
  pushWorkspaceLocation,
  replaceWorkspaceLocation,
  withWorkspaceHistoryNavigation,
  workspaceLocationHref,
} from "../src/services/workspace-location"

describe("Slices BI-BJ overlay pure-logic coherence contracts", () => {
  test("BJ-01: resolveMissionDraftModelPatch and selectMissionDraftSavedModel preserve persisted draft model and variant", () => {
    expect(resolveMissionDraftModelPatch({ model: "  bj/luna  ", variant: " high " })).toEqual({
      model: "bj/luna",
      variant: "high",
    })
    expect(resolveMissionDraftModelPatch({ model: "bj/luna", variant: "   " })).toEqual({
      model: "bj/luna",
    })

    const savedWithExplicitVariant = selectMissionDraftSavedModel({
      config: { model: "bj/luna", variant: "medium" },
      origin: { model: "session", variant: "session" },
    })
    expect(savedWithExplicitVariant).toEqual({
      model: "bj/luna",
      variant: "medium",
      inheritedVariant: "",
    })

    const savedWithInheritedVariant = selectMissionDraftSavedModel({
      config: { model: "bj/luna", variant: "low" },
      origin: { model: "session", variant: "project" },
    })
    expect(savedWithInheritedVariant).toEqual({
      model: "bj/luna",
      variant: "",
      inheritedVariant: "low",
    })

    expect(
      selectMissionDraftSavedModel({
        config: {},
        origin: {},
      }),
    ).toBeUndefined()
  })

  test("BJ-02: hasBlockingModalLayer treats expanded artifact workspaces as blocking for global shortcuts while excluding self when requested", () => {
    const workspaceA = { tagName: "SECTION", id: "ws-a" } as unknown as Element
    const workspaceB = { tagName: "SECTION", id: "ws-b" } as unknown as Element
    const dialog = { tagName: "DIV", id: "dialog" } as unknown as Element

    const docWithSingleWorkspace = {
      body: { style: { pointerEvents: "" } },
      querySelector(selector: string) {
        if (selector.includes("data-artifact-workspace")) return workspaceA
        return null
      },
      querySelectorAll(selector: string) {
        if (selector.includes("data-artifact-workspace")) return [workspaceA] as unknown as NodeListOf<Element>
        return [] as unknown as NodeListOf<Element>
      },
    }

    // Global shortcuts call hasBlockingModalLayer(doc) without excludeWorkspace -> blocked.
    expect(hasBlockingModalLayer(docWithSingleWorkspace)).toBe(true)
    // The expanded workspace's own Escape/Tab listener excludes itself -> allowed.
    expect(hasBlockingModalLayer(docWithSingleWorkspace, workspaceA)).toBe(false)
    // Another workspace is still treated as a blocking layer.
    expect(hasBlockingModalLayer(docWithSingleWorkspace, workspaceB)).toBe(true)

    const docWithNestedDialog = {
      body: { style: { pointerEvents: "" } },
      querySelector(selector: string) {
        if (selector.includes(".dialog")) return dialog
        if (selector.includes("data-artifact-workspace")) return workspaceA
        return null
      },
      querySelectorAll(selector: string) {
        if (selector.includes("data-artifact-workspace")) return [workspaceA] as unknown as NodeListOf<Element>
        return [] as unknown as NodeListOf<Element>
      },
    }

    // A dialog opened inside an expanded workspace blocks even when excluding workspaceA.
    expect(hasBlockingModalLayer(docWithNestedDialog, workspaceA)).toBe(true)
  })

  test("BJ-03: resolveChatTitleUsage prefers server-authoritative session summary and marks card-only fallback explicitly", () => {
    const cardAggregate = {
      tokens: 15_000,
      inputTokens: 12_000,
      outputTokens: 3_000,
      cacheReadTokens: 1_000,
      cacheWriteTokens: 0,
      costUSD: 0.12,
    }
    const authoritativeSummary: SessionUsageSummary = {
      averageTokensPerCall: 18_400,
      billing: {
        costUSD: 0.48,
        pricedCalls: 4,
        totalCalls: 4,
        unpricedCalls: 0,
      },
      calls: 4,
      costUSD: 0.48,
      tokens: {
        total: 73_600,
        input: 61_000,
        output: 12_600,
        reasoning: 400,
        cacheRead: 8_000,
        cacheWrite: 1_200,
      },
    }

    const withServer = resolveChatTitleUsage({
      authoritativeSummary,
      cardAggregate,
      hasOlderHistory: false,
    })
    expect(withServer.labelKey).toBe("chat.usage_aria")
    expect(withServer.usage).toEqual({
      tokens: 73_600,
      inputTokens: 61_000,
      outputTokens: 12_600,
      cacheReadTokens: 8_000,
      cacheWriteTokens: 1_200,
      costUSD: 0.48,
    })

    const withoutServer = resolveChatTitleUsage({
      authoritativeSummary: undefined,
      cardAggregate,
      hasOlderHistory: false,
    })
    expect(withoutServer.labelKey).toBe("floating_hud.usage_title_loaded")
    expect(withoutServer.usage).toEqual(cardAggregate)
  })

  test("BJ-06: workspaceLocationHref, pushWorkspaceLocation, and withWorkspaceHistoryNavigation manage Browser Back/Forward entries cleanly", async () => {
    const missionBoardHref = workspaceLocationHref({ kind: "mission-board" }, "http://127.0.0.1:18646/ui")
    expect(missionBoardHref).toBe("http://127.0.0.1:18646/ui?surface=mission-board")

    const missionHref = workspaceLocationHref(
      { kind: "mission", sessionID: "ses_m1", directory: "/tmp/proj" },
      missionBoardHref,
    )
    expect(missionHref).toBe("http://127.0.0.1:18646/ui?sessionID=ses_m1&sessionKind=mission&directory=%2Ftmp%2Fproj")

    const events: Array<{ op: "push" | "replace"; href: string }> = []
    let currentHref = "http://127.0.0.1:18646/ui"
    const originalWindow = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = {
      location: {
        get href() {
          return currentHref
        },
      },
      history: {
        state: { token: 1 },
        pushState(_state: unknown, _title: string, url: string) {
          currentHref = url
          events.push({ op: "push", href: url })
        },
        replaceState(_state: unknown, _title: string, url: string) {
          currentHref = url
          events.push({ op: "replace", href: url })
        },
      },
    }

    try {
      pushWorkspaceLocation({ kind: "mission-board" })
      pushWorkspaceLocation({ kind: "mission-board" }) // duplicate href is a no-op
      pushWorkspaceLocation({ kind: "mission", sessionID: "ses_m1", directory: "/tmp/proj" })
      replaceWorkspaceLocation({ kind: "mission", sessionID: "ses_m1", directory: "/tmp/proj" }) // same href is a no-op

      expect(isApplyingWorkspaceHistoryNavigation()).toBe(false)
      await withWorkspaceHistoryNavigation(async () => {
        expect(isApplyingWorkspaceHistoryNavigation()).toBe(true)
        pushWorkspaceLocation({ kind: "mission-board" })
      })
      expect(isApplyingWorkspaceHistoryNavigation()).toBe(false)

      expect(events).toEqual([
        { op: "push", href: missionBoardHref },
        { op: "push", href: missionHref },
        { op: "replace", href: missionBoardHref },
      ])
    } finally {
      if (originalWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = originalWindow
    }
  })
})
