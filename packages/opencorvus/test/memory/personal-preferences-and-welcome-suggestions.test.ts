import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Config } from "../../src/config/config"
import { EffectiveConfig } from "../../src/config/effective"
import { Identifier } from "../../src/id/id"
import { GLOBAL_CONSOLIDATION_PROMPT, GlobalUserMemory } from "../../src/memory/global-user-memory"
import { MemoryRolloutSummaryTable, GlobalUserMemoryTable, WelcomeSuggestionCacheTable } from "../../src/memory/memory.sql"
import { ProjectMemory } from "../../src/memory/project-memory"
import {
  STAGE_ONE_SYSTEM_PROMPT,
  SessionRolloutMemory,
  serializeTieredSessionRollout,
} from "../../src/memory/rollout-summary"
import { WELCOME_SUGGESTIONS_SYSTEM_PROMPT, WelcomeSuggestions, starterWelcomeSuggestions } from "../../src/memory/welcome-suggestions"
import { Instance } from "../../src/project/instance"
import { Provider } from "../../src/provider/provider"
import type { Provider as ProviderType } from "../../src/provider/provider"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { LLM } from "../../src/session/llm"
import type { Message } from "../../src/session/message"
import { Database, eq } from "../../src/storage/db"
import { missionOwner, taskOwner } from "../fixture/continuous-goal-owner"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

type MemoryDocument = ReturnType<typeof GlobalUserMemory.read>
type WelcomeResponse = Awaited<ReturnType<typeof WelcomeSuggestions.get>>

const testModelRef = { providerID: "test", modelID: "codex-memory-v2" }

function testModel(): ProviderType.Model {
  return {
    id: testModelRef.modelID,
    providerID: testModelRef.providerID,
    name: "Personal Preferences & Welcome Suggestions Test Model",
    limit: { context: 128_000, input: 100_000, output: 12_000 },
    cost: { available: true, input: 0, output: 0, cache: { read: 0, write: 0 } },
    capabilities: {
      toolcall: true,
      attachment: false,
      reasoning: false,
      temperature: true,
      interleaved: false,
      input: { text: true, image: false, audio: false, video: false, pdf: false },
      output: { text: true, image: false, audio: false, video: false, pdf: false },
    },
    api: { id: testModelRef.modelID, url: "https://memory.test.invalid", npm: "@ai-sdk/openai-compatible" },
    options: {},
    headers: {},
    status: "active",
    release_date: "2026-12-01",
  } as ProviderType.Model
}

function textOnlyLLMStream(...deltas: string[]) {
  const text = deltas.join("")
  return {
    text: Promise.resolve(text),
    textStream: (async function* () {
      yield* deltas
    })(),
    stream: (async function* () {
      yield { type: "start" as const }
      yield { type: "text-start" as const, id: "text-1" }
      for (const delta of deltas) yield { type: "text-delta" as const, id: "text-1", text: delta }
      yield { type: "text-end" as const, id: "text-1" }
      yield { type: "finish-step" as const, finishReason: "stop" }
      yield { type: "finish" as const }
    })(),
  } as never
}

function makeHumanUserMessage(sessionID: string, text: string, createdAt: number): Message.WithParts {
  const id = Identifier.ascending("message")
  const info: Message.User = {
    id,
    sessionID,
    role: "user",
    author: "user",
    agent: "assistant",
    model: testModelRef,
    time: { created: createdAt },
    extra: ProjectMemory.userInputExtra({ surface: "test.preferences", literalText: text }),
  }
  const part: Message.TextPart = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID: id,
    type: "text",
    text,
  }
  return { info, parts: [part] }
}

function makeRuntimeControlUserMessage(
  sessionID: string,
  author: string,
  text: string,
  createdAt: number,
): Message.WithParts {
  const id = Identifier.ascending("message")
  const info: Message.User = {
    id,
    sessionID,
    role: "user",
    author,
    agent: "assistant",
    model: testModelRef,
    time: { created: createdAt },
  }
  const part: Message.TextPart = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID: id,
    type: "text",
    text,
  }
  return { info, parts: [part] }
}

function makeCompletedAssistantMessage(
  sessionID: string,
  parentID: string,
  directory: string,
  text: string,
  createdAt: number,
): Message.WithParts {
  const id = Identifier.ascending("message")
  const info: Message.Assistant = {
    id,
    sessionID,
    parentID,
    role: "assistant",
    author: "assistant",
    agent: "assistant",
    modelID: testModelRef.modelID,
    providerID: testModelRef.providerID,
    path: { cwd: directory, root: directory },
    cost: 0,
    tokens: { total: 160, input: 100, output: 60, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
    time: { created: createdAt, completed: createdAt + 40 },
  }
  const part: Message.TextPart = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID: id,
    type: "text",
    text,
  }
  return { info, parts: [part] }
}

function welcomeStream() {
  const suggestions = starterWelcomeSuggestions("en-US").slice(0, 3).map(item => ({ ...item, category: "personalized" }))
  return textOnlyLLMStream(JSON.stringify({ suggestions }))
}

function stubMemoryModel(memory?: { global_enabled: boolean }) {
  const cfg = {
    ...(memory ? { experimental: { memory } } : {}),
    model: `${testModelRef.providerID}/${testModelRef.modelID}`,
    small_model: `${testModelRef.providerID}/${testModelRef.modelID}`,
  } as Config.Info
  const cfgSpy = spyOn(Config, "get").mockResolvedValue(cfg)
  const effSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(cfg)
  const globalCfgSpy = spyOn(Config, "getGlobal").mockResolvedValue(cfg)
  const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel())
  const globalModelSpy = spyOn(Provider, "getModelGlobal").mockResolvedValue(testModel())
  return () => {
    cfgSpy.mockRestore()
    effSpy.mockRestore()
    globalCfgSpy.mockRestore()
    modelSpy.mockRestore()
    globalModelSpy.mockRestore()
  }
}

describe("Personal Preferences lifecycle, CAS direct editing, and Welcome Page quick-start suggestions", () => {
  afterEach(async () => {
    await Instance.disposeAll()
    await resetMemoryDatabase()
  })

  test("a project with global memory disabled generates project-only evidence and rollouts", async () => {
    const restore = stubMemoryModel({ global_enabled: false })
    const prompts: string[] = []
    using stream = spyOn(LLM, "stream").mockImplementation(async input => {
      if (input.agent.prompt === WELCOME_SUGGESTIONS_SYSTEM_PROMPT) {
        prompts.push(String(input.messages[0]?.content))
        return welcomeStream()
      }
      return textOnlyLLMStream(JSON.stringify({
        slug: "task", title: "Project handoff", outcome: "completed", handoffSummary: "Ready for review",
        rolloutSummary: "Checked the local contract.", globalPreferenceSignals: ["Write short answers"],
      }))
    })
    await using project = await memoryProject("project-only-preferences")
    try {
      await Instance.provide({ directory: project.path, fn: async () => {
        GlobalUserMemory.updateContent({ content: "Use long answers", expectedRevision: 0 })
        const target = { directory: project.path, locale: "en-US" }
        expect(await WelcomeSuggestions.get(target)).toMatchObject({ scope: "project", source: "starter", stale: false })
        const session = await Session.create({ kind: "assistant", title: "Review" })
        const user = makeHumanUserMessage(session.id, "Review this project contract", Date.now() - 2000)
        await Session.persistMessage(user)
        await Session.persistMessage(makeCompletedAssistantMessage(session.id, user.info.id, Instance.directory, "Reviewed.", Date.now() - 1000))
        const result = await SessionRolloutMemory.extractEligibleForProject({ minIdleMs: 0 })
        expect(result).toMatchObject({ ready: 1, hasGlobalSignals: false })
        const table = MemoryRolloutSummaryTable
        const row = Database.use(db => db.select().from(table).where(eq(table.session_id, session.id)).get())
        expect(row).toMatchObject({ handoff_summary: "Ready for review", global_preference_signals: [] })
        const projectID = Instance.project.id
        Database.immediateTransaction(db => db.insert(WelcomeSuggestionCacheTable).values([
          { scope_key: "global", locale: target.locale, suggestions: [] },
          { scope_key: `project:${projectID}`, project_id: projectID, locale: target.locale, suggestions: [] },
        ]).run())
        await WelcomeSuggestions.warmExistingCachesForProject({ projectID })
        expect(await WelcomeSuggestions.get(target)).toMatchObject({ source: "personalized", stale: false })
        expect(prompts.map(prompt => prompt.split("\n")[1])).toEqual(["SCOPE: project"])
        expect(prompts[0]?.split("\n").slice(1, 5)).toEqual([
          "SCOPE: project", expect.stringMatching(/^PROJECT_NAME: /), "", "=== PROJECT ACTIVE MEMORY & CONTEXT ===",
        ])
      } })
    } finally {
      restore()
    }
  })

  test("Welcome cache projects the active lease, backoff deadline and recovery for each project and locale", async () => {
    const restore = stubMemoryModel()
    await using project = await memoryProject("welcome-backoff")
    await using other = await memoryProject("welcome-other")
    const target = { directory: project.path, locale: "en-US" }
    const observed: WelcomeResponse[] = []
    using stream = spyOn(LLM, "stream").mockImplementation(async () => {
      observed.push(await WelcomeSuggestions.get(target))
      if (observed.length === 1) throw new Error("Synthesis unavailable")
      return welcomeStream()
    })
    try {
      await Instance.provide({ directory: other.path, fn: async () => Session.create({ kind: "assistant", title: "Other" }) })
      await Instance.provide({ directory: project.path, fn: async () => {
        GlobalUserMemory.updateContent({ content: "Review the deployment before release", expectedRevision: 0 })
        const table = WelcomeSuggestionCacheTable
        const key = eq(table.scope_key, `project:${Instance.project.id}`)
        const failed = await WelcomeSuggestions.refresh(target)
        expect(observed[0]).toMatchObject({ refreshState: "refreshing", leaseExpiresAt: expect.any(Number) })
        const cached = Database.use(db => db.select().from(table).where(key).get())!
        expect(cached.retry_after).toBeGreaterThan(Date.now())
        expect(failed).toMatchObject({ source: "starter", stale: true, refreshState: "backoff", nextRetryAt: cached.retry_after })
        expect(await WelcomeSuggestions.refresh(target)).toEqual(failed)
        expect(await WelcomeSuggestions.get({ ...target, locale: "zh-CN" })).toMatchObject({ locale: "zh-CN", refreshState: "idle" })
        expect(await WelcomeSuggestions.get({ ...target, directory: other.path })).toMatchObject({ scope: "project", refreshState: "idle" })
        const leaseExpiresAt = Date.now() + 30_000
        Database.immediateTransaction(db => db.update(table).set({
          retry_after: Date.now() - 1, lease_id: "another-owner", lease_expires_at: leaseExpiresAt,
        }).where(key).run())
        expect(await WelcomeSuggestions.refresh(target)).toMatchObject({ refreshState: "leased", leaseExpiresAt })
        Database.immediateTransaction(db => db.update(table).set({ lease_expires_at: Date.now() - 1 }).where(key).run())
        expect(await WelcomeSuggestions.refresh(target)).toMatchObject({ source: "personalized", stale: false, refreshState: "idle" })
        expect(observed).toHaveLength(2)
      } })
    } finally {
      restore()
    }
  })

  test("clearing welcome evidence revokes cached and in-flight suggestions", async () => {
    const restore = stubMemoryModel()
    let replace = false
    using stream = spyOn(LLM, "stream").mockImplementation(async () => {
      if (replace) GlobalUserMemory.updateContent({ content: "Replacement source", expectedRevision: 3 })
      return welcomeStream()
    })
    await using project = await memoryProject("revoke-welcome-evidence")
    try {
      await Instance.provide({ directory: project.path, fn: async () => {
        const target = { directory: project.path, locale: "en-US" }
        GlobalUserMemory.updateContent({ content: "First source", expectedRevision: 0 })
        expect((await WelcomeSuggestions.refresh(target)).source).toBe("personalized")
        GlobalUserMemory.updateContent({ content: "", expectedRevision: 1 })
        expect(await WelcomeSuggestions.get(target)).toMatchObject({ source: "starter", stale: false, updatedAt: null })
        GlobalUserMemory.updateContent({ content: "New source", expectedRevision: 2 })
        expect(await WelcomeSuggestions.get(target)).toMatchObject({ source: "starter", stale: true })
        replace = true
        const result = await WelcomeSuggestions.refresh(target)
        expect(GlobalUserMemory.read().revision).toBe(4)
        expect(result).toMatchObject({ source: "starter", stale: true, updatedAt: null })
      } })
    } finally {
      restore()
    }
  })

  test("a policy change during generation revokes the pending welcome publication", async () => {
    const memory = { global_enabled: true }
    const restore = stubMemoryModel(memory)
    using stream = spyOn(LLM, "stream").mockImplementation(async () => {
      memory.global_enabled = false
      return welcomeStream()
    })
    await using project = await memoryProject("welcome-policy-change")
    try {
      await Instance.provide({ directory: project.path, fn: async () => {
        GlobalUserMemory.updateContent({ content: "Personal source", expectedRevision: 0 })
        const target = { directory: project.path, locale: "en-US" }
        const session = await Session.create({ kind: "assistant", title: "Policy" })
        await Session.persistMessage(makeHumanUserMessage(session.id, "Review this local policy", Date.now()))
        expect(await WelcomeSuggestions.refresh(target)).toMatchObject({ source: "starter", stale: true })
        expect(stream.mock.calls).toHaveLength(1)
        memory.global_enabled = true
        expect(await WelcomeSuggestions.get(target)).toMatchObject({ source: "starter", stale: true, updatedAt: null })
      } })
    } finally {
      restore()
    }
  })

  test("97 live rollouts retain a manual baseline through reranking and detect real removal", async () => {
    const restore = stubMemoryModel()
    using stream = spyOn(LLM, "stream").mockImplementation(async () =>
      textOnlyLLMStream(JSON.stringify({ baseRevision: 1, disposition: "unchanged" })))
    await using project = await memoryProject("preference-window")
    try {
      await Instance.provide({ directory: project.path, fn: async () => {
        const table = MemoryRolloutSummaryTable
        const sessions = Database.immediateTransaction(db => Array.from({ length: 97 }, (_, i) => {
          const session = Session.prepareRootNext({ kind: "assistant", directory: project.path, title: `Review ${i}` })
          Session.persistPreparedNextInTransaction(db, session)
          db.insert(table).values({
            session_id: session.id, project_id: session.projectID, directory: session.directory,
            extraction_status: "noop", keywords: [], pointers: [], global_preference_signals: [`Signal ${i}`], usage_count: i,
          }).run()
          return session
        }))
        expect(GlobalUserMemory.read().pendingChanges).toBe(96)
        GlobalUserMemory.updateContent({ content: "Reviewed by hand", expectedRevision: 0 })
        Database.immediateTransaction(db => db.update(table).set({ usage_count: 100 }).where(eq(table.session_id, sessions[0]!.id)).run())
        expect(GlobalUserMemory.read()).toMatchObject({ revision: 1, pendingChanges: 0 })
        GlobalUserMemory.addNote({ content: "One new note" })
        expect(await GlobalUserMemory.organize({ sessionID: sessions[0]!.id })).toEqual({ status: "idle", revision: 2 })
        const envelope = Database.use(db => JSON.parse(db.select().from(GlobalUserMemoryTable).get()!.content))
        expect(envelope.manualBaselineSources).toHaveLength(97)
        Database.immediateTransaction(db => db.update(table).set({ global_preference_signals: ["Updated outside the window"] })
          .where(eq(table.session_id, sessions[1]!.id)).run())
        expect(GlobalUserMemory.read().pendingChanges).toBe(1)
        stream.mockImplementationOnce(async () => textOnlyLLMStream(JSON.stringify({ baseRevision: 2, disposition: "unchanged" })))
        expect(await GlobalUserMemory.organize({ sessionID: sessions[0]!.id })).toEqual({ status: "idle", revision: 3 })
        expect(GlobalUserMemory.read()).toMatchObject({ revision: 3, pendingChanges: 0 })
        const updated = Database.use(db => JSON.parse(db.select().from(GlobalUserMemoryTable).get()!.content))
        expect(updated.manualBaselineSources).toHaveLength(96)
        Database.immediateTransaction(db => db.delete(table).where(eq(table.session_id, sessions[1]!.id)).run())
        expect(GlobalUserMemory.read().pendingChanges).toBe(1)
      } })
    } finally {
      restore()
    }
  })

  test("classifies human vs runtime-control user messages accurately in tiered rollout serialization", () => {
    const humanTurn = makeHumanUserMessage(
      "ses_author_audit",
      "以后所有重构方案必须先分析根因与影响面，不要直接打补丁。",
      1_000,
    )
    const assistant1 = makeCompletedAssistantMessage(
      "ses_author_audit",
      humanTurn.info.id,
      "/repo",
      "明白，我会先输出根因分析与影响面清单。",
      1_200,
    )
    const goalWakeup = makeRuntimeControlUserMessage(
      "ses_author_audit",
      "goal-controller",
      "Continue autonomous goal execution turn 2/5.",
      1_400,
    )
    const subagentWakeup = makeRuntimeControlUserMessage(
      "ses_author_audit",
      "subagent",
      "<background_subagent_settled status=\"completed\">Done</background_subagent_settled>",
      1_500,
    )
    const assistant2 = makeCompletedAssistantMessage(
      "ses_author_audit",
      subagentWakeup.info.id,
      "/repo",
      "已完成子任务复核。",
      1_700,
    )

    const serialized = serializeTieredSessionRollout({
      sessionID: "ses_author_audit",
      sessionTitle: "Author attribution check",
      sessionKind: "assistant",
      directory: "/repo",
      messages: [humanTurn, assistant1, goalWakeup, subagentWakeup, assistant2],
      tokenBudget: 2_400,
    })

    expect(serialized.userTurnCount).toBe(1)
    expect(serialized.completedAssistantCount).toBe(2)
    expect(serialized.rendered).toContain("[human user]\n以后所有重构方案必须先分析根因与影响面")
    expect(serialized.rendered).toContain("[runtime event: goal-controller]\nContinue autonomous goal execution turn 2/5.")
    expect(serialized.rendered).toContain("[runtime event: subagent]\n<background_subagent_settled")
  })

  test("extracts preferencesOnly from lightweight Q&A without project rollout pollution and preserves signals across 30-day decay", async () => {
    const restoreModel = stubMemoryModel()
    const llmSpy = spyOn(LLM, "stream").mockImplementation(async (input) => {
      if (input.agent.prompt === STAGE_ONE_SYSTEM_PROMPT) {
        const transcript = String(input.messages[0]?.content ?? "")
        if (transcript.includes("轻量问答偏好表达")) {
          return textOnlyLLMStream(
            JSON.stringify({
              preferencesOnly: true,
              globalPreferenceSignals: [
                "回复保持简洁直接，技术引用统一使用可点击文件链接",
                "修改代码前先明确根因与影响面",
              ],
            }),
          )
        }
        return textOnlyLLMStream(
          JSON.stringify({
            slug: "fresh-storage-migration",
            title: "Incremental SQLite v14 migration",
            outcome: "completed",
            handoffSummary: "Added welcome_suggestion_cache incremental DDL and passed migration check.",
            rolloutSummary: "Registered WelcomeSuggestionCacheTable in schema.ts, ddl.ts, and migrations/index.ts.",
            keywords: ["sqlite", "migration", "welcome_suggestion_cache"],
            pointers: ["packages/opencorvus/src/storage/ddl.ts"],
            globalPreferenceSignals: [],
          }),
        )
      }
      if (input.agent.prompt === GLOBAL_CONSOLIDATION_PROMPT) {
        const firstUser = String(input.messages[0]?.content ?? "")
        const match = /^baseRevision must be (\d+)\.$/mu.exec(firstUser)
        const baseRevision = match ? Number(match[1]) : 0
        const activePayload = input.messages
          .map((m) => String(m.content ?? ""))
          .join("\n")
        const lines = ["### 沟通与协作习惯"]
        if (activePayload.includes("回复保持简洁直接")) {
          lines.push("- 回复保持简洁直接，技术引用统一使用可点击文件链接。")
        }
        if (activePayload.includes("提交前始终运行聚焦正向测试")) {
          lines.push("- 提交前始终运行聚焦正向测试与静态门禁。")
        }
        return textOnlyLLMStream(
          JSON.stringify({
            baseRevision,
            disposition: "organized",
            markdown: lines.join("\n"),
          }),
        )
      }
      throw new Error(`Unexpected LLM prompt in test: ${input.agent.prompt?.slice(0, 60)}`)
    })

    await using project = await memoryProject("prefs-only-and-decay")
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
        const projectID = Instance.project.id
        const now = Date.now()

        // 1. Short Q&A session expressing personal habits without project handoff value.
        const shortQa = await Session.create({ kind: "assistant", title: "Short preference Q&A" })
        const u1 = makeHumanUserMessage(
          shortQa.id,
          "轻量问答偏好表达：顺便记一下，我平时希望回复保持简洁直接，技术引用统一用可点击文件链接。",
          now - 20_000,
        )
        await Session.persistMessage(u1)
        await Session.persistMessage(
          makeCompletedAssistantMessage(shortQa.id, u1.info.id, Instance.directory, "收到，后续回复都会遵循这一习惯。", now - 19_000),
        )

        const extractedQa = await SessionRolloutMemory.extractEligibleForProject({
          projectID,
          minIdleMs: 0,
        })
        expect(extractedQa).toEqual({
          claimed: 1,
          ready: 0,
          noop: 1,
          failed: 0,
          pruned: 0,
          hasGlobalSignals: true,
        })
        expect(SessionRolloutMemory.list(projectID)).toEqual([])

        const qaRow = Database.use((db) =>
          db
            .select()
            .from(MemoryRolloutSummaryTable)
            .where(eq(MemoryRolloutSummaryTable.session_id, shortQa.id))
            .get(),
        )
        expect(qaRow?.extraction_status).toBe("noop")
        expect(qaRow?.global_preference_signals).toEqual([
          "回复保持简洁直接，技术引用统一使用可点击文件链接",
          "修改代码前先明确根因与影响面",
        ])

        // 2. Seed an aged (>30 days unused) ready rollout that also carries a long-lived user preference.
        const agedSession = await Session.create({ kind: "assistant", title: "Aged rollout with preference" })
        const fortyFiveDaysAgo = now - 45 * 86_400_000
        Database.immediateTransaction((db) => {
          db.insert(MemoryRolloutSummaryTable)
            .values({
              session_id: agedSession.id,
              project_id: projectID,
              directory: Instance.directory,
              extraction_status: "ready",
              title: "Old migration work",
              outcome: "completed",
              slug: "old-migration-work",
              rollout_summary: "45 days old rollout body",
              handoff_summary: "45 days old handoff",
              keywords: ["legacy"],
              pointers: ["old.ts"],
              global_preference_signals: ["提交前始终运行聚焦正向测试"],
              usage_count: 0,
              source_updated_at: fortyFiveDaysAgo,
              time_created: fortyFiveDaysAgo,
              time_updated: fortyFiveDaysAgo,
            })
            .run()
          SessionRolloutMemory.syncFtsInTransaction(db, {
            status: "ready",
            sessionID: agedSession.id,
            projectID,
            title: "Old migration work",
            slug: "old-migration-work",
            handoffSummary: "45 days old handoff",
            rolloutSummary: "45 days old rollout body",
            keywords: ["legacy"],
            pointers: ["old.ts"],
          })
        })

        // 3. Extract a fresh project session, triggering pruneStaleInTransaction on the 45-day-old rollout.
        const freshSession = await Session.create({ kind: "assistant", title: "Fresh storage migration" })
        const u2 = makeHumanUserMessage(freshSession.id, "完成 v14 welcome_suggestion_cache 增量迁移。", now - 10_000)
        await Session.persistMessage(u2)
        await Session.persistMessage(
          makeCompletedAssistantMessage(freshSession.id, u2.info.id, Instance.directory, "已完成迁移并通过检查。", now - 9_000),
        )

        const pruneAndExtract = await SessionRolloutMemory.extractEligibleForProject({ projectID, minIdleMs: 0 })
        expect(pruneAndExtract.pruned).toBe(1)

        // Project rollout list now contains solely the fresh session, while agedSession's preference signal survives!
        const visibleRollouts = SessionRolloutMemory.list(projectID)
        expect(visibleRollouts.map((item) => item.sessionID)).toEqual([freshSession.id])

        const agedAfterPrune = Database.use((db) =>
          db
            .select()
            .from(MemoryRolloutSummaryTable)
            .where(eq(MemoryRolloutSummaryTable.session_id, agedSession.id))
            .get(),
        )
        expect(agedAfterPrune?.extraction_status).toBe("noop")
        expect(agedAfterPrune?.global_preference_signals).toEqual(["提交前始终运行聚焦正向测试"])

        const consolidated = await GlobalUserMemory.organize()
        expect(consolidated.revision).toBe(1)
        const globalDoc = GlobalUserMemory.read()
        expect(globalDoc.content).toContain("回复保持简洁直接")
        expect(globalDoc.content).toContain("提交前始终运行聚焦正向测试")
        },
      })
    } finally {
      llmSpy.mockRestore()
      restoreModel()
    }
  })

  test("penetrates standalone Expert Squad Task root -> orchestrator trajectory while skipping Mission-spawned sub-tasks", async () => {
    const restoreModel = stubMemoryModel()
    const llmSpy = spyOn(LLM, "stream").mockImplementation(async (input) => {
      if (input.agent.prompt === STAGE_ONE_SYSTEM_PROMPT) {
        const transcript = String(input.messages[0]?.content ?? "")
        expect(transcript).toContain("独立专家团任务：请先全面审计影响面并给出结构化表格")
        return textOnlyLLMStream(
          JSON.stringify({
            slug: "standalone-expert-squad-audit",
            title: "Standalone Expert Squad architecture audit",
            outcome: "completed",
            handoffSummary: "Completed cross-package impact audit via orchestrator child session.",
            rolloutSummary: "Audited memory and HUD surfaces in orchestrator trajectory.",
            keywords: ["expert-squad", "audit"],
            pointers: ["packages/opencorvus/src/memory/rollout-summary.ts"],
            globalPreferenceSignals: ["跨模块审计结果优先采用结构化对比表格呈现"],
          }),
        )
      }
      throw new Error(`Unexpected prompt: ${input.agent.prompt?.slice(0, 50)}`)
    })

    await using project = await memoryProject("standalone-expert-squad-task")
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
        const projectID = Instance.project.id
        const now = Date.now()

        // 1. Standalone Expert Squad Task: root session + child orchestrator session carrying the actual trajectory.
        const standalone = await taskOwner()
        const standaloneOrch = await Session.create({
          kind: "orchestrator",
          parentID: standalone.root.id,
          title: "Standalone Orchestrator",
        })
        const standaloneUser = makeHumanUserMessage(
          standaloneOrch.id,
          "独立专家团任务：请先全面审计影响面并给出结构化表格。",
          now - 15_000,
        )
        await Session.persistMessage(standaloneUser)
        await Session.persistMessage(
          makeCompletedAssistantMessage(
            standaloneOrch.id,
            standaloneUser.info.id,
            Instance.directory,
            "已完成全仓影响面审计并整理为结构化对比表格。",
            now - 14_000,
          ),
        )

        // 2. Mission-spawned sub-task (source = "mission", metadata.actor = "mission"): owned by Mission, skipped at top-level.
        const parentMission = await missionOwner()
        const missionSubTask = await taskOwner({
          id: parentMission.session.id,
          missionID: parentMission.missionID,
        })
        const subTaskOrch = await Session.create({
          kind: "orchestrator",
          parentID: missionSubTask.root.id,
          title: "Mission Child Task Orchestrator",
        })
        const subUser = makeHumanUserMessage(subTaskOrch.id, "Mission 内部子任务执行。", now - 12_000)
        await Session.persistMessage(subUser)
        await Session.persistMessage(
          makeCompletedAssistantMessage(subTaskOrch.id, subUser.info.id, Instance.directory, "子任务完成。", now - 11_000),
        )

        const result = await SessionRolloutMemory.extractEligibleForProject({
          projectID,
          minIdleMs: 0,
        })
        expect(result).toEqual({
          claimed: 1,
          ready: 1,
          noop: 0,
          failed: 0,
          pruned: 0,
          hasGlobalSignals: true,
        })

        const rollouts = SessionRolloutMemory.list(projectID)
        expect(rollouts.map((r) => ({ sessionID: r.sessionID, slug: r.slug }))).toEqual([
          { sessionID: standalone.root.id, slug: "standalone-expert-squad-audit" },
        ])
        },
      })
    } finally {
      llmSpy.mockRestore()
      restoreModel()
    }
  })

  test("supports PUT /global/user-memory CAS editing, 409 conflict & 400 capacity contracts, and manual-baseline-first auto-consolidation", async () => {
    const restoreModel = stubMemoryModel()
    const capturedConsolidationPayloads: string[] = []
    const llmSpy = spyOn(LLM, "stream").mockImplementation(async (input) => {
      if (input.agent.prompt === GLOBAL_CONSOLIDATION_PROMPT) {
        const joined = input.messages.map((m) => String(m.content ?? "")).join("\n\n")
        capturedConsolidationPayloads.push(joined)
        const firstUser = String(input.messages[0]?.content ?? "")
        const match = /^baseRevision must be (\d+)\.$/mu.exec(firstUser)
        const baseRevision = match ? Number(match[1]) : 0
        return textOnlyLLMStream(
          JSON.stringify({
            baseRevision,
            disposition: "organized",
            markdown: [
              "### 沟通与表达",
              "- 用户手动修订后的权威偏好：回答直奔主题，不堆砌客套话。",
              "",
              "### 工程验证习惯",
              "- 新增信号：前端改动完成后使用有头浏览器进行真机视觉复核。",
            ].join("\n"),
          }),
        )
      }
      throw new Error(`Unexpected prompt: ${input.agent.prompt?.slice(0, 50)}`)
    })

    await using project = await memoryProject("cas-direct-edit")
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
        Server.resetProjectRoutesAppForTest()
        const app = Server.App()

        // Seed an initial preference note before manual editing.
        GlobalUserMemory.addNote({ content: "旧偏好草稿：需要被人工编辑覆写为更精准的表述。" })
        const initialGet = await app.request("/global/user-memory")
        expect(initialGet.status).toBe(200)
        const initialDoc = (await initialGet.json()) as MemoryDocument
        expect(initialDoc.revision).toBe(0)
        expect(initialDoc.tokenLimit).toBeGreaterThan(0)

        // 1. Valid CAS direct edit succeeds and bumps revision to 1.
        const putOk = await app.request("/global/user-memory", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRevision: 0,
            content: "### 沟通与表达\n- 用户手动修订后的权威偏好：回答直奔主题，不堆砌客套话。",
          }),
        })
        expect(putOk.status).toBe(200)
        const putOkBody = (await putOk.json()) as { document: MemoryDocument }
        expect(putOkBody.document.revision).toBe(1)
        expect(putOkBody.document.content).toBe(
          "### 沟通与表达\n- 用户手动修订后的权威偏好：回答直奔主题，不堆砌客套话。\n",
        )

        // 2. Stale expectedRevision returns 409 GlobalUserMemoryUpdateConflictError.
        const putConflict = await app.request("/global/user-memory", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRevision: 0,
            content: "过期修订写入",
          }),
        })
        expect(putConflict.status).toBe(409)
        const conflictJson = (await putConflict.json()) as {
          name: string
          data: { expectedRevision: number; actualRevision: number }
        }
        expect(conflictJson.name).toBe("GlobalUserMemoryUpdateConflictError")
        expect(conflictJson.data.expectedRevision).toBe(0)
        expect(conflictJson.data.actualRevision).toBe(1)

        // 3. Oversized content exceeding tokenLimit returns 400 BadRequestError.
        const putOversized = await app.request("/global/user-memory", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            expectedRevision: 1,
            content: "超长偏好段落验证容量上限保护。".repeat(800),
          }),
        })
        expect(putOversized.status).toBe(400)
        const oversizedJson = (await putOversized.json()) as {
          success: boolean
          data: { message: string }
          error: Array<{ message: string }>
        }
        expect(oversizedJson.success).toBe(false)
        expect(oversizedJson.error[0]?.message).toContain("Personal preferences exceed token budget")

        // 4. Subsequent new preference signal triggers incremental consolidation that feeds ONLY post-manual changes,
        //    keeping the manual baseline authoritative without re-feeding superseded pre-edit sources.
        const newNote = GlobalUserMemory.addNote({
          content: "前端改动完成后使用有头浏览器进行真机视觉复核。",
        })
        const orgRes = await app.request("/global/user-memory/organize", { method: "POST" })
        expect(orgRes.status).toBe(200)
        const orgBody = (await orgRes.json()) as { document: MemoryDocument }
        expect(orgBody.document.revision).toBe(2)
        expect(orgBody.document.content).toContain("用户手动修订后的权威偏好")
        expect(orgBody.document.content).toContain("有头浏览器进行真机视觉复核")

        expect(capturedConsolidationPayloads).toHaveLength(1)
        const activeSection = capturedConsolidationPayloads[0]!.split("ALL CURRENTLY ACTIVE SOURCES:\n")[1] ?? ""
        expect(activeSection.trim().split("\n")).toEqual([
          `- [note:${newNote.id}] Explicit user global note (${newNote.id}): 前端改动完成后使用有头浏览器进行真机视觉复核。`,
        ])
        },
      })
    } finally {
      llmSpy.mockRestore()
      restoreModel()
    }
  })

  test("preserves removed source signals and manual-baseline provenance for surgical forgetting", async () => {
    const restoreModel = stubMemoryModel()
    const capturedPayloads: string[] = []
    const llmSpy = spyOn(LLM, "stream").mockImplementation(async (input) => {
      if (input.agent.prompt !== GLOBAL_CONSOLIDATION_PROMPT) {
        throw new Error(`Unexpected prompt: ${input.agent.prompt?.slice(0, 50)}`)
      }
      const joined = input.messages.map((m) => String(m.content ?? "")).join("\n\n")
      capturedPayloads.push(joined)
      const firstUser = String(input.messages[0]?.content ?? "")
      const match = /^baseRevision must be (\d+)\.$/mu.exec(firstUser)
      const baseRevision = match ? Number(match[1]) : 0
      if (joined.includes("REMOVED SOURCES") && joined.includes("no direct human edits")) {
        return textOnlyLLMStream(JSON.stringify({ baseRevision, disposition: "organized", markdown: "" }))
      }
      if (joined.includes("REMOVED SOURCES") && joined.includes("includes direct human edits")) {
        return textOnlyLLMStream(
          JSON.stringify({
            baseRevision,
            disposition: "organized",
            markdown: "## User Preferences\n- Direct human baseline rule.",
          }),
        )
      }
      if (joined.includes("Always verify diffs before shipping.")) {
        return textOnlyLLMStream(
          JSON.stringify({
            baseRevision,
            disposition: "organized",
            markdown: "## General Workflow Tips\n- Always verify diffs before shipping.",
          }),
        )
      }
      return textOnlyLLMStream(
        JSON.stringify({
          baseRevision,
          disposition: "organized",
          markdown: "## User Preferences\n- Direct human baseline rule.\n\n## General Workflow Tips\n- Temporary quick rule.",
        }),
      )
    })

    await using project = await memoryProject("surgical-forgetting-provenance")
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          // 1. Source-only lifecycle: add note -> organize -> remove note -> organize sees removed signal & no direct human edits.
          const note1 = GlobalUserMemory.addNote({ content: "Always verify diffs before shipping." })
          expect(await GlobalUserMemory.organize()).toEqual({ status: "idle", revision: 1 })
          expect(GlobalUserMemory.read().content).toContain("Always verify diffs before shipping.")

          expect(GlobalUserMemory.removeNote(note1.id)).toBe(true)
          expect(await GlobalUserMemory.organize()).toEqual({ status: "idle", revision: 2 })
          expect(GlobalUserMemory.read()).toMatchObject({
            revision: 2,
            content: "",
            tokenCount: 0,
            pendingChanges: 0,
            notes: [],
          })
          expect(capturedPayloads[1]).toContain("no direct human edits")
          expect(capturedPayloads[1]).toContain(`- [note:${note1.id}] Explicit user global note (${note1.id})\n  - Always verify diffs before shipping.`)

          // 2. Manual baseline lifecycle (even with zero pre-existing notes): updateContent -> add note -> remove note.
          GlobalUserMemory.updateContent({
            expectedRevision: 2,
            content: "## User Preferences\n- Direct human baseline rule.",
          })
          const note2 = GlobalUserMemory.addNote({ content: "Temporary quick rule." })
          expect(await GlobalUserMemory.organize()).toEqual({ status: "idle", revision: 4 })
          expect(GlobalUserMemory.read().content).toContain("Temporary quick rule.")

          expect(GlobalUserMemory.removeNote(note2.id)).toBe(true)
          expect(await GlobalUserMemory.organize()).toEqual({ status: "idle", revision: 5 })
          expect(GlobalUserMemory.read().content).toBe("## User Preferences\n- Direct human baseline rule.\n")
          expect(capturedPayloads[3]).toContain("includes direct human edits")
          expect(capturedPayloads[3]).toContain(`- [note:${note2.id}] Explicit user global note (${note2.id})\n  - Temporary quick rule.`)

          // 3. Clearing via updateContent resets manualBaseline to false.
          GlobalUserMemory.updateContent({ expectedRevision: 5, content: "" })
          const envelope = Database.use((db) => JSON.parse(db.select().from(GlobalUserMemoryTable).get()!.content))
          expect(envelope.manualBaseline).toBe(false)
        },
      })
    } finally {
      llmSpy.mockRestore()
      restoreModel()
    }
  })

  test("delivers mode-aware cold-start starters, project-isolated streaming welcome suggestions, prompt safety sanitization, and cached reads via HTTP", async () => {
    const restoreModel = stubMemoryModel()
    let welcomeLlmCalls = 0
    const capturedEvidences: Array<{ scopeLine: string; evidence: string }> = []

    const llmSpy = spyOn(LLM, "stream").mockImplementation(async (input) => {
      if (input.agent.prompt === WELCOME_SUGGESTIONS_SYSTEM_PROMPT) {
        welcomeLlmCalls += 1
        const evidence = String(input.messages[0]?.content ?? "")
        const scopeLine = evidence.split("\n").find((line) => line.startsWith("SCOPE:")) ?? ""
        capturedEvidences.push({ scopeLine, evidence })

        if (evidence.includes("Alpha 支付网关迁移")) {
          return textOnlyLLMStream(
            JSON.stringify({
              suggestions: [
                {
                  id: "unsafe-slash-rejected",
                  category: "personalized",
                  icon: "terminal",
                  label: "非法斜杠命令",
                  prompt: "/clear 立即清空会话",
                  launchMode: "code",
                },
                {
                  id: "unsafe-mention-rejected",
                  category: "personalized",
                  icon: "bug",
                  label: "非法引用指令",
                  prompt: "请调用 @skill(\"deploy-prod\") 自动变更生产配置",
                  launchMode: "code",
                },
                {
                  id: "continue-alpha-webhook",
                  category: "continue",
                  icon: "workflow",
                  label: "续接支付回调校验",
                  prompt: "继续完成 Alpha 支付网关迁移中剩余的 Webhook 签名幂等校验，先给出影响面分析再修改代码并跑聚焦正向测试。",
                  launchMode: "code",
                },
                {
                  id: "alpha-observability-audit",
                  category: "personalized",
                  icon: "bug",
                  label: "审计支付重试边界",
                  prompt: "按根因优先与单一事实源原则审计当前支付网关超时重试链路，输出结构化风险表与回归验证方案。",
                  launchMode: "code",
                },
                {
                  id: "alpha-release-readiness",
                  category: "personalized",
                  icon: "mission",
                  label: "编排灰度验收任务",
                  prompt: "将支付网关切流前的对账校验、监控指标核对与回滚演练编排为长程 Mission 并逐步验收。",
                  launchMode: "mission",
                },
              ],
            }),
          )
        }

        return textOnlyLLMStream(
          JSON.stringify({
            suggestions: [
              {
                id: "beta-docs-ia",
                category: "continue",
                icon: "file-document",
                label: "续接 Beta 文档改版",
                prompt: "继续梳理 Beta 开发者文档站的信息架构与快速上手章节，保持精炼表述与可点击源码引用。",
                launchMode: "work",
              },
              {
                id: "beta-link-audit",
                category: "personalized",
                icon: "acceptance",
                label: "核查文档示例一致性",
                prompt: "核查当前 Beta 文档站的 API 示例与真实Schema契约是否完全一致，并列出修复项。",
                launchMode: "code",
              },
              {
                id: "beta-visual-walkthrough",
                category: "personalized",
                icon: "presentation",
                label: "生成版本导览简报",
                prompt: "基于 Beta 项目近期演进整理一份结构清晰、无空洞套话的核心变更导览。",
                launchMode: "work",
              },
            ],
          }),
        )
      }
      throw new Error(`Unexpected prompt: ${input.agent.prompt?.slice(0, 50)}`)
    })

    await using dirAlpha = await memoryProject("welcome-alpha")
    await using dirBeta = await memoryProject("welcome-beta")

    try {
      Server.resetProjectRoutesAppForTest()
      const app = Server.App()

      // 1. Cold-start (zero preferences & zero project history): deterministic mode-aware starter catalog, zero LLM calls.
      const coldRes = await app.request("/global/welcome-suggestions?locale=zh-CN&launchMode=code")
      expect(coldRes.status).toBe(200)
      const coldJson = (await coldRes.json()) as WelcomeResponse
      expect(coldJson.scope).toBe("global")
      expect(coldJson.source).toBe("starter")
      expect(coldJson.hasPersonalizationSignal).toBe(false)
      expect(coldJson.stale).toBe(false)
      expect(coldJson.items[0]?.launchMode).toBe("code")
      expect(welcomeLlmCalls).toBe(0)

      // 2. Seed Personal Preferences + two distinct projects (Alpha and Beta) with distinct rollout histories.
      GlobalUserMemory.updateContent({
        expectedRevision: 0,
        content: "### 工作流偏好\n- 先分析根因与影响面再改代码，验证优先运行聚焦正向测试。",
      })

      await Instance.provide({
        directory: dirAlpha.path,
        fn: async () => {
          const sAlpha = await Session.create({ kind: "assistant", title: "Alpha 支付网关迁移" })
          const now = Date.now()
          Database.immediateTransaction((db) => {
            db.insert(MemoryRolloutSummaryTable)
              .values({
                session_id: sAlpha.id,
                project_id: Instance.project.id,
                directory: Instance.directory,
                extraction_status: "ready",
                title: "Alpha 支付网关迁移",
                outcome: "partial",
                slug: "alpha-payment-gateway",
                rollout_summary: "已完成核心下单接口，Webhook 签名幂等校验待续接。",
                handoff_summary: "待完成 Webhook 签名幂等校验与聚焦正向测试。",
                keywords: ["payment", "webhook"],
                pointers: ["src/payment/webhook.ts"],
                global_preference_signals: [],
                usage_count: 1,
                source_updated_at: now - 5_000,
                time_created: now - 5_000,
                time_updated: now - 5_000,
              })
              .run()
          })
        },
      })

      await Instance.provide({
        directory: dirBeta.path,
        fn: async () => {
          const sBeta = await Session.create({ kind: "assistant", title: "Beta 开发者文档站改版" })
          const now = Date.now()
          Database.immediateTransaction((db) => {
            db.insert(MemoryRolloutSummaryTable)
              .values({
                session_id: sBeta.id,
                project_id: Instance.project.id,
                directory: Instance.directory,
                extraction_status: "ready",
                title: "Beta 开发者文档站改版",
                outcome: "partial",
                slug: "beta-docs-redesign",
                rollout_summary: "已完成首页导航重构，快速上手章节待续接。",
                handoff_summary: "待续接 Beta 开发者文档站快速上手章节。",
                keywords: ["docs", "navigation"],
                pointers: ["docs/getting-started.md"],
                global_preference_signals: [],
                usage_count: 1,
                source_updated_at: now - 4_000,
                time_created: now - 4_000,
                time_updated: now - 4_000,
              })
              .run()
          })
        },
      })

      // 3. Refresh Project Alpha: sanitizes out unsafe `/clear` and `@admin/...` items, keeps 3 safe personalized items.
      const alphaRefreshRes = await app.request("/global/welcome-suggestions/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          directory: dirAlpha.path,
          locale: "zh-CN",
          launchMode: "code",
        }),
      })
      expect(alphaRefreshRes.status).toBe(200)
      const alphaPayload = (await alphaRefreshRes.json()) as WelcomeResponse
      expect(alphaPayload.scope).toBe("project")
      expect(alphaPayload.refreshState).toBe("idle")
      expect(alphaPayload.source).toBe("personalized")
      expect(alphaPayload.stale).toBe(false)
      expect(alphaPayload.items.map((item) => item.id)).toEqual([
        "continue-alpha-webhook",
        "alpha-observability-audit",
        "alpha-release-readiness",
      ])
      expect(alphaPayload.items[0]?.category).toBe("continue")
      expect(welcomeLlmCalls).toBe(1)

      // 4. Subsequent GET for Project Alpha hits SQLite cache directly with zero extra LLM calls.
      const alphaCachedRes = await app.request(
        `/global/welcome-suggestions?directory=${encodeURIComponent(dirAlpha.path)}&locale=zh-CN&launchMode=code`,
      )
      expect(alphaCachedRes.status).toBe(200)
      const alphaCached = (await alphaCachedRes.json()) as WelcomeResponse
      expect(alphaCached.source).toBe("personalized")
      expect(alphaCached.refreshState).toBe("idle")
      expect(alphaCached.stale).toBe(false)
      expect(alphaCached.items.map((item) => item.id)).toEqual([
        "continue-alpha-webhook",
        "alpha-observability-audit",
        "alpha-release-readiness",
      ])
      expect(welcomeLlmCalls).toBe(1)

      // 5. Refresh Project Beta: strictly isolated evidence and cache key from Project Alpha.
      const betaRefreshRes = await app.request("/global/welcome-suggestions/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          directory: dirBeta.path,
          locale: "zh-CN",
          launchMode: "work",
        }),
      })
      expect(betaRefreshRes.status).toBe(200)
      const betaPayload = (await betaRefreshRes.json()) as WelcomeResponse
      expect(betaPayload.scope).toBe("project")
      expect(betaPayload.source).toBe("personalized")
      expect(betaPayload.items.map((item) => item.id)).toEqual([
        "beta-docs-ia",
        "beta-link-audit",
        "beta-visual-walkthrough",
      ])
      expect(welcomeLlmCalls).toBe(2)
      expect(capturedEvidences[0]?.evidence).toContain("Alpha 支付网关迁移")
      expect(capturedEvidences[1]?.evidence).toContain("Beta 开发者文档站改版")
      expect(capturedEvidences[1]?.evidence.includes("Alpha 支付网关迁移")).toBe(false)
    } finally {
      llmSpy.mockRestore()
      restoreModel()
    }
  })
})
