import { ProviderPacket } from "./fixture/provider-packet"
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
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tool } from "ai"
import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { Config } from "@/config/config"
import { Identifier } from "@/id/id"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Message } from "@/session/message"
import { SessionProcessor } from "@/session/processor"
import { BackgroundProcessRegistry } from "@/shell/background-registry"
import { bindToolRepeatCallPolicy, ToolResultDelivery, type ToolRepeatCallPolicyResolver } from "@/tool/execution-mode"
import { BashTool } from "@/tool/bash"
import { ReadTool } from "@/tool/read"
import { WorkArtifactAuthorTool } from "@/tool/work-artifact"
import { Tool } from "@/tool/tool"
import {
  LIVE_PROCESS_POLL_HARD_THRESHOLD,
  LIVE_PROCESS_POLL_SOFT_THRESHOLD,
  ProcessTool,
} from "@/tool/process"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const {
  observeRepeatedToolCall,
  observeRepeatedToolCallDetail,
  evaluateRepeatedToolCall,
  repeatedCallThreshold,
  DOOM_LOOP_THRESHOLD,
  REPEATED_CALL_SOFT_THRESHOLD,
  REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
  REPEATED_CALL_MAX_CYCLE_LENGTH,
  REPEATED_CALL_RUN_IDLE_MS,
} = SessionProcessor.RepeatedCallTestHooks

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("repeated Tool call runs across assistant turns", () => {
  test("repeated workbook creation tracks same-sheet references across steps without changing the requested formula", async () => {
    const author = await WorkArtifactAuthorTool.init()
    const tool = bindToolRepeatCallPolicy({}, author.repeatCallPolicy!)
    const run = SessionProcessor.createToolLoopState("workbook")
    const plan = (source_sheet?: string, value = 12.3, width = 20) => ({
      profile: "office.spreadsheet@1",
      filename: "核价会审.xlsx",
      sheets: [
        {
          name: "核价", columns: ["料号", "金额", "小计"], column_widths: [width, 18, 18],
          rows: [["甲", value, { formula: {
            function: "SUM", source_sheet, column: 2, start_row: 2, end_row: 3, where: { column: 1, equals: "甲" },
          } }], ["甲", -2.1]],
        },
        { name: "其他", columns: ["料号", "金额"], rows: [["甲", 2], ["甲", 3]] },
      ],
    })
    const explicit = plan("核价")
    const calls = [explicit, explicit, plan(), explicit, explicit, explicit]
    const observe = (args: unknown, index: number, input = "first") => evaluateRepeatedToolCall(
      run, "work_artifact_author", args, index * 40_000, String(index), tool, input,
    )
    const decisions = calls.map((args, i) => observe(args, i))
    expect(decisions.map((d) => d.count)).toEqual([1, 2, 3, 4, 5, 6])
    expect(decisions[3]).toMatchObject({ action: "soft_warn", message: expect.stringContaining("source.url") })
    expect(explicit).toEqual(plan("核价"))
    expect(observe(explicit, 6, "second")).toMatchObject({ action: "allow", count: 1 })
    for (const [i, changed] of [plan("其他"), plan("核价"), plan(undefined, 22), plan(undefined, 22, 26)].entries()) {
      expect(observe(changed, 7 + i, "second")).toMatchObject({ action: "allow", count: 1 })
    }
  })

  test("read follows changing files and directories until repeated results stall", async () => {
    await using project = await memoryProject("repeat-read")
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Read progress" })
      const reader = await ReadTool.init()
      const definition = bindToolRepeatCallPolicy({}, reader.repeatCallPolicy!)
      await fs.mkdir(path.join(project.path, "pages"))
      for (const filePath of ["progress.txt", "pages"]) {
        const run = SessionProcessor.createToolLoopState(session.id)
        const input = { filePath }
        const actions: string[] = []
        for (let step = 1; step <= 9; step++) {
          if (step <= 6) {
            const target = filePath === "pages" ? `pages/${step}.txt` : filePath
            await fs.writeFile(path.join(project.path, target), `page ${step}`)
          }
          const decision = evaluateRepeatedToolCall(run, "read", input, Date.now(), String(step), definition)
          actions.push(decision.action)
          if (decision.action !== "allow") break
          const result = await reader.execute(input, {
            sessionID: session.id, messageID: Identifier.ascending("message"), callID: `sample_${step}`,
            agent: "coding", abort: new AbortController().signal, messages: [], metadata() {},
            executionAuthority: { kind: "conversation", sessionID: session.id, projectID: Instance.project.id, directory: project.path },
            executionSurface: Tool.executionSurface(["read"], []),
          })
          expect(result.output).toContain(filePath === "pages" ? `${Math.min(step, 6)}.txt` : `page ${Math.min(step, 6)}`)
          decision.recordCompletion?.(result)
        }
        expect(actions).toEqual([...Array(8).fill("allow"), "advisory_allow"])
      }
    } })
  }, 30_000)

  test("changing same-path images count as progress until the last frame repeats", async () => {
    await using project = await memoryProject("repeat-read-image")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Changing board" })
      const reader = await ReadTool.init()
      const definition = bindToolRepeatCallPolicy({}, reader.repeatCallPolicy!)
      const run = SessionProcessor.createToolLoopState(sessionID)
      const input = { filePath: "board.png" }
      const icons = await Promise.all(["32x32", "64x64", "128x128", "128x128@2x"].map(name =>
        fs.readFile(path.resolve(import.meta.dir, "../../overlay/src-tauri/icons", name + ".png")),
      ))
      const frames = [0, 1, 3, 0, 2, 1, 0, 3]
      const actions: string[] = []
      for (let step = 0; step < frames.length + 6; step++) {
        await fs.writeFile(path.join(project.path, input.filePath), icons[frames[step] ?? 3]!)
        const call = evaluateRepeatedToolCall(run, "read", input, Date.now(), String(step), definition, "live")
        actions.push(call.action)
        if (call.action === "hard_break") break
        const result = await reader.execute(input, {
          sessionID, messageID: Identifier.ascending("message"), callID: "read-" + step,
          agent: "coding", abort: new AbortController().signal, messages: [], metadata() {},
          executionAuthority: { kind: "conversation", sessionID, projectID: Instance.project.id, directory: project.path },
          executionSurface: Tool.executionSurface(["read"], []),
        })
        expect(result.attachments).toMatchObject([{ filename: input.filePath, mime: "image/png" }])
        call.recordCompletion!(result)
      }
      expect(actions).toEqual([...Array(10).fill("allow"), ...Array(3).fill("advisory_allow"), "hard_break"])
    } })
  }, 30_000)

  test("default comparison observes attachment order and ignores fresh delivery IDs on an unchanged result", () => {
    const run = SessionProcessor.createToolLoopState("reordered")
    const actions: SessionProcessor.RepeatedToolCallDecision["action"][] = []
    const reminders: number[] = []
    for (let step = 0; step < 10; step++) {
      const call = evaluateRepeatedToolCall(run, "run_script", { code: "return 2" }, step, String(step))
      actions.push(call.action)
      if (call.action === "hard_break") break
      const order = step < 3 ? ["left", "right"] : ["right", "left"]
      const notice = call.recordCompletion!({
        title: "Pair", output: "2", metadata: {},
        attachments: order.map((value) => ({
          type: "file", mime: "text/plain", filename: "panel.txt", url: "data:text/plain;base64," + Buffer.from(value).toString("base64"),
          id: Identifier.ascending("part"), messageID: "msg_" + step, sessionID: run.sessionID,
        })),
      })
      if (notice) reminders.push(step + 1)
    }
    expect(reminders).toEqual([7, 8, 9])
    expect(actions).toEqual([...Array(3).fill("allow"), "advisory_allow", "allow", "allow",
      "advisory_allow", "advisory_allow", "advisory_allow", "hard_break"])
  })

  test("paged reads track page content and revisions outside the page, then stop on confirmed stagnation", async () => {
    await using project = await memoryProject("paged-progress")
    await Instance.provide({ directory: project.path, fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Paged progress" })
      const reader = await ReadTool.init()
      const definition = bindToolRepeatCallPolicy({}, reader.repeatCallPolicy!)
      const run = SessionProcessor.createToolLoopState(sessionID)
      const input = { filePath: "progress.txt", limit: 1 }
      const actions: string[] = []
      for (let step = 1; step <= 22; step++) {
        const first = Math.min(step, 8)
        await fs.writeFile(path.join(project.path, input.filePath), `page ${first}\nstep ${Math.min(step, 16)}`)
        const call = evaluateRepeatedToolCall(run, "read", input, Date.now(), String(step), definition, "current")
        actions.push(call.action)
        if (call.action === "hard_break") break
        const result = await reader.execute(input, {
          sessionID, messageID: Identifier.ascending("message"), callID: `read_${step}`,
          agent: "coding", abort: new AbortController().signal, messages: [], metadata() {},
          executionAuthority: { kind: "conversation", sessionID, projectID: Instance.project.id, directory: project.path },
          executionSurface: Tool.executionSurface(["read"], []),
        })
        expect(result.output).toContain(`1: page ${first}`)
        expect(result.metadata.truncated).toBe(true)
        call.recordCompletion?.(result)
      }
      expect(actions).toEqual([...Array(18).fill("allow"), ...Array(3).fill("advisory_allow"), "hard_break"])
    } })
  }, 30_000)

  test("named failures with a fixed message compare their reported diagnostic data", () => {
    const Diagnostic = NamedError.create("BuildDiagnostic", z.object({ message: z.string(), line: z.number() }))
    const run = SessionProcessor.createToolLoopState("named-diagnostics")
    const actions: SessionProcessor.RepeatedToolCallDecision["action"][] = []
    for (const [i, line] of [1, 2, 3, 4, 5, 6, 7, 8, 8, 8, 8].entries()) {
      const decision = evaluateRepeatedToolCall(run, "verify", {}, Date.now(), String(i))
      actions.push(decision.action)
      decision.recordFailure?.(new Diagnostic({ message: "Unresolved name", line }))
    }
    expect(actions).toEqual([...Array(10).fill("allow"), "advisory_allow"])
  })

  test("changing time fields, measurements and identifiers are progress in results and named errors", () => {
    const Failure = NamedError.create("TimestampDiagnostic", z.object({ message: z.string(), observed: z.string() }))
    for (const kind of ["event", "measurement", "identifier", "diagnostic"] as const) {
      const run = SessionProcessor.createToolLoopState(`progress-${kind}`)
      const actions: SessionProcessor.RepeatedToolCallDecision["action"][] = []
      for (let step = 1; step <= 8; step++) {
        const decision = evaluateRepeatedToolCall(run, "inspect_record", {}, Date.now(), String(step))
        const timestamp = `2026-12-14T10:00:0${step}Z`
        const output = { event: timestamp, measurement: `${step}ms`, identifier: `0xABCDE10${step}` }
        if (kind === "diagnostic") {
          decision.recordFailure?.(new Failure({ message: "Unexpected time", observed: timestamp }))
        } else {
          decision.recordCompletion?.({ title: kind, metadata: {}, output: output[kind] })
        }
        actions.push(decision.action)
      }
      expect(actions).toEqual(Array(8).fill("allow"))
    }
  })

  test("a protocol error transition changes progress even if the process exit code is stable", () => {
    const run = SessionProcessor.createToolLoopState("protocol-progress")
    const counts = [true, true, true, false, false, false].map((is_error, step) => {
      const decision = evaluateRepeatedToolCall(run, "inspect_record", {}, Date.now(), String(step))
      decision.recordCompletion?.({ title: "Record", output: "same", metadata: { exit: 1, mcp_tool_result: { is_error } } })
      return decision.count
    })
    expect(counts).toEqual([1, 2, 3, 4, 2, 3])
  })

  test("incomparable results start a new run", () => {
    const run = SessionProcessor.createToolLoopState("unknown-progress")
    const tool = bindToolRepeatCallPolicy({}, () => ({ comparisonOutput: () => undefined }))
    for (let i = 0; i < 12; i++) {
      const call = evaluateRepeatedToolCall(run, "monitor", {}, Date.now(), String(i), tool)
      expect(call).toMatchObject({ action: "allow", count: 1 })
      call.recordCompletion?.({ title: "monitor", output: "", metadata: {} })
    }
  })

  test.each(["output", "list"])("process %s starts a new run on output, exit and fresh user input", async (action) => {
    const sessionID = `ses_progress_${action}`
    const run = SessionProcessor.createToolLoopState(sessionID)
    const id = `bg_${action}`
    const handle = BackgroundProcessRegistry.register({
      id, sessionID, pid: 42423, command: "job", description: "progress", cwd: process.cwd(), stop: async () => 0,
    })
    try {
      const tool = bindToolRepeatCallPolicy({}, (await ProcessTool.init()).repeatCallPolicy!)
      const args = action === "list" ? { action } : { action, process_id: id, cursor: 0 }
      let step = 0
      const poll = (user = "first") =>
        evaluateRepeatedToolCall(run, "process", args, Date.now(), String(++step), tool, user)
      for (let i = 1; i <= 7; i++) expect(poll()).toMatchObject({ action: "allow", count: i })
      handle.append("working")
      expect(poll()).toMatchObject({ action: "allow", count: 1 })
      for (let i = 2; i <= 7; i++) expect(poll()).toMatchObject({ action: "allow", count: i })
      handle.markExited(0)
      expect(poll()).toMatchObject({ action: "allow", count: 1, hardThreshold: 6 })
      expect(await BackgroundProcessRegistry.readOutput({ sessionID, processID: id })).toMatchObject({
        output: "working", snapshot: { status: "exited", exitCode: 0 },
      })
      expect([poll().action, poll().action, poll().action]).toEqual(["allow", "allow", "advisory_allow"])
      expect(poll("follow-up")).toMatchObject({ action: "allow", count: 1 })
    } finally {
      await BackgroundProcessRegistry.disposeSession(sessionID)
    }
  })

  test("compares object values independently of key order and preserves array order and business fields", () => {
    const run = SessionProcessor.createToolLoopState("ses_repeat_semantics")
    const item = { description: "first", order: [1, 2] }
    const calls = [
      { key: "a", item },
      { item: { order: [1, 2], description: "first" }, key: "a" },
      { item: { ...item, order: [2, 1] }, key: "a" },
      { key: "a", item: { order: [2, 1], description: "second" } },
    ]
    expect(calls.map((args) => observeRepeatedToolCall(run, "save", args))).toEqual([1, 2, 1, 1])
  })

  test("foreground descriptions leave the same operation while directory, timeout and command identify new work", async () => {
    await using project = await memoryProject("repeat-bash")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const run = SessionProcessor.createToolLoopState("ses_repeat_description")
        const tool = bindToolRepeatCallPolicy({}, (await BashTool.init()).repeatCallPolicy!)
        let step = 0
        const check = (overrides: Record<string, unknown> = {}) => {
          const args = { command: "cat report.txt", description: `Read ${++step}`, ...overrides }
          const result = evaluateRepeatedToolCall(run, "bash", args, Date.now(), String(step), tool, "input")
          expect(args.description).toBe(`Read ${step}`)
          return result
        }
        expect([check(), check(), check(), check()].map((call) => call.action))
          .toEqual(["allow", "allow", "allow", "advisory_allow"])
        expect(check({ workdir: "other" })).toMatchObject({ action: "allow", count: 1 })
        expect(check({ workdir: "other", timeout: 2000 })).toMatchObject({ action: "allow", count: 1 })
        expect(check({ workdir: "other", timeout: 2000, command: "cat totals.txt" })).toMatchObject({ action: "allow", count: 1 })
        expect([check({ background: true }).count, check({ background: true }).count]).toEqual([1, 1])
      },
    })
  })

  test("counts byte-identical calls that span separate assistant messages", () => {
    const run = SessionProcessor.createToolLoopState(`ses_repeat_${Date.now()}`)
    const input = { action: "read_task_artifact", artifact_locator_ref: "al_GIh18i81dETs6b3d", byte_offset: 0 }
    const observations = Array.from({ length: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1 }, () =>
      observeRepeatedToolCallDetail(run, "panel", input),
    )
    expect(observations.map((entry) => entry.count)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(observations.at(-1)).toEqual({
      count: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1,
      cycleLength: 1,
    })
  })

  test("detects an A-B-A-B alternating Tool loop across turns", () => {
    const run = SessionProcessor.createToolLoopState(`ses_ab_loop_${Date.now()}`)
    const first = { action: "read_task_artifact", artifact_locator_ref: "al_first", byte_offset: 0 }
    const second = { action: "read_task_artifact", artifact_locator_ref: "al_second", byte_offset: 0 }
    let last = { count: 0, cycleLength: 0 }
    const cycleCounts: number[] = []
    for (let cycle = 1; cycle <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1; cycle++) {
      observeRepeatedToolCallDetail(run, "panel", first)
      last = observeRepeatedToolCallDetail(run, "panel", second)
      cycleCounts.push(last.count)
    }
    expect(cycleCounts).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(last).toEqual({
      count: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1,
      cycleLength: 2,
    })
  })

  test("detects a 3-call A-B-C repeating Tool loop across turns", () => {
    const run = SessionProcessor.createToolLoopState(`ses_abc_loop_${Date.now()}`)
    const calls = [
      ["panel", { action: "read_task_artifact", artifact_locator_ref: "al_1" }],
      ["panel", { action: "read_task_artifact", artifact_locator_ref: "al_2" }],
      ["read", { filePath: "notes.md" }],
    ] as const
    let last = { count: 0, cycleLength: 0 }
    for (let cycle = 1; cycle <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1; cycle++) {
      for (const [tool, input] of calls) {
        last = observeRepeatedToolCallDetail(run, tool, input)
      }
    }
    expect(REPEATED_CALL_MAX_CYCLE_LENGTH).toBeGreaterThanOrEqual(3)
    expect(last).toEqual({
      count: REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1,
      cycleLength: 3,
    })
  })

  test("keeps brief interleaving and progressing edit-test cycles below the threshold", () => {
    const run = SessionProcessor.createToolLoopState(`ses_progress_${Date.now()}`)
    // Brief A-B interleaving stays well below the repeat threshold.
    expect(observeRepeatedToolCall(run, "panel", { a: 1 })).toBe(1)
    expect(observeRepeatedToolCall(run, "panel", { a: 2 })).toBe(1)
    expect(observeRepeatedToolCall(run, "panel", { a: 1 })).toBe(1)
    expect(observeRepeatedToolCall(run, "panel", { a: 2 })).toBe(2)

    // Progressing edit -> identical test runs change the edit payload every
    // step, so they form no repeating cycle even past the threshold.
    const observed: number[] = []
    for (let step = 1; step <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 3; step++) {
      observed.push(observeRepeatedToolCall(run, "edit", { filePath: "app.ts", oldString: `v${step - 1}`, newString: `v${step}` }))
      observed.push(observeRepeatedToolCall(run, "bash", { command: "bun test" }))
    }
    expect(observed.every((count) => count === 1)).toBe(true)
  })

  test("resets history after the idle window elapses", () => {
    const run = SessionProcessor.createToolLoopState(`ses_idle_${Date.now()}`)
    const start = 1_700_000_000_000
    expect(observeRepeatedToolCall(run, "panel", { a: 1 }, start)).toBe(1)
    expect(observeRepeatedToolCall(run, "panel", { a: 2 }, start + 1_000)).toBe(1)
    expect(observeRepeatedToolCall(run, "panel", { a: 1 }, start + 2_000)).toBe(1)
    expect(observeRepeatedToolCall(run, "panel", { a: 2 }, start + 3_000)).toBe(2)
    expect(
      observeRepeatedToolCall(run, "panel", { a: 1 }, start + 3_000 + REPEATED_CALL_RUN_IDLE_MS + 1),
    ).toBe(1)
    expect(
      observeRepeatedToolCall(run, "panel", { a: 2 }, start + 4_000 + REPEATED_CALL_RUN_IDLE_MS + 1),
    ).toBe(1)
  })

  test("isolates replacements and unrelated sessions while an earlier owner is still settling", () => {
    const original = SessionProcessor.createToolLoopState("ses_owner")
    const observe = (run: SessionProcessor.ToolLoopState) => observeRepeatedToolCall(run, "panel", { a: 1 })
    expect([observe(original), observe(original)]).toEqual([1, 2])
    const replacement = SessionProcessor.createToolLoopState(original.sessionID)
    expect(observe(replacement)).toBe(1)
    const otherRuns = Array.from({ length: 512 }, (_, index) => SessionProcessor.createToolLoopState(`ses_${index}`))
    expect(otherRuns.map(observe)).toEqual(Array(512).fill(1))
    expect([observe(original), observe(replacement)]).toEqual([3, 2])
    expect(otherRuns.map(observe)).toEqual(Array(512).fill(2))
  })

  test("applies the higher live-poll ceiling declared by ProcessTool while a background process is running and restores the normal ceiling once stopped", async () => {
    const sessionID = `ses_live_poll_${Date.now()}`
    const run = SessionProcessor.createToolLoopState(sessionID)
    const processID = `bg_live_${Date.now()}`
    const pollInput = { action: "output", process_id: processID, wait_ms: 1000 }
    const processInit = await ProcessTool.init()
    const processToolObj = bindToolRepeatCallPolicy({}, processInit.repeatCallPolicy!)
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
      expect(repeatedCallThreshold(sessionID, "process", pollInput, processToolObj)).toMatchObject({
        softThreshold: LIVE_PROCESS_POLL_SOFT_THRESHOLD,
        threshold: LIVE_PROCESS_POLL_HARD_THRESHOLD,
        liveProcessPoll: true,
      })
      expect(repeatedCallThreshold(sessionID, "process", { action: "list" }, processToolObj)).toMatchObject({
        softThreshold: LIVE_PROCESS_POLL_SOFT_THRESHOLD,
        threshold: LIVE_PROCESS_POLL_HARD_THRESHOLD,
        liveProcessPoll: true,
      })
      for (let i = 1; i <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 4; i++) {
        const obs = observeRepeatedToolCallDetail(run, "process", pollInput)
        expect(obs.count).toBe(i)
        expect(obs.count).toBeLessThanOrEqual(LIVE_PROCESS_POLL_HARD_THRESHOLD)
      }

      for (const period of [3, 4]) {
        const loop = SessionProcessor.createToolLoopState(sessionID)
        const polls = Array.from({ length: period }, (_, index) => processInit.parameters.parse({
          ...pollInput, wait_ms: (index + 1) * 1000,
        }))
        const last = Array.from({ length: LIVE_PROCESS_POLL_HARD_THRESHOLD + 1 }, (_, cycle) =>
          polls.map(args => evaluateRepeatedToolCall(loop, "process", args, Date.now(), `step-${cycle}`, processToolObj, "poll")).at(-1)!)
        expect(last[LIVE_PROCESS_POLL_SOFT_THRESHOLD]).toMatchObject({
          action: "soft_warn", cycleLength: period, count: LIVE_PROCESS_POLL_SOFT_THRESHOLD + 1,
        })
        expect(last.at(-1)).toMatchObject({
          action: "hard_break", cycleLength: period, count: LIVE_PROCESS_POLL_HARD_THRESHOLD + 1,
        })
      }

      await BackgroundProcessRegistry.stop({ sessionID, processID })
      expect(repeatedCallThreshold(sessionID, "process", pollInput, processToolObj)).toMatchObject({
        softThreshold: REPEATED_CALL_SOFT_THRESHOLD,
        threshold: REPEATED_CALL_ACROSS_TURNS_THRESHOLD,
        liveProcessPoll: false,
      })
    } finally {
      await BackgroundProcessRegistry.disposeSession(sessionID)
    }
  })

  test("evaluateRepeatedToolCall transitions cleanly from allow -> advisory_allow -> hard_break across turns while preserving soft_warn for same-step bursts and live process polls", async () => {
    const sessionID = `ses_two_tier_${Date.now()}`
    let run = SessionProcessor.createToolLoopState(sessionID)
    const input = { filePath: "report.md" }
    const processInit = await ProcessTool.init()
    const processToolObj = bindToolRepeatCallPolicy({}, processInit.repeatCallPolicy!)
    try {
      const actions: string[] = []
      for (let i = 1; i <= REPEATED_CALL_ACROSS_TURNS_THRESHOLD + 1; i++) {
        const decision = evaluateRepeatedToolCall(run, "read", input, Date.now(), `step:${i}`)
        actions.push(decision.action)
        if (i > REPEATED_CALL_SOFT_THRESHOLD) {
          expect(decision.message).toContain("read")
        }
      }
      expect(actions).toEqual(["allow", "allow", "allow", "advisory_allow", "advisory_allow", "advisory_allow", "hard_break"])

      // Same-step parallel burst triggers soft_warn on the 3rd duplicate before hitting hard_break.
      run = SessionProcessor.createToolLoopState(sessionID)
      const burstActions = [1, 2, 3].map(
        () => evaluateRepeatedToolCall(run, "write", { filePath: "out.txt" }, Date.now(), "same-step:0").action,
      )
      expect(burstActions).toEqual(["allow", "allow", "soft_warn"])
      expect(DOOM_LOOP_THRESHOLD).toBe(3)

      // Live background process polls allow up to LIVE_PROCESS_POLL_SOFT_THRESHOLD, then soft-warn with wait_ms, then hard-break.
      run = SessionProcessor.createToolLoopState(sessionID)
      const processID = `bg_two_tier_${Date.now()}`
      const pollInput = processInit.parameters.parse({ action: "output", process_id: processID, wait_ms: 30_000 })
      BackgroundProcessRegistry.register({
        id: processID,
        sessionID,
        pid: 42425,
        command: "python train.py",
        description: "Train model",
        cwd: process.cwd(),
        stop: async () => 0,
      })
      const pollDecisions = Array.from({ length: LIVE_PROCESS_POLL_HARD_THRESHOLD + 1 }, (_, idx) =>
        evaluateRepeatedToolCall(run, "process", pollInput, Date.now(), `poll:${idx}`, processToolObj),
      )
      expect(pollDecisions.slice(0, LIVE_PROCESS_POLL_SOFT_THRESHOLD).every((d) => d.action === "allow")).toBe(
        true,
      )
      expect(
        pollDecisions
          .slice(LIVE_PROCESS_POLL_SOFT_THRESHOLD, LIVE_PROCESS_POLL_HARD_THRESHOLD)
          .every((d) => d.action === "soft_warn" && d.message?.includes("wait_ms")),
      ).toBe(true)
      expect(pollDecisions.at(-1)?.action).toBe("hard_break")
      for (const decision of pollDecisions.slice(LIVE_PROCESS_POLL_SOFT_THRESHOLD)) {
        expect(decision.message).toContain("next_cursor as cursor")
        expect(decision.message).toContain("wait_ms waits up to 30000 ms")
      }
    } finally {
      await BackgroundProcessRegistry.disposeSession(sessionID)
    }
  })
})

describe("SessionProcessor live two-tier Doom-Loop streaming contract", () => {
  const target = { providerID: "doom-loop-local", modelID: "breaker" }

  function sseChunk(id: string, delta: unknown, finish: string | null) {
    return `data: ${JSON.stringify({
      id,
      object: "chat.completion.chunk",
      created: 1,
      model: target.modelID,
      choices: [{ index: 0, delta, finish_reason: finish }],
      ...(finish ? { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } } : {}),
    })}\n\n`
  }

  async function runProcessorTurn(input: {
    repeatPolicy?: "shell" | ToolRepeatCallPolicyResolver
    steps?: number
    scriptedStep: (step: number, body: ProviderPacket) => string
    onExecute: (args: { id: string }, delivery: unknown) => { title: string; output: string; metadata: Record<string, unknown> }
  }) {
    const requests: ProviderPacket[] = []
    let step = 0
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = ProviderPacket.parse(await request.json())
        requests.push(body)
        step += 1
        return new Response(input.scriptedStep(step, body) + "data: [DONE]\n\n", {
          headers: { "content-type": "text/event-stream" },
        })
      },
    })
    try {
      await using project = await memoryProject("doom-loop-live")
      return await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            model: `${target.providerID}/${target.modelID}`,
            enabled_providers: [target.providerID],
            provider: {
              [target.providerID]: {
                name: "Local doom-loop transport",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                models: {
                  [target.modelID]: {
                    name: "Breaker",
                    tool_call: true,
                    modalities: { input: ["text"], output: ["text"] },
                    limit: { context: 128_000, output: 8_192 },
                  },
                },
              },
            },
          })
          const model = await Provider.getModel(target.providerID, target.modelID)
          const session = await Session.create({ kind: "assistant", title: "Doom-loop test" })
          const user = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: target,
            time: { created: Date.now() },
          })
          if (user.role !== "user") throw new Error("Expected user message")
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: user.id,
            type: "text",
            text: "Inspect records without looping.",
          })
          const assistant = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "chat",
            parentID: user.id,
            agent: "chat",
            modelID: target.modelID,
            providerID: target.providerID,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: Date.now() },
          })
          if (assistant.role !== "assistant") throw new Error("Expected assistant message")
          const processor = SessionProcessor.create({
            assistantMessage: assistant,
            sessionID: session.id,
            model,
            abort: AbortSignal.timeout(30_000),
            retainAssistantOnToolContinuation: true,
            retainAssistantForNextProviderStep: () => true,
          })
          const inspectTool = tool({
            description: "Inspect one record by id.",
            inputSchema: z.object({ id: z.string() }),
            execute: async (args, { context }) => input.onExecute(args, context),
          })
          const policy = input.repeatPolicy === "shell" ? (await BashTool.init()).repeatCallPolicy : input.repeatPolicy
          if (policy) bindToolRepeatCallPolicy(inspectTool, policy)
          const chatAgent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("chat"))
          let outcome: Awaited<ReturnType<typeof processor.process>> = "continue"
          for (let step = 0; step < (input.steps ?? 10); step++) {
            const stepMessages = await Message.toModelMessages(await Session.messages({ sessionID: session.id }), model)
            outcome = await processor.process({
              user,
              sessionID: session.id,
              model,
              agentID: "chat",
              agent: chatAgent,
              system: [],
              messages: stepMessages,
              tools: { inspect_record: inspectTool },
              abort: AbortSignal.timeout(30_000),
            })
            if (outcome !== "continue" || processor.message.finish !== "tool-calls") break
          }
          const persisted = await MessageStore.get({ sessionID: session.id, messageID: assistant.id })
          // Every later step rebuilds its Provider input from persisted Messages.
          const projection = JSON.stringify(
            await Message.toModelMessages(await Session.messages({ sessionID: session.id }), model),
          )
          return { outcome, persisted, requests, projection }
        },
      })
    } finally {
      await server.stop(true)
    }
  }

  test.each(["advancing", "stalled", "alternating", "failed", "background", "truncated"])(
    "compares completed shell output across streamed steps (%s)",
    async (mode) => {
      const executed: number[] = []
      const advancing = mode === "advancing" || mode === "failed" || mode === "truncated" || mode === "background"
      const attempts = mode === "advancing" || mode === "alternating" ? 8 : 4
      const { persisted, requests, projection } = await runProcessorTurn({
        repeatPolicy: "shell",
        onExecute: () => {
          const page = mode === "stalled" ? 1 : mode === "alternating" ? 1 + executed.length % 2 : executed.length + 1
          executed.push(page)
          const output = `page ${page}`
          return {
            title: "Page",
            output,
            metadata: {
              refused: false, exit: mode === "failed" ? 1 : 0, background: mode === "background",
              truncated: mode === "truncated", output_bytes: output.length,
            },
          }
        },
        scriptedStep: (step) => {
          if (step > attempts) {
            return sseChunk("complete", { role: "assistant", content: "Finished." }, null) +
              sseChunk("complete-end", {}, "stop")
          }
          return sseChunk(`page-${step}`, {
            role: "assistant",
            tool_calls: [{
              index: 0, id: `page_call_${step}`, type: "function",
              function: { name: "inspect_record", arguments: JSON.stringify({ id: "cursor" }) },
            }],
          }, null) + sseChunk(`page-${step}-end`, {}, "tool_calls")
        },
      })
      const tools = persisted.parts.filter((part) => part.type === "tool")
      expect(persisted.info).toMatchObject({ role: "assistant", finish: "stop" })
      if (advancing) {
        const expectedPages = Array.from({ length: attempts }, (_, i) => i + 1)
        expect(executed).toEqual(expectedPages)
        expect(tools.at(-1)?.state).toMatchObject({ status: "completed", output: `page ${attempts}` })
        // Progressing shell output (including non-zero exit & truncated previews) passes verbatim without advisory text.
        const lastToolReceipt = (requests.at(-1)?.messages ?? []).findLast((m: { role?: string }) => m.role === "tool")
        expect(lastToolReceipt?.content).toBe(`page ${attempts}`)
      } else {
        // Non-blocking advisory executes the call and persists the reminder in that Tool result.
        if (mode === "alternating") expect(executed).toEqual([1, 2, 1, 2, 1, 2, 1, 2])
        expect(tools[attempts - 1]?.state).toMatchObject({
          status: "completed",
          output: expect.stringContaining("\n\n<system-reminder>\n"),
        })
        expect(projection).toContain("<system-reminder>")
      }
    },
    30_000,
  )

  test("the provider receives each changing diagnostic after a long shared failure prefix", async () => {
    const prefix = "Checking record contents. ".repeat(200)
    let attempt = 0
    const { requests, persisted } = await runProcessorTurn({
      onExecute() {
        throw new Error(prefix + "record-" + ++attempt)
      },
      scriptedStep(step) {
        const id = "diagnostic-" + step
        if (step > 8) return sseChunk(id, { role: "assistant", content: "Read all eight records." }, null) +
          sseChunk(id, {}, "stop")
        return sseChunk(id, {
          role: "assistant",
          tool_calls: [{
            index: 0, id, type: "function",
            function: { name: "inspect_record", arguments: JSON.stringify({ id: "latest" }) },
          }],
        }, null) + sseChunk(id, {}, "tool_calls")
      },
    })
    expect(persisted.info).toMatchObject({ role: "assistant", finish: "stop" })
    const failures = persisted.parts.flatMap((part) =>
      part.type === "tool" && part.state.status === "error" ? [part.state.failure.message] : [])
    expect(failures).toEqual(Array.from({ length: 8 }, (_, i) => prefix + "record-" + (i + 1)))
    expect(requests).toHaveLength(9)
    for (const [index, message] of failures.entries()) {
      expect(JSON.stringify(requests[index + 1].messages)).toContain(message)
    }
  }, 30_000)

  test("cross-step advisory executes the 4th duplicate, persists the reminder in its Tool result, and recovers in the same turn", async () => {
    const executedIDs: string[] = []
    const readIDs: string[] = []
    const deliveredIDs: string[] = []
    const { outcome, persisted, requests, projection } = await runProcessorTurn({
      onExecute: ({ id }, delivery) => {
        if (!(delivery instanceof ToolResultDelivery)) throw new Error("Expected batch delivery")
        executedIDs.push(id)
        delivery.onDelivered(() => deliveredIDs.push(id))
        return {
          title: `Inspect ${id}`, metadata: {},
          get output() {
            readIDs.push(id)
            return `record:${id}:ok`
          },
        }
      },
      scriptedStep: (step) => {
        if (step <= 4) {
          return (
            sseChunk(
              `step-${step}`,
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `call_dup_${step}`,
                    type: "function",
                    function: { name: "inspect_record", arguments: JSON.stringify({ id: "rec-1" }) },
                  },
                ],
              },
              null,
            ) + sseChunk(`step-${step}-end`, {}, "tool_calls")
          )
        }
        if (step === 5) {
          return (
            sseChunk(
              `step-${step}`,
              {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: "call_recovered_5",
                    type: "function",
                    function: { name: "inspect_record", arguments: JSON.stringify({ id: "rec-2" }) },
                  },
                ],
              },
              null,
            ) + sseChunk(`step-${step}-end`, {}, "tool_calls")
          )
        }
        return (
          sseChunk(`step-${step}`, { role: "assistant", content: "Recovered using rec-2 after advisory reminder." }, null) +
          sseChunk(`step-${step}-end`, {}, "stop")
        )
      },
    })

    expect(outcome).toBe("continue")
    expect(persisted.info.role).toBe("assistant")
    if (persisted.info.role !== "assistant") throw new Error("Expected assistant")
    expect(persisted.info.finish).toBe("stop")
    const expected = ["rec-1", "rec-1", "rec-1", "rec-1", "rec-2"]
    expect(executedIDs).toEqual(expected)
    expect(readIDs).toEqual(expected)
    expect(deliveredIDs).toEqual(expected)
    const toolParts = persisted.parts.filter((part) => part.type === "tool")
    const advised = toolParts.find((part) => part.callID === "call_dup_4")
    if (advised?.state.status !== "completed") throw new Error("Expected the advised call to complete")
    expect(advised.state.output).toStartWith("record:rec-1:ok\n\n<system-reminder>\n")
    expect(advised.state.output).toContain("returned an unchanged result 4 times")
    expect(advised.state.output).toEndWith("\n</system-reminder>")
    expect(toolParts.find((part) => part.callID === "call_dup_3")?.state).toMatchObject({ output: "record:rec-1:ok" })
    // Step 5 and the persisted projection carry the identical reminder text.
    expect(JSON.stringify(requests[4]?.messages ?? [])).toContain("returned an unchanged result 4 times")
    expect(projection).toContain(JSON.stringify(advised.state.output).slice(1, -1))
  }, 30_000)

  test.each([
    ["consecutive", ["same-1", "same-1", "same-1"]],
    ["interleaved", ["same-1", "other", "same-1", "other", "same-1"]],
  ] as const)("same-step third duplicate is skipped before execution (%s)", async (_, ids) => {
    const executedIDs: string[] = []
    const { persisted, requests } = await runProcessorTurn({
      onExecute: ({ id }) => {
        executedIDs.push(id)
        return { title: `Inspect ${id}`, output: `record:${id}:ok`, metadata: {} }
      },
      scriptedStep: (step) => {
        if (step === 1) {
          return (
            sseChunk(
              "burst-1",
              {
                role: "assistant",
                tool_calls: ids.map((id, index) => ({
                  index,
                  id: `burst_call_${index + 1}`,
                  type: "function",
                  function: { name: "inspect_record", arguments: JSON.stringify({ id }) },
                })),
              },
              null,
            ) + sseChunk("burst-1-end", {}, "tool_calls")
          )
        }
        return (
          sseChunk("burst-2", { role: "assistant", content: "Reused existing same-1 result." }, null) +
          sseChunk("burst-2-end", {}, "stop")
        )
      },
    })

    if (persisted.info.role !== "assistant") throw new Error("Expected assistant")
    expect(persisted.info.finish).toBe("stop")
    expect(executedIDs).toEqual(ids.slice(0, -1))
    const receipts = requests[1].messages.filter((message: { role: string }) => message.role === "tool")
    expect(receipts.map((message) => message.tool_call_id)).toEqual(
      ids.map((_, index) => `burst_call_${index + 1}`),
    )
    const warned = persisted.parts.find((part) => part.type === "tool" && part.callID === `burst_call_${ids.length}`)
    expect(warned?.type === "tool" && warned.state).toMatchObject({
      status: "error",
      failure: {
        classification: "tool-execution",
        kind: "repeated-tool-call-warning",
        message: expect.stringContaining("same step"),
      },
    })
  }, 30_000)

  test("a direct structured throw retains its diagnostic through the fourth attempt and next step", async () => {
    const { persisted, requests } = await runProcessorTurn({
      steps: 5,
      onExecute() {
        throw Object.assign(Object.create(null), { code: "PAGE_RANGE", offset: 9007199254740993n })
      },
      scriptedStep: step => step <= 4
        ? sseChunk("page-" + step, {
            role: "assistant",
            tool_calls: [{
              index: 0, id: "page_" + step, type: "function",
              function: { name: "inspect_record", arguments: JSON.stringify({ id: "page" }) },
            }],
          }, null) + sseChunk("page-end-" + step, {}, "tool_calls")
        : sseChunk("answer", { role: "assistant", content: "Check the page range." }, null) +
          sseChunk("answer-end", {}, "stop"),
    })
    const diagnostic = '{"code":"PAGE_RANGE","offset":"9007199254740993n"}'
    const calls = persisted.parts.filter(part => part.type === "tool")
    expect(calls[0]?.state).toMatchObject({ status: "error", failure: {
      name: "NonError", classification: "tool-execution", message: diagnostic, data: { toolCallId: "page_1" },
    } })
    const feedback = requests[4]?.messages.find((m: { tool_call_id?: string }) => m.tool_call_id === "page_4")
    expect(feedback?.content).toContain(diagnostic)
    expect(feedback?.content).toContain("returned an unchanged result 4 times")
    expect(persisted.info).toMatchObject({ role: "assistant", finish: "stop" })
  })

  test("a tool error without details reaches the next step under its own error type", async () => {
    const { persisted, requests } = await runProcessorTurn({
      steps: 2,
      onExecute() { throw new RangeError() },
      scriptedStep: step => step === 1
        ? sseChunk("lookup", {
            role: "assistant",
            tool_calls: [{
              index: 0, id: "range", type: "function",
              function: { name: "inspect_record", arguments: JSON.stringify({ id: "outside" }) },
            }],
          }, null) + sseChunk("lookup-end", {}, "tool_calls")
        : sseChunk("answer", { role: "assistant", content: "The record is out of range." }, null) +
          sseChunk("answer-end", {}, "stop"),
    })
    expect(persisted.parts.filter(part => part.type === "tool")).toMatchObject([{
      callID: "range", state: { status: "error", failure: {
        name: "RangeError", message: "RangeError", classification: "tool-execution", originSite: "session.processor.tool-error",
      } },
    }])
    expect(JSON.stringify(requests[1]?.messages)).toContain("tool-execution/RangeError at session.processor.tool-error: RangeError")
    expect(persisted.info).toMatchObject({ role: "assistant", finish: "stop" })
  })

  test("an observation failure preserves the accepted tool result and reaches the assistant", async () => {
    const { persisted, projection } = await runProcessorTurn({
      steps: 1,
      onExecute: ({ id }, delivery) => {
        if (!(delivery instanceof ToolResultDelivery)) throw new Error("Expected batch delivery")
        delivery.onDelivered(() => { throw new Error("Revision publication failed") })
        return { title: id, output: "Confirmed inspection", metadata: {} }
      },
      scriptedStep: () => sseChunk("inspection", {
        role: "assistant",
        tool_calls: [{
          index: 0, id: "inspect", type: "function",
          function: { name: "inspect_record", arguments: JSON.stringify({ id: "receipt" }) },
        }],
      }, null) + sseChunk("inspection-end", {}, "tool_calls"),
    })
    expect(persisted.parts.filter(part => part.type === "tool")).toMatchObject([{
      callID: "inspect", state: { status: "completed", output: "Confirmed inspection" },
    }])
    expect(projection).toContain("Confirmed inspection")
    expect(persisted.info).toMatchObject({ role: "assistant", finish: "error" })
    expect(JSON.stringify(persisted.info)).toContain("Revision publication failed")
  })

  test("a long four-call cycle persists the configured warning and ends the streamed turn", async () => {
    const steps = LIVE_PROCESS_POLL_HARD_THRESHOLD + 1
    const { outcome, persisted } = await runProcessorTurn({
      steps,
      repeatPolicy: () => ({
        softThreshold: LIVE_PROCESS_POLL_SOFT_THRESHOLD,
        hardThreshold: LIVE_PROCESS_POLL_HARD_THRESHOLD,
        skipOnSoftWarn: true,
      }),
      onExecute: ({ id }) => ({ title: id, output: id, metadata: {} }),
      scriptedStep: step => sseChunk(`cycle-${step}`, {
        role: "assistant",
        tool_calls: ["a", "b", "c", "d"].map((id, index) => ({
          index, id: `poll_${step}_${id}`, type: "function",
          function: { name: "inspect_record", arguments: JSON.stringify({ id }) },
        })),
      }, null) + sseChunk(`cycle-${step}-end`, {}, "tool_calls"),
    })
    const last = (step: number) => persisted.parts.find(p => p.type === "tool" && p.callID === `poll_${step}_d`)
    expect(last(LIVE_PROCESS_POLL_SOFT_THRESHOLD)).toMatchObject({ state: { status: "completed", output: "d" } })
    expect(last(LIVE_PROCESS_POLL_SOFT_THRESHOLD + 1)).toMatchObject({
      state: { status: "error", failure: { kind: "repeated-tool-call-warning" } },
    })
    expect(last(steps)).toMatchObject({ state: { status: "error", failure: { kind: "repeated-tool-call-hard-break" } } })
    expect(outcome).toBe("stop")
    expect(persisted.info).toMatchObject({ role: "assistant", finish: "error" })
  }, 120_000)

  test("a fatal preflight settles every pending and later call in the same streamed batch", async () => {
    const ids = ["a", "a", "a", "a", "a", "a", "a", "independent"]
    const { outcome, persisted } = await runProcessorTurn({
      onExecute: ({ id }) => ({ title: id, output: id, metadata: {} }),
      scriptedStep: () => sseChunk("hard-batch", {
        role: "assistant",
        tool_calls: ids.map((id, index) => ({
          index,
          id: `hard_${index + 1}`,
          type: "function",
          function: { name: "inspect_record", arguments: JSON.stringify({ id }) },
        })),
      }, null) + sseChunk("hard-end", {}, "tool_calls"),
    })
    expect(outcome).toBe("stop")
    if (persisted.info.role !== "assistant") throw new Error("Expected assistant")
    expect(persisted.info.finish).toBe("error")
    const parts = persisted.parts.filter((part) => part.type === "tool")
    expect(parts.map((part) => [part.callID, part.state.status])).toEqual(
      ids.map((_, index) => [`hard_${index + 1}`, "error"]),
    )
    const shared = { failure: { data: { failure_occurrence: persisted.info.failureOccurrence } } }
    expect(parts[0]?.state).toMatchObject(shared)
    expect(parts[1]?.state).toMatchObject(shared)
    expect(parts[2]?.state).toMatchObject({ failure: { kind: "repeated-tool-call-warning" } })
    expect(parts[6]?.state).toMatchObject({ failure: { kind: "repeated-tool-call-hard-break" } })
    expect(parts[7]?.state).toMatchObject(shared)
  }, 30_000)

  test("ignoring soft warnings past the hard threshold terminates the runaway turn cleanly with zero dangling tool parts", async () => {
    const executedIDs: string[] = []
    const { outcome, persisted } = await runProcessorTurn({
      onExecute: ({ id }) => {
        executedIDs.push(id)
        return { title: `Inspect ${id}`, output: `record:${id}:ok`, metadata: {} }
      },
      scriptedStep: (step) =>
        sseChunk(
          `loop-${step}`,
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: `call_stuck_${step}`,
                type: "function",
                function: { name: "inspect_record", arguments: JSON.stringify({ id: "stuck-1" }) },
              },
            ],
          },
          null,
        ) + sseChunk(`loop-${step}-end`, {}, "tool_calls"),
    })

    expect(outcome).toBe("stop")
    if (persisted.info.role !== "assistant") throw new Error("Expected assistant")
    expect(persisted.info.finish).toBe("error")
    expect(persisted.info.error).toBeDefined()
    // Calls 1..6 executed with identical unchanged results (advisories on 4..6); call 7 hard-broke.
    expect(executedIDs).toEqual(["stuck-1", "stuck-1", "stuck-1", "stuck-1", "stuck-1", "stuck-1"])
    const toolParts = persisted.parts.filter((part) => part.type === "tool")
    expect(toolParts).toHaveLength(7)
    expect(toolParts.every((part) => part.state.status === "completed" || part.state.status === "error")).toBe(true)
    const hardBroken = toolParts.find((part) => part.callID === "call_stuck_7")
    expect(hardBroken?.state).toMatchObject({
      status: "error",
      failure: {
        classification: "tool-execution",
        kind: "repeated-tool-call-hard-break",
      },
    })
  }, 30_000)

  test.each(["completed", "error", "changing"] as const)(
    "the next provider step receives the persisted %s result with only applicable repeat feedback",
    async (mode) => {
      const requests: ProviderPacket[] = []
      let step = 0
      const server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(request) {
          const body = ProviderPacket.parse(await request.json())
          requests.push(body)
          step += 1
          if (step <= 4) {
            return new Response(
              sseChunk(
                `prod-step-${step}`,
                {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: `prod_call_${step}`,
                      type: "function",
                      function: { name: "inspect_record", arguments: JSON.stringify({ id: "same" }) },
                    },
                  ],
                },
                null,
              ) +
                sseChunk(`prod-step-${step}-end`, {}, "tool_calls") +
                "data: [DONE]\n\n",
              { headers: { "content-type": "text/event-stream" } },
            )
          }
          return new Response(
            sseChunk("prod-final", { role: "assistant", content: "Stopped repeating." }, null) +
              sseChunk("prod-final-end", {}, "stop") +
              "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } },
          )
        },
      })
      try {
        await using project = await memoryProject(`doom-loop-prod-${mode}`)
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            await Config.updateProjectPatch({
              model: `${target.providerID}/${target.modelID}`,
              enabled_providers: [target.providerID],
              provider: {
                [target.providerID]: {
                  name: "Local doom-loop transport",
                  npm: "@ai-sdk/openai-compatible",
                  api: `http://127.0.0.1:${server.port}/v1`,
                  models: {
                    [target.modelID]: {
                      name: "Breaker",
                      tool_call: true,
                      modalities: { input: ["text"], output: ["text"] },
                      limit: { context: 128_000, output: 8_192 },
                    },
                  },
                },
              },
            })
            const model = await Provider.getModel(target.providerID, target.modelID)
            const session = await Session.create({ kind: "assistant", title: `Prod loop ${mode}` })
            const user = await Session.updateMessage({
              id: Identifier.ascending("message"),
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "chat",
              model: target,
              time: { created: Date.now() },
            })
            if (user.role !== "user") throw new Error("Expected user message")
            await Session.updatePart({
              id: Identifier.ascending("part"),
              sessionID: session.id,
              messageID: user.id,
              type: "text",
              text: "Check status without looping.",
            })
            const toolLoop = SessionProcessor.createToolLoopState(session.id)
            const agent = sessionRuntimeFromNativeAgent(await PrimaryAssistantRegistry.get("chat"))
            const diagnosticReads: number[] = []
            const inspectTool = tool({
              description: "Inspect one record by id.",
              inputSchema: z.object({ id: z.string() }),
              execute: async () => {
                if (mode === "error") {
                  const attempt = step
                  throw Object.defineProperty(new Error(), "message", {
                    get() {
                      diagnosticReads.push(attempt)
                      return "Upstream returned 503"
                    },
                  })
                }
                if (mode === "changing") return { title: "Latency", output: `${step}ms`, metadata: {} }
                return { title: "Inspect same", output: "unchanged:payload", metadata: {} }
              },
            })

            for (let turnStep = 1; turnStep <= 5; turnStep += 1) {
              const assistant = await Session.updateMessage({
                id: Identifier.ascending("message"),
                sessionID: session.id,
                role: "assistant",
                author: "chat",
                parentID: user.id,
                agent: "chat",
                modelID: target.modelID,
                providerID: target.providerID,
                path: { cwd: project.path, root: project.path },
                cost: 0,
                tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
                time: { created: Date.now() },
              })
              if (assistant.role !== "assistant") throw new Error("Expected assistant message")
              const messages = await Message.toModelMessages(await Session.messages({ sessionID: session.id }), model)
              const processor = SessionProcessor.create({
                assistantMessage: assistant,
                toolLoop,
                sessionID: session.id,
                model,
                abort: AbortSignal.timeout(30_000),
              })
              // Production SessionLoop omits `stopWhen`; each step finishes after 1 provider round
              // and the next step rebuilds its prompt strictly from persisted Session messages.
              await processor.process({
                user,
                sessionID: session.id,
                model,
                agentID: "chat",
                agent,
                system: [],
                messages,
                tools: { inspect_record: inspectTool },
                abort: AbortSignal.timeout(30_000),
              })
            }

            const allMessages = await Session.messages({ sessionID: session.id })
            const fourthPart = allMessages
              .flatMap((m) => m.parts)
              .find((part): part is Message.ToolPart => part.type === "tool" && part.callID === "prod_call_4")
            const toolMessage = requests[4]?.messages.find(
              (m: { role?: string; tool_call_id?: string }) => m.role === "tool" && m.tool_call_id === "prod_call_4",
            )
            if (mode === "changing") {
              expect(fourthPart?.state).toMatchObject({ status: "completed", output: "4ms" })
              expect(toolMessage?.content).toBe("4ms")
              return
            }
            if (mode === "completed") {
              expect(fourthPart?.state).toMatchObject({
                status: "completed",
                output: expect.stringContaining(
                  "unchanged:payload\n\n<system-reminder>\ninspect_record returned an unchanged result 4 times",
                ),
              })
            } else {
              expect(fourthPart?.state).toMatchObject({
                status: "error",
                failure: {
                  message: expect.stringContaining(
                    "Upstream returned 503\n\n<system-reminder>\ninspect_record returned an unchanged result 4 times",
                  ),
                },
              })
            }
            if (mode === "error") expect(diagnosticReads).toEqual([1, 2, 3, 4])
            expect(toolMessage?.content).toContain("<system-reminder>")
            expect(toolMessage?.content).toContain("returned an unchanged result 4 times")
          },
        })
      } finally {
        await server.stop(true)
      }
    },
    30_000,
  )
})
