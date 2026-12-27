import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Identifier } from "../src/id/id"
import { collectHabitGuardEvidence, HABIT_GUARD_SYSTEM_PROMPT } from "../src/session/habit-guard"
import { canonicalToolPartTimeCreated } from "../src/session/tool-part-facts"
import { timelinePartOrderKey } from "../src/timeline/order"
import { sanitizeShellEnvironment, windowsPowerShellCacheEnv } from "../src/shell/environment"
import { UsageLedger } from "../src/usage"
import { GlobalBus } from "../src/bus/global"
import { tmpdir } from "./fixture/fixture"

describe("Round 8 backend coherence contracts (R8-01, R8-02, R8-04, R8-05)", () => {
  test("R8-01: current-turn skipped question supersedes prior answered question of the same prompt while preserving unrelated prior decisions", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R8-01 skip precedence" })

        // Turn 1: user answers Region & Signals plus an unrelated Budget question
        const user1 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "chat",
          model: { providerID: "deepseek", modelID: "deepseek-flash" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: user1.id,
          type: "text",
          text: "Ask Region, Signals, and Budget.",
        })
        const assistant1 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "chat",
          parentID: user1.id,
          acceptedInputMessageIDs: [user1.id],
          time: { created: Date.now() },
          modelID: "deepseek-flash",
          providerID: "deepseek",
          agent: "chat",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistant1.id,
          type: "tool",
          callID: "call_q_region_1",
          tool: "question",
          state: {
            status: "completed",
            input: {
              questions: [
                { question: "Region?", header: "Region" },
                { question: "Signals?", header: "Signals" },
              ],
            },
            output: 'User answered:\n"Region?" -> West, "R8-Custom-W"\n"Signals?" -> Latency, Errors',
            title: "Asked 2 questions",
            metadata: { status: "answered", answers: [["west", "R8-Custom-W"], ["latency", "errors"]] },
            time: { start: Date.now(), end: Date.now() + 2 },
          },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistant1.id,
          type: "tool",
          callID: "call_q_budget_1",
          tool: "question",
          state: {
            status: "completed",
            input: { questions: [{ question: "Budget tier?", header: "Budget" }] },
            output: 'User answered:\n"Budget tier?" -> Standard',
            title: "Asked 1 question",
            metadata: { status: "answered", answers: [["standard"]] },
            time: { start: Date.now(), end: Date.now() + 2 },
          },
        })
        if (assistant1.role !== "assistant") throw new Error("Expected the first assistant reply")
        await Session.updateMessage({
          ...assistant1,
          finish: "stop",
          time: { ...assistant1.time, completed: Date.now() },
        })

        // Turn 2: re-asks Region & Signals and the user clicks Skip (status: "rejected", answers: null)
        const user2 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() + 10 },
          agent: "chat",
          model: { providerID: "deepseek", modelID: "deepseek-flash" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: user2.id,
          type: "text",
          text: "Ask Region and Signals again; if skipped, reply R8_SKIPPED.",
        })
        const assistant2 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "chat",
          parentID: user2.id,
          acceptedInputMessageIDs: [user2.id],
          time: { created: Date.now() + 20 },
          modelID: "deepseek-flash",
          providerID: "deepseek",
          agent: "chat",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: assistant2.id,
          type: "tool",
          callID: "call_q_region_2",
          tool: "question",
          state: {
            status: "completed",
            input: {
              questions: [
                { question: "Region?", header: "Region" },
                { question: "Signals?", header: "Signals" },
              ],
            },
            output: "User dismissed the questions without answering. Decide how to proceed based on available context.",
            title: "Asked 2 questions",
            metadata: { status: "rejected", answers: null },
            time: { start: Date.now() + 25, end: Date.now() + 30 },
          },
        })

        if (user2.role !== "user" || assistant2.role !== "assistant") throw new Error("Expected turn 2 roles")
        const evidence = collectHabitGuardEvidence({
          source: user2,
          message: assistant2,
          replyText: "R8_SKIPPED",
        })
        // Superseded Region/Signals answer from Turn 1 is omitted; unrelated Budget decision remains available
        expect(evidence.priorAnsweredQuestions).toEqual([
          {
            messageID: assistant1.id,
            questions: ["Budget tier?"],
            answer: 'User answered:\n"Budget tier?" -> Standard',
          },
        ])
        expect(HABIT_GUARD_SYSTEM_PROMPT).toContain("strictly supersedes earlier answers")

        // Turn 3 (no question call): Turn 2's Skip still supersedes Turn 1's Region/Signals answer,
        // and Turn 2's dismissed question itself is never promoted into priorAnsweredQuestions.
        await Session.updateMessage({
          ...assistant2,
          finish: "stop",
          time: { ...assistant2.time, completed: Date.now() + 40 },
        })
        const user3 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() + 50 },
          agent: "chat",
          model: { providerID: "deepseek", modelID: "deepseek-flash" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: user3.id,
          type: "text",
          text: "Continue with summary.",
        })
        const assistant3 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "chat",
          parentID: user3.id,
          acceptedInputMessageIDs: [user3.id],
          time: { created: Date.now() + 60 },
          modelID: "deepseek-flash",
          providerID: "deepseek",
          agent: "chat",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        if (user3.role !== "user" || assistant3.role !== "assistant") throw new Error("Expected turn 3 roles")
        const evidence3 = collectHabitGuardEvidence({
          source: user3,
          message: assistant3,
          replyText: "Summary ready.",
        })
        expect(evidence3.priorAnsweredQuestions).toEqual([
          {
            messageID: assistant1.id,
            questions: ["Budget tier?"],
            answer: 'User answered:\n"Budget tier?" -> Standard',
          },
        ])
      },
    })
  })

  test("R8-02: promoting a streamed tool draft to durable running state preserves identical canonical orderKey", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R8-02 orderKey stability" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: Date.now() - 500 },
          agent: "chat",
          model: { providerID: "deepseek", modelID: "deepseek-flash" },
        })
        const assistantCreated = Date.now() - 400
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "chat",
          parentID: user.id,
          acceptedInputMessageIDs: [user.id],
          time: { created: assistantCreated },
          modelID: "deepseek-flash",
          providerID: "deepseek",
          agent: "chat",
          path: { cwd: tmp.path, root: tmp.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })

        const partID = Identifier.ascending("part")
        const draftStart = assistant.time.created + 50
        const draftOrderKey = timelinePartOrderKey({
          id: partID,
          timeCreated: canonicalToolPartTimeCreated(assistant.time.created, draftStart),
        })

        // Simulate real 200ms+ delay between pending draft start and durable running write
        const persistedRunning = await Session.updatePart({
          id: partID,
          sessionID: session.id,
          messageID: assistant.id,
          type: "tool",
          callID: "call_bash_r802",
          tool: "bash",
          state: {
            status: "running",
            input: { command: "echo R8_RULE" },
            time: { start: draftStart },
          },
        })
        expect(persistedRunning.orderKey).toBe(draftOrderKey)

        // Subsequent completion update retains the exact same canonical orderKey
        const persistedCompleted = await Session.updatePart({
          id: partID,
          sessionID: session.id,
          messageID: assistant.id,
          type: "tool",
          callID: "call_bash_r802",
          tool: "bash",
          state: {
            status: "completed",
            input: { command: "echo R8_RULE" },
            output: "R8_RULE\n",
            title: "echo R8_RULE",
            metadata: { exit: 0 },
            time: { start: draftStart, end: Date.now() },
          },
        })
        expect(persistedCompleted.orderKey).toBe(draftOrderKey)
      },
    })
  })

  test("R8-04: Windows PowerShell cache redirects to OpenCorvus cache when AppData\\Local is missing under an isolated profile", () => {
    const isolatedHome = path.join("C:", "isolated", "round8-home")
    const isolatedCache = path.join(isolatedHome, "cache")
    const redirected = windowsPowerShellCacheEnv(
      { USERPROFILE: isolatedHome, OPENCORVUS_CACHE_DIR: isolatedCache },
      { platform: "win32", hasLocalAppData: () => false },
    )
    expect(redirected).toEqual({
      PSModuleAnalysisCachePath: path.join(isolatedCache, "powershell", "ModuleAnalysisCache"),
    })

    // Explicit caller override is preserved
    const explicit = windowsPowerShellCacheEnv(
      { USERPROFILE: isolatedHome, PSModuleAnalysisCachePath: "D:\\custom\\ModuleAnalysisCache" },
      { platform: "win32", hasLocalAppData: () => false },
    )
    expect(explicit).toEqual({})

    // Normal Windows profile with AppData\Local needs no override
    const normalProfile = windowsPowerShellCacheEnv(
      { USERPROFILE: isolatedHome, OPENCORVUS_CACHE_DIR: isolatedCache },
      { platform: "win32", hasLocalAppData: () => true },
    )
    expect(normalProfile).toEqual({})

    // sanitizeShellEnvironment injects PSModuleAnalysisCachePath end-to-end on Windows isolated profiles
    if (process.platform === "win32") {
      const sanitized = sanitizeShellEnvironment({
        USERPROFILE: path.join(isolatedHome, "nonexistent-profile-dir"),
        OPENCORVUS_CACHE_DIR: isolatedCache,
      })
      expect(sanitized.PSModuleAnalysisCachePath).toBe(path.join(isolatedCache, "powershell", "ModuleAnalysisCache"))
    }
  })

  test("R8-05: UsageLedger.record emits GlobalBus usage.recorded after commit with sessionID and purpose", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "R8-05 usage event" })
        const events: Array<{ type: string; properties: Record<string, unknown> }> = []
        const listener = (event: { directory?: string; payload: { type: string; properties: Record<string, unknown> } }) => {
          if (event.payload.type === UsageLedger.Event.Recorded.type) {
            events.push(event.payload)
          }
        }
        GlobalBus.on("event", listener)
        try {
          const usageID = UsageLedger.record({
            providerID: "deepseek",
            modelID: "deepseek-flash",
            purpose: "session",
            sessionID: session.id,
            agentID: "memory",
            tokens: { input: 5000, output: 378, reasoning: 0, cache: { read: 0, write: 0 }, total: 5378 },
            costUSD: 0.000330222,
            billing: { status: "priced" },
          })
          expect(events).toEqual([
            {
              type: "usage.recorded",
              properties: {
                usageID,
                sessionID: session.id,
                purpose: "session",
              },
            },
          ])
        } finally {
          GlobalBus.off("event", listener)
        }
      },
    })
  })
})
