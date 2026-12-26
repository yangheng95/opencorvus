import { describe, expect, test } from "bun:test"
import { advanceSseActiveElapsed, pauseSseActiveElapsed } from "../src/utils/sse-active-elapsed"
import { resolveTerminalWindowsPty } from "../src/services/pty"
import { resolveEmbeddedFrameLoad } from "../src/utils/browser-history"
import { workLedgerRefreshScope } from "../src/services/work-ledger"
import { deriveFloatingTelemetrySnapshot } from "../src/utils/floating-status-telemetry"
import { parseComposerCommand } from "../src/utils/composer-command"
import { createRightDockController } from "../src/services/right-dock-controller"
import {
  clearRightDockPersistenceSuspension,
  suspendRightDockPersistence,
} from "../src/store/right-dock"
import { captureApiAuthority } from "../src/services/api"
import type { PersistedRightDockProjectState } from "../src/services/right-dock-persistence"

describe("Round 6 coherence contracts (R6-02..R6-12)", () => {
  test("R6-02: active-only elapsed timer excludes idle pauses and honors current run start", () => {
    const key = "1:tsk_r6:1000"
    const first = advanceSseActiveElapsed(
      { key: "", elapsedMs: 0 },
      { key, active: true, startedAt: 1_000, runStartedAt: 1_000, activityAt: 4_000 },
    )
    expect(first.elapsedMs).toBe(3_000)

    const paused = pauseSseActiveElapsed(first, key)
    expect(paused.elapsedMs).toBe(3_000)
    expect(paused.segmentAnchorAt).toBeUndefined()

    // 25-minute idle gap (1_500_000 ms) followed by a 2-second resumed run:
    const resumed = advanceSseActiveElapsed(paused, {
      key,
      active: true,
      startedAt: 1_000,
      runStartedAt: 1_504_000,
      activityAt: 1_506_000,
    })
    expect(resumed.elapsedMs).toBe(2_000)

    const progressed = advanceSseActiveElapsed(resumed, {
      key,
      active: true,
      startedAt: 1_000,
      runStartedAt: 1_504_000,
      activityAt: 1_507_500,
    })
    expect(progressed.elapsedMs).toBe(3_500)
  })

  test("R6-04: resolveTerminalWindowsPty configures modern ConPTY for Windows hosts and leaves POSIX empty", () => {
    expect(
      resolveTerminalWindowsPty({
        command: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
        cwd: "C:\\repo-q",
        profileIcon: "powershell",
      }),
    ).toEqual({ backend: "conpty", buildNumber: 22621 })

    expect(
      resolveTerminalWindowsPty({
        command: "/bin/zsh",
        cwd: "/Users/dev/repo-q",
        profileIcon: "bash",
      }),
    ).toEqual({})
  })

  test("R6-05: embedded iframe load state syncs same-origin navigation and flags cross-origin divergence", () => {
    // Initial cross-origin load matches start URL
    const initial = resolveEmbeddedFrameLoad({
      previousLoadCount: 0,
      expectedUrl: "http://127.0.0.1:17863/",
      readableHref: null,
    })
    expect(initial).toEqual({ loadCount: 1, diverged: false })

    // Secondary cross-origin load after clicking in-frame link marks frame as diverged
    const diverged = resolveEmbeddedFrameLoad({
      previousLoadCount: initial.loadCount,
      expectedUrl: "http://127.0.0.1:17863/",
      readableHref: null,
    })
    expect(diverged).toEqual({ loadCount: 2, diverged: true })

    // Readable same-origin navigation syncs the exact URL cleanly without diverging
    const synced = resolveEmbeddedFrameLoad({
      previousLoadCount: 1,
      expectedUrl: "http://127.0.0.1:17861/docs",
      readableHref: "http://127.0.0.1:17861/docs/berth",
    })
    expect(synced).toEqual({
      loadCount: 2,
      diverged: false,
      syncedUrl: "http://127.0.0.1:17861/docs/berth",
    })
  })

  test("R6-06: workLedgerRefreshScope refreshes selected fork when its source session changes", () => {
    const selectedFork = { kind: "session" as const, id: "ses_fork_2" }
    expect(
      workLedgerRefreshScope({ sessionID: "ses_source_1" }, selectedFork, "ses_source_1"),
    ).toEqual({ selection: true, missionBoard: true })

    expect(
      workLedgerRefreshScope({ sessionID: "ses_unrelated" }, selectedFork, "ses_source_1"),
    ).toEqual({ selection: false, missionBoard: true })
  })

  test("R6-07: fork HUD Session scope uses authoritative server usage ledger instead of copied parent cards", () => {
    const snapshot = deriveFloatingTelemetrySnapshot({
      preferredScope: "session",
      hasSelectedConversation: true,
      sessionUsage: {
        tokens: 34_196,
        costUSD: 0.002386002,
        estimated: false,
        inputTokens: 14_000,
        outputTokens: 400,
        reasoningTokens: 0,
        cacheReadTokens: 19_796,
        cacheWriteTokens: 0,
        latestModel: "deepseek/deepseek-flash",
      },
      authoritativeSessionUsage: {
        tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        costUSD: 0,
        calls: 0,
      },
      hasTargetSession: true,
      targetSessionPrompt: {
        orderKey: "msg_2",
        inputTokens: 19_000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        model: "deepseek/deepseek-flash",
      },
      globalToday: {
        tokens: { input: 500_000, output: 20_000, reasoning: 10_000, cacheRead: 2_000_000, cacheWrite: 0, total: 2_530_000 },
        costUSD: 0.14,
        calls: 100,
      },
      composerModel: "deepseek/deepseek-flash",
      providerCatalog: null,
      activeAgentCount: 0,
      totalAgentCount: 0,
      gitBranch: "main",
      permissionMode: "ask",
    })

    expect(snapshot.effectiveScope).toBe("session")
    expect(snapshot.totalTokens).toBe(0)
    expect(snapshot.costUSD).toBe(0)
    expect(snapshot.requests).toBe(0)
    // Context occupancy still reflects the inherited prefix sent to the next turn
    expect(snapshot.context.usedTokens).toBeGreaterThan(0)
  })

  test("R6-08: parseComposerCommand recognizes /compact cleanly", () => {
    expect(parseComposerCommand("/compact")).toEqual({ kind: "compact", text: "" })
    expect(parseComposerCommand("  /compact  ")).toEqual({ kind: "compact", text: "" })
    expect(parseComposerCommand("/compact focus on tests")).toEqual({ kind: "compact", text: "focus on tests" })
  })

  test("R6-11: suspended departing project switch discards teardown snapshot and preserves saved editor", async () => {
    const saved = new Map<string, PersistedRightDockProjectState>()
    const authority = captureApiAuthority()
    const repoQ = { serverUrl: "http://127.0.0.1:17861", directory: "C:/round6/repo-q", authority }
    const repoR = { serverUrl: "http://127.0.0.1:17861", directory: "C:/round6/repo-r", authority }

    const initialQ: PersistedRightDockProjectState = {
      updatedAt: 1_000,
      open: true,
      expanded: false,
      activeTabIndex: 1,
      splitTabIndex: 0,
      splitRatio: 0.5,
      tabs: [
        { kind: "terminal", profileID: "powershell", title: "Windows PowerShell" },
        { kind: "file", path: "src/scheduler.ts" },
      ],
    }
    saved.set(repoQ.directory, initialQ)

    const controller = createRightDockController(
      {
        canRestore: () => true,
        openTab: () => "term-1",
        openFile: async () => true,
        registerFile: () => "file-1",
        restoreLayout: () => {},
      },
      async (_url, dir) => saved.get(dir) ?? null,
      async (_url, dir, state) => {
        saved.set(dir, state)
      },
    )

    try {
      await controller.select(repoQ)
      // Simulate departing repo-q: suspend persistence before teardown removes open file tabs
      suspendRightDockPersistence(repoQ.directory, authority.revision)
      controller.schedule(repoQ, {
        ...initialQ,
        activeTabIndex: 0,
        splitTabIndex: undefined,
        tabs: [{ kind: "terminal", profileID: "powershell", title: "Windows PowerShell" }],
      })
      await controller.select(repoR)

      // Saved repo-q layout MUST still retain src/scheduler.ts and its split partner!
      expect(saved.get(repoQ.directory)?.tabs).toEqual(initialQ.tabs)
      expect(saved.get(repoQ.directory)?.activeTabIndex).toBe(1)
      expect(saved.get(repoQ.directory)?.splitTabIndex).toBe(0)
    } finally {
      clearRightDockPersistenceSuspension()
      controller.dispose()
    }
  })
})
