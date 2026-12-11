/**
 * A model that repeats one Tool call or a short Tool-call cycle forever must be
 * stopped with feedback.
 *
 * `DOOM_LOOP_THRESHOLD` only inspects parts of the current assistant message,
 * so it never fires for the common one-Tool-call-per-message shape. Observed
 * 2026-08-17 on Mission ses_-zUXWiACkzzlEtt8eqES: 40+ `panel read_task_artifact`
 * calls alternating two locators, each returning `complete: true,
 * next_offset: null`, one call per completed message, every ~12s for nine
 * minutes until the operator aborted. Every call succeeded, so no error
 * surfaced and nothing bounded it.
 */
import { describe, expect, test } from "bun:test"
import { SessionProcessor } from "@/session/processor"
import { BackgroundProcessRegistry } from "@/shell/background-registry"

const {
  observeRepeatedToolCall,
  observeRepeatedToolCallDetail,
  repeatedCallThreshold,
  forgetRepeatedToolCalls,
  REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
  REPEATED_LIVE_PROCESS_POLL_THRESHOLD,
  REPEATED_CALL_MAX_CYCLE_LENGTH,
  REPEATED_CALL_RUN_IDLE_MS,
} = SessionProcessor.RepeatedCallTestHooks

describe("repeated Tool call runs across assistant turns", () => {
  test("counts byte-identical calls that span separate assistant messages", () => {
    const sessionID = `ses_repeat_${Date.now()}`
    const input = { action: "read_task_artifact", artifact_locator_ref: "al_GIh18i81dETs6b3d", byte_offset: 0 }
    try {
      const observations = Array.from({ length: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1 }, () =>
        observeRepeatedToolCallDetail(sessionID, "panel", input),
      )
      expect(observations.map((entry) => entry.count)).toEqual([1, 2, 3, 4, 5, 6, 7])
      expect(observations.at(-1)).toEqual({
        count: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1,
        cycleLength: 1,
      })
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("detects an A-B-A-B alternating Tool loop across turns", () => {
    const sessionID = `ses_ab_loop_${Date.now()}`
    const first = { action: "read_task_artifact", artifact_locator_ref: "al_first", byte_offset: 0 }
    const second = { action: "read_task_artifact", artifact_locator_ref: "al_second", byte_offset: 0 }
    try {
      let last = { count: 0, cycleLength: 0 }
      const cycleCounts: number[] = []
      for (let cycle = 1; cycle <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1; cycle++) {
        observeRepeatedToolCallDetail(sessionID, "panel", first)
        last = observeRepeatedToolCallDetail(sessionID, "panel", second)
        cycleCounts.push(last.count)
      }
      expect(cycleCounts).toEqual([1, 2, 3, 4, 5, 6, 7])
      expect(last).toEqual({
        count: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1,
        cycleLength: 2,
      })
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("detects a 3-call A-B-C repeating Tool loop across turns", () => {
    const sessionID = `ses_abc_loop_${Date.now()}`
    const calls = [
      ["panel", { action: "read_task_artifact", artifact_locator_ref: "al_1" }],
      ["panel", { action: "read_task_artifact", artifact_locator_ref: "al_2" }],
      ["read", { filePath: "notes.md" }],
    ] as const
    try {
      let last = { count: 0, cycleLength: 0 }
      for (let cycle = 1; cycle <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1; cycle++) {
        for (const [tool, input] of calls) {
          last = observeRepeatedToolCallDetail(sessionID, tool, input)
        }
      }
      expect(REPEATED_CALL_MAX_CYCLE_LENGTH).toBeGreaterThanOrEqual(3)
      expect(last).toEqual({
        count: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1,
        cycleLength: 3,
      })
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("keeps brief interleaving and progressing edit-test cycles below the threshold", () => {
    const sessionID = `ses_progress_${Date.now()}`
    try {
      // Brief A-B interleaving stays well below the repeat threshold.
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 2 })).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 2 })).toBe(2)

      // Progressing edit -> identical test runs change the edit payload every
      // step, so they form no repeating cycle even past the threshold.
      const observed: number[] = []
      for (let step = 1; step <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 3; step++) {
        observed.push(observeRepeatedToolCall(sessionID, "edit", { filePath: "app.ts", oldString: `v${step - 1}`, newString: `v${step}` }))
        observed.push(observeRepeatedToolCall(sessionID, "bash", { command: "bun test" }))
      }
      expect(observed.every((count) => count === 1)).toBe(true)
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("resets history after the idle window elapses", () => {
    const sessionID = `ses_idle_${Date.now()}`
    const start = 1_700_000_000_000
    try {
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 1 }, start)).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 2 }, start + 1_000)).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 1 }, start + 2_000)).toBe(1)
      expect(observeRepeatedToolCall(sessionID, "panel", { a: 2 }, start + 3_000)).toBe(2)
      expect(
        observeRepeatedToolCall(sessionID, "panel", { a: 1 }, start + 3_000 + REPEATED_CALL_RUN_IDLE_MS + 1),
      ).toBe(1)
      expect(
        observeRepeatedToolCall(sessionID, "panel", { a: 2 }, start + 4_000 + REPEATED_CALL_RUN_IDLE_MS + 1),
      ).toBe(1)
    } finally {
      forgetRepeatedToolCalls(sessionID)
    }
  })

  test("keeps sessions independent and forgets a session on demand", () => {
    const first = `ses_a_${Date.now()}`
    const second = `ses_b_${Date.now()}`
    try {
      expect(observeRepeatedToolCall(first, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(second, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(first, "panel", { a: 1 })).toBe(2)
      forgetRepeatedToolCalls(first)
      expect(observeRepeatedToolCall(first, "panel", { a: 1 })).toBe(1)
      expect(observeRepeatedToolCall(second, "panel", { a: 1 })).toBe(2)
    } finally {
      forgetRepeatedToolCalls(first)
      forgetRepeatedToolCalls(second)
    }
  })

  test("applies the higher live-poll ceiling while a background process is running and restores the normal ceiling once stopped", async () => {
    const sessionID = `ses_live_poll_${Date.now()}`
    const processID = `bg_live_${Date.now()}`
    const pollInput = { action: "output", process_id: processID, wait_ms: 1000 }
    BackgroundProcessRegistry.register({
      id: processID,
      sessionID,
      pid: 42424,
      command: "python -B -m quant.run_research",
      description: "Run quant research",
      cwd: process.cwd(),
      stop: async () => 0,
    })
    try {
      expect(repeatedCallThreshold(sessionID, "process", pollInput)).toEqual({
        threshold: REPEATED_LIVE_PROCESS_POLL_THRESHOLD,
        liveProcessPoll: true,
      })
      expect(repeatedCallThreshold(sessionID, "process", { action: "list" })).toEqual({
        threshold: REPEATED_LIVE_PROCESS_POLL_THRESHOLD,
        liveProcessPoll: true,
      })
      for (let i = 1; i <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 4; i++) {
        const obs = observeRepeatedToolCallDetail(sessionID, "process", pollInput)
        expect(obs.count).toBe(i)
        expect(obs.count).toBeLessThanOrEqual(REPEATED_LIVE_PROCESS_POLL_THRESHOLD)
      }

      await BackgroundProcessRegistry.stop({ sessionID, processID })
      expect(repeatedCallThreshold(sessionID, "process", pollInput)).toEqual({
        threshold: REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
        liveProcessPoll: false,
      })
    } finally {
      await BackgroundProcessRegistry.disposeSession(sessionID)
      forgetRepeatedToolCalls(sessionID)
    }
  })
})
