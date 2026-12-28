import { rolloutRequest } from "../../src/memory/rollout-summary"
import { RequestBudget } from "../../src/session/request-budget"
import { findEligibleSessions, tryClaimSessionLease } from "../../src/memory/rollout-summary-facts"
import { collectActiveGlobalSources, readStoredEnvelope, writeGlobalEnvelope, ensureEnvelopeInTransaction } from "../../src/memory/global-user-memory-facts"
import { Database as BunSQLite } from "bun:sqlite"
import path from "node:path"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { ToolRegistry } from "../../src/tool/registry"
import { Config } from "../../src/config/config"
import { EffectiveConfig } from "../../src/config/effective"
import { Identifier } from "../../src/id/id"
import { LLMActivityAbortedError } from "../../src/llm/activity"
import { CrossSessionMemoryCoordinator } from "../../src/memory/cross-session-coordinator"
import { GLOBAL_CONSOLIDATION_PROMPT, GlobalUserMemory } from "../../src/memory/global-user-memory"
import { Memory } from "../../src/memory"
import { MemoryInjection } from "../../src/memory/injection"
import { GlobalUserMemoryNoteTable, GlobalUserMemoryTable, MemoryRolloutSummaryTable } from "../../src/memory/memory.sql"
import { ProjectMemory } from "../../src/memory/project-memory"
import { ProjectMemoryOrganizer } from "../../src/memory/project-memory-organizer"
import {
  STAGE_ONE_SYSTEM_PROMPT,
  SessionRolloutMemory,
  serializeTieredSessionRollout,
} from "../../src/memory/rollout-summary"
import { Instance } from "../../src/project/instance"
import { ProtocolEventTable } from "../../src/protocol/protocol.sql"
import { Provider } from "../../src/provider/provider"
import type { Provider as ProviderType } from "../../src/provider/provider"
import { Server } from "../../src/server/server"
import { Session } from "../../src/session"
import { SessionHarnessDriver } from "../../src/session/harness-driver"
import { SessionLoop } from "../../src/session/loop"
import { SessionPrompt } from "../../src/session/prompt"
import { SessionPromptState } from "../../src/session/prompt/state"
import { SessionRuntimeContext } from "../../src/session/runtime-context"
import { SystemPrompt } from "../../src/session/system"
import { MessageTable } from "../../src/session/session.sql"
import { SessionInboxRunner } from "../../src/session/inbox-runner"
import { configurePermissionProject, controlledProviderDefinition, startControlledStreamingProvider } from "../fixture/controlled-streaming-provider"
import type { Message } from "../../src/session/message"
import { Database, eq, sql } from "../../src/storage/db"
import { SCHEMA_DDL } from "../../src/storage/ddl"
import { reconcileDerivedIndexesInTransaction } from "../../src/storage/derived-index"
import { DATABASE_MIGRATIONS } from "../../src/storage/migrations"
import { DATABASE_APPLICATION_ID, migrateSchema } from "../../src/storage/schema-migration"
import { MemoryTool } from "../../src/tool/memory"
import { Tool } from "../../src/tool/tool"
import { BUILTIN_TOOL_MANIFEST } from "../../src/tool/tool-manifest"
import { missionOwner, taskOwner } from "../fixture/continuous-goal-owner"
import { Token } from "../../src/util/token"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { mockPreparedStream } from "../fixture/mock-prepared-stream"

function globalMemoryProvider(apiURL: string) {
  const modelID = "session-prompt-owner-model"
  return spyOn(Config, "getGlobal").mockResolvedValue(Config.Info.parse({
    model: `memory-global/${modelID}`,
    provider: { "memory-global": controlledProviderDefinition(modelID, apiURL) },
  }))
}

const testModelRef = { providerID: "test", modelID: "codex-memory-v2" }

function testModel(): ProviderType.Model {
  return {
    id: testModelRef.modelID,
    providerID: testModelRef.providerID,
    name: "Cross-Session Memory Test Model",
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

function persistReview(session: Session.Info, usageCount = 0, sourceUpdatedAt = Date.now()) {
  const now = Date.now()
  const review = {
    sessionID: session.id, projectID: session.projectID, title: session.title, slug: "prior-review",
    handoffSummary: "Review complete", rolloutSummary: "已完成交接复核",
    keywords: ["handoff"], pointers: [`evidence/${usageCount}.ts`], status: "ready" as const,
  }
  Database.immediateTransaction(db => {
    db.insert(MemoryRolloutSummaryTable).values({
      session_id: session.id, project_id: review.projectID, directory: session.directory,
      extraction_status: review.status, title: review.title, outcome: "completed", slug: review.slug,
      rollout_summary: review.rolloutSummary, handoff_summary: review.handoffSummary,
      keywords: review.keywords, pointers: review.pointers, global_preference_signals: [],
      usage_count: usageCount, source_updated_at: sourceUpdatedAt, time_created: now, time_updated: now,
    }).run()
    SessionRolloutMemory.syncFtsInTransaction(db, review)
  })
}

async function reviewSession(kind: "assistant" | "root" | "mission", ready = false) {
  const session = kind === "mission" ? (await missionOwner()).session
    : kind === "root" ? (await taskOwner()).root
    : await Session.create({ kind, title: "Review handoff" })
  if (ready) persistReview(session, 3, 1)
  await appendReview(session.id)
  return session.id
}

async function appendReview(sessionID: string) {
  const now = Date.now()
  const user = makeUserMessage(sessionID, "Check the latest revision", now - 100)
  await Session.persistMessage(user)
  await Session.persistMessage(makeCompletedAssistantMessage(sessionID, user.info.id, Instance.directory, "Checked.", now - 50))
}

function makeUserMessage(sessionID: string, text: string, createdAt: number): Message.WithParts {
  const id = Identifier.ascending("message")
  const info: Message.User = {
    id,
    sessionID,
    role: "user",
    author: "user",
    agent: "assistant",
    model: testModelRef,
    time: { created: createdAt },
    extra: ProjectMemory.userInputExtra({ surface: "test.cross-session", literalText: text }),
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
  extraParts: Message.Part[] = [],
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
    tokens: { total: 180, input: 100, output: 80, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "stop",
    time: { created: createdAt, completed: createdAt + 50 },
  }
  const mainPart: Message.TextPart = {
    id: Identifier.ascending("part"),
    sessionID,
    messageID: id,
    type: "text",
    text,
  }
  const boundExtras = extraParts.map((part) => ({ ...part, sessionID, messageID: id }))
  return { info, parts: [...boundExtras, mainPart] }
}

async function waitFor(check: () => boolean, message: string, timeoutMs = 6_000) {
  const deadline = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() >= deadline) throw new Error(message)
    await Bun.sleep(25)
  }
}

describe("Codex V2 progressive cross-session memory", () => {
  afterEach(async () => {
    await resetMemoryDatabase()
  })

  test("rollout packing budgets complete multilingual requests including prior signals", () => {
    const messages = Array.from({ length: 60 }, (_, i) => {
      const request = makeUserMessage("ses_review", "请检查第 " + i + " 轮 " + "𠮷".repeat(30), i * 200)
      return [
        request,
        makeCompletedAssistantMessage(
          "ses_review",
          request.info.id,
          "/",
          "Review " + i + " complete " + "答案".repeat(80),
          i * 200 + 50,
        ),
      ]
    }).flat()
    const pack = (input: number) =>
      rolloutRequest({
        sessionID: "ses_review",
        sessionTitle: "Mixed",
        directory: "/",
        sessionKind: "assistant",
        messages,
        model: { ...testModel(), limit: { ...testModel().limit, input } },
        config: Config.Info.parse({}),
        prompt: STAGE_ONE_SYSTEM_PROMPT,
        priorSignalsBlock: "\n- prefer 中文",
      })
    expect(pack(2048)).toEqual({ status: "insufficient_context", tokenBudget: 0 })
    for (const limit of [8192, 64000]) {
      const packed = pack(limit)
      if (packed.status !== "ready") throw new Error(packed.status)
      const { totalTokensEst } = RequestBudget.estimate({
        system: [STAGE_ONE_SYSTEM_PROMPT],
        messages: packed.messages,
      })
      expect(totalTokensEst).toBeLessThanOrEqual(Math.floor((limit - 2500) * 0.7))
      expect(packed.messages[0]!.content).toMatch(/请检查第 59 轮[\s\S]*Review 59 complete[\s\S]*prefer 中文/)
    }
  })

  test("a preferences-only signal remains committed through ownership, failure and replacement", async () => {
    await using project = await memoryProject()
    let response = JSON.stringify({ preferencesOnly: true, globalPreferenceSignals: ["Use short answers"] })
    const provider = startControlledStreamingProvider({ memoryReply: () => response })
    try {
      await configurePermissionProject(
        project.path,
        { providerID: "prefs-only", modelID: "session-prompt-owner-model" },
        provider.apiURL,
      )
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const sessionID = await reviewSession("assistant")
          const scope = { projectID, sessionID, minIdleMs: 0, maxClaimed: 1, maxRolloutAgeDays: 30 }
          const extract = () => SessionRolloutMemory.extractEligibleForProject(scope)
          const signals = () =>
            Database.use((db) => collectActiveGlobalSources(db).sources.flatMap((item) => item.signals))
          expect(await extract()).toMatchObject({ noop: 1, hasGlobalSignals: true })
          await appendReview(sessionID)
          expect(tryClaimSessionLease(scope, sessionID)?.candidate.sessionID).toBe(sessionID)
          expect(signals()).toEqual(["Use short answers"])
          Database.immediateTransaction((db) =>
            db.run(sql`UPDATE memory_rollout_summary SET lease_expires_at=1 WHERE session_id=${sessionID}`),
          )
          response = "incomplete"
          expect(await extract()).toMatchObject({ failed: 1 })
          expect(signals()).toEqual(["Use short answers"])
          Database.immediateTransaction((db) =>
            db.run(sql`UPDATE memory_rollout_summary SET retry_after=1 WHERE session_id=${sessionID}`),
          )
          response = JSON.stringify({ preferencesOnly: true, globalPreferenceSignals: ["Explain in detail"] })
          expect(await extract()).toMatchObject({ noop: 1, hasGlobalSignals: true })
          expect(signals()).toEqual(["Explain in detail"])
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90000)

  test("one catch-up drains nine roots and reclaims both retry and interrupted lease deadlines", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ memoryReply: () => JSON.stringify({ noop: true }) })
    try {
      await configurePermissionProject(
        project.path,
        { providerID: "drain", modelID: "session-prompt-owner-model" },
        provider.apiURL,
      )
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const ids: string[] = []
          for (let i = 0; i < 9; i++) ids.push(await reviewSession((["root", "assistant", "mission"] as const)[i % 3]!))
          const scope = { projectID, minIdleMs: 0, maxClaimed: 4, maxRolloutAgeDays: 30 }
          for (const id of ids.slice(0, 2)) tryClaimSessionLease(scope, id)
          const at = Date.now()
          Database.immediateTransaction((db) => {
            db.run(sql`UPDATE memory_rollout_summary SET lease_expires_at=${at + 3000} WHERE session_id=${ids[0]}`)
            db.run(
              sql`UPDATE memory_rollout_summary SET lease_id=NULL,lease_expires_at=NULL,retry_after=${at + 4000} WHERE session_id=${ids[1]}`,
            )
          })
          const eligibility = findEligibleSessions(scope, at)
          expect([eligibility.batch.length, eligibility.remaining, eligibility.deadline]).toEqual([4, 3, at + 3000])
          CrossSessionMemoryCoordinator.scheduleBackgroundSync({ projectID, minIdleMs: 0 })
          const done = () =>
            Database.use((db) =>
              db.all<{ id: string }>(sql`
          SELECT session_id id FROM memory_rollout_summary WHERE project_id=${projectID} AND extraction_status='noop'`),
            )
          await waitFor(() => done().length === 9, "Expected all nine extractions", 60_000)
          expect(
            done()
              .map((item) => item.id)
              .sort(),
          ).toEqual(ids.sort())
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90000)

  test("an occupied global organizer wakes at the persisted lease expiry", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({
      memoryReply: () =>
        JSON.stringify({ baseRevision: 0, disposition: "organized", markdown: "Recovered preference" }),
    })
    try {
      await configurePermissionProject(
        project.path,
        { providerID: "global-recovery", modelID: "session-prompt-owner-model" },
        provider.apiURL,
      )
      using globalConfig = globalMemoryProvider(provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant" })
          GlobalUserMemory.addNote({ content: "Recover this preference", sourceSessionID: session.id })
          Database.immediateTransaction((db) =>
            writeGlobalEnvelope(db, {
              ...ensureEnvelopeInTransaction(db),
              status: "organizing",
              organizerLease: { id: "interrupted", revision: 0, expiresAt: Date.now() + 500 },
            }),
          )
          expect(await GlobalUserMemory.organize()).toEqual({ status: "organizing", revision: 0 })
          await waitFor(
            () => GlobalUserMemory.read().revision === 1,
            "Expected takeover of expired global lease",
            30000,
          )
          expect(GlobalUserMemory.read()).toMatchObject({
            content: "Recovered preference\n",
            pendingChanges: 0,
            status: "idle",
          })
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90000)

  test("an explicit preference arriving under a live lease receives the next automatic revision", async () => {
    await using project = await memoryProject()
    const first = Promise.withResolvers<string>()
    let calls = 0
    const provider = startControlledStreamingProvider({
      memoryReply: () =>
        ++calls === 1
          ? first.promise
          : JSON.stringify({ baseRevision: 2, disposition: "organized", markdown: "Baseline and new note" }),
    })
    try {
      await configurePermissionProject(
        project.path,
        { providerID: "global-drain", modelID: "session-prompt-owner-model" },
        provider.apiURL,
      )
      using globalConfig = globalMemoryProvider(provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant" })
          const add = (content: string) => GlobalUserMemory.addNote({ content, sourceSessionID: session.id })
          const baseline = add("Baseline")
          GlobalUserMemory.updateContent({ content: "Baseline", expectedRevision: 0 })
          add("Earlier note")
          const started = GlobalUserMemory.organize({ sessionID: session.id })
          await waitFor(() => provider.requests.length === 1, "Expected global organizer lease", 30000)
          const later = add("New note")
          first.resolve(JSON.stringify({ baseRevision: 1, disposition: "unchanged" }))
          expect(await started).toMatchObject({ status: "retry_wait", revision: 2 })
          await waitFor(() => GlobalUserMemory.read().revision === 3, "Expected automatic global follow-up", 30000)
          expect(GlobalUserMemory.read()).toMatchObject({
            status: "idle",
            pendingChanges: 0,
            content: "Baseline and new note\n",
          })
          expect(Database.use((db) => readStoredEnvelope(db)!.manualBaselineSources.map((s) => s.sourceKey))).toEqual([
            "note:" + baseline.id,
          ])
          expect(JSON.stringify(provider.requests[1]!.body)).toContain(later.id)
        },
      })
    } finally {
      first.resolve("{}")
      await provider.server.stop(true)
    }
  }, 90000)

  test("prioritizes human and final assistant evidence over bulky tool outputs and redacts secrets", () => {
    const user1 = makeUserMessage(
      "ses_tier_test",
      "Fix SQLite migration drift in packages/opencorvus/src/storage/ddl.ts using token=synthetic_test_secret_123.",
      1_000,
    )
    const heavyToolPart: Message.ToolPart = {
      id: Identifier.ascending("part"),
      sessionID: "ses_tier_test",
      messageID: "msg_placeholder",
      type: "tool",
      callID: "call_heavy_grep",
      tool: "search_code",
      state: {
        status: "completed",
        input: { pattern: "OCV2_BASELINE_DDL" },
        output: "verbose_tool_match_line_".repeat(900),
        title: "search_code",
        metadata: {},
        time: { start: 1_100, end: 1_200 },
      },
    }
    const assistant1 = makeCompletedAssistantMessage(
      "ses_tier_test",
      user1.info.id,
      "/repo",
      "Isolated incremental tables in ddl.ts and verified check:database-migrations passed.",
      1_300,
      [heavyToolPart],
    )
    const user2 = makeUserMessage(
      "ses_tier_test",
      "Correction: keep OCV2_BASELINE_DDL byte-identical and append CROSS_SESSION_MEMORY_DDL to v8.",
      2_000,
    )
    const assistant2 = makeCompletedAssistantMessage(
      "ses_tier_test",
      user2.info.id,
      "/repo",
      "Done: v8 migration registered in src/storage/migrations/index.ts; remaining work is Overlay UI wiring.",
      2_300,
    )

    const serialized = serializeTieredSessionRollout({
      sessionID: "ses_tier_test",
      sessionTitle: "Migration drift fix",
      sessionKind: "assistant",
      directory: "/repo",
      messages: [user1, assistant1, user2, assistant2],
      tokenBudget: 360,
    })

    expect(serialized.userTurnCount).toBe(2)
    expect(serialized.completedAssistantCount).toBe(2)
    expect(serialized.rendered).toContain("Correction: keep OCV2_BASELINE_DDL byte-identical")
    expect(serialized.rendered).toContain("remaining work is Overlay UI wiring")
    expect(serialized.rendered).toContain("<redacted>")
    expect(serialized.rendered).toContain("[... intermediate steps omitted ...]")
  })

  test("records noop watermark idempotently and extracts structured rollout summaries with Han/Latin FTS5 search", async () => {
    await using project = await memoryProject("rollout-phase1-fts")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const config = {
          model: `${testModelRef.providerID}/${testModelRef.modelID}`,
          experimental: { memory: { enabled: true, rollout_extraction: true, rollout_idle_ms: 1_000 } },
        } as Config.Info
        const configGetSpy = spyOn(Config, "get").mockResolvedValue(config)
        const effectiveSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(config)
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel())

        let stageOneMode: "noop" | "ready" = "noop"
        let stageOneCalls = 0
        const streamSpy = mockPreparedStream(async () => {
          stageOneCalls += 1
          if (stageOneMode === "noop") {
            return textOnlyLLMStream(JSON.stringify({ noop: true }))
          }
          return textOnlyLLMStream(
            JSON.stringify({
              noop: false,
              slug: "fts5-han-rollout-handoff",
              title: "实现跨会话 FTS5 交接摘要索引",
              outcome: "partial",
              handoffSummary: "已完成 rollout-summary.ts 抽取与 FTS5 索引，待继续完成 MemoryContextPanel.tsx 界面。",
              rolloutSummary:
                "## Tasks & Status\n- 已完成 `src/memory/rollout-summary.ts` 与 `derived-index.ts`\n\n## Open Questions & Next Steps\n- 继续在 `MemoryContextPanel.tsx` 接入搜索与展开详情",
              keywords: ["memory_rollout_fts", "跨会话接力", "MemoryContextPanel"],
              pointers: ["packages/opencorvus/src/memory/rollout-summary.ts", "bun run check:database-migrations"],
              globalPreferenceSignals: ["回复保持简洁直接，完成改动前先跑真实门禁校验"],
            }),
          )
        })

        try {
          const session = await Session.create({ kind: "assistant", title: "Quick greeting" })
          const u1 = makeUserMessage(session.id, "你好", 10_000)
          await Session.persistMessage(u1)
          await Session.persistMessage(
            makeCompletedAssistantMessage(session.id, u1.info.id, Instance.directory, "你好！请问有什么可以帮您？", 10_100),
          )

          const firstPass = await SessionRolloutMemory.extractEligibleForProject({
            projectID,
            minIdleMs: 0,
          })
          expect(firstPass).toMatchObject({ claimed: 1, noop: 1, ready: 0 })
          expect(stageOneCalls).toBe(1)

          // Second pass at the exact same message watermark claims 0 sessions.
          const repeatPass = await SessionRolloutMemory.extractEligibleForProject({
            projectID,
            minIdleMs: 0,
          })
          expect(repeatPass).toMatchObject({ claimed: 0, noop: 0, ready: 0 })
          expect(stageOneCalls).toBe(1)

          // Appending a substantive turn advances latestActivityAt past source_updated_at and extracts ready summary.
          stageOneMode = "ready"
          const u2 = makeUserMessage(session.id, "实现跨会话 FTS5 交接摘要索引并保留下一步接力指针", 20_000)
          await Session.persistMessage(u2)
          await Session.persistMessage(
            makeCompletedAssistantMessage(
              session.id,
              u2.info.id,
              Instance.directory,
              "已完成 rollout-summary.ts 与 memory_rollout_fts，下一步升级 MemoryContextPanel.tsx。",
              20_200,
            ),
          )

          const secondPass = await SessionRolloutMemory.extractEligibleForProject({
            projectID,
            minIdleMs: 0,
          })
          expect(secondPass).toMatchObject({ claimed: 1, ready: 1, hasGlobalSignals: true })
          expect(stageOneCalls).toBe(2)

          const listed = SessionRolloutMemory.list(projectID)
          expect(listed).toHaveLength(1)
          expect(listed[0]).toMatchObject({
            sessionID: session.id,
            slug: "fts5-han-rollout-handoff",
            outcome: "partial",
            citation: `rollout:${session.id}`,
            usageCount: 0,
          })

          const hanHits = SessionRolloutMemory.search(projectID, { query: "跨会话接力" })
          expect(hanHits.results.map((hit) => hit.sessionID)).toEqual([session.id])

          const symbolHits = SessionRolloutMemory.search(projectID, { query: "memory_rollout_fts" })
          expect(symbolHits.results.map((hit) => hit.sessionID)).toEqual([session.id])
        } finally {
          streamSpy.mockRestore()
          modelSpy.mockRestore()
          effectiveSpy.mockRestore()
          configGetSpy.mockRestore()
        }
      },
    })
  })

  test.each(["assistant", "root", "mission"] as const)(
    "a standby %s transfers completed work while preserving its prompt generation across turns",
    async kind => {
      await using project = await memoryProject()
      const reply = Promise.withResolvers<string>()
      const provider = startControlledStreamingProvider({ memoryReply: () => reply.promise })
      try {
        await configurePermissionProject(project.path, { providerID: "rollout-standby", modelID: "session-prompt-owner-model" }, provider.apiURL)
        await Instance.provide({ directory: project.path, fn: async () => {
          const sessionID = await reviewSession(kind)
          const input = (await Session.messages({ sessionID })).find(row => row.info.role === "user")!.info
          const owner = SessionPromptState.start(sessionID, project.path)!
          const extract = () => SessionRolloutMemory.extractEligibleForProject({ sessionID, minIdleMs: 0 })
          try {
            await SessionPromptState.enterStandby(sessionID, owner, { idle: true })
            const pending = extract()
            await waitFor(() => provider.requests.length === 1, "Expected extraction in standby", 30_000)
            SessionPromptState.leaveStandby(sessionID, owner)
            SessionPromptState.beginExecutionOccurrence(sessionID, input.id, owner)
            reply.resolve(JSON.stringify({ noop: true }))
            const superseded = await pending
            const executing = await extract()
            await SessionPromptState.enterStandby(sessionID, owner, { idle: true })
            const next = await extract()
            expect({ superseded, executing, next }).toMatchObject({
              superseded: { claimed: 1, ready: 0, noop: 0, failed: 0 },
              executing: { claimed: 0 },
              next: { claimed: 1, noop: 1 },
            })
            expect(SessionPromptState.promptOwner(sessionID)).toBe(owner)
          } finally {
            await SessionPromptState.finish(sessionID, owner, project.path)
          }
        } })
      } finally {
        reply.resolve(JSON.stringify({ noop: true }))
        await provider.server.stop(true)
      }
    },
    90_000,
  )

  test("durable extraction backoff covers new and readable rollouts before the claim limit", async () => {
    await using project = await memoryProject()
    let response = "invalid extraction"
    const provider = startControlledStreamingProvider({ memoryReply: () => response })
    try {
      await configurePermissionProject(project.path, { providerID: "rollout-backoff", modelID: "session-prompt-owner-model" }, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const waiting = await reviewSession("assistant")
          const first = await reviewSession("root")
          const refresh = await reviewSession("mission", true)
          const run = (maxClaimed: number, excludeSessionID?: string) =>
            SessionRolloutMemory.extractEligibleForProject({ projectID, maxClaimed, excludeSessionID, minIdleMs: 0 })
          const started = Date.now()
          expect(await run(2, waiting)).toMatchObject({ claimed: 2, failed: 2 })
          expect(provider.requests.map(r => r.kind)).toEqual(["memory", "memory"])
          await Database.awaitEffectIdle(10_000)
          Database.close()
          const table = MemoryRolloutSummaryTable
          const row = (id: string) => Database.use(db => db.select().from(table).where(eq(table.session_id, id)).get()!)
          expect([row(first), row(refresh)].map(r => r.extraction_status)).toEqual(["failed", "ready"])
          expect(Math.min(row(first).retry_after!, row(refresh).retry_after!)).toBeGreaterThanOrEqual(started + 300_000)
          response = JSON.stringify({ noop: true })
          expect(await run(1)).toMatchObject({ claimed: 1, noop: 1 })
          expect([row(waiting)?.extraction_status, row(first).extraction_status, row(refresh).extraction_status])
            .toEqual(["noop", "failed", "ready"])
          expect(SessionRolloutMemory.read(projectID, { sessionID: refresh })).toMatchObject({ usageCount: 3, content: "已完成交接复核" })
          Database.immediateTransaction(db => db.update(table).set({ retry_after: Date.now() }).where(eq(table.project_id, projectID)).run())
          expect(await run(2)).toMatchObject({ claimed: 2, noop: 2 })
          expect([row(first), row(refresh)].map(r => [r.extraction_status, r.retry_after])).toEqual([["noop", null], ["ready", null]])
          expect(provider.requests).toHaveLength(5)
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("cancelling active extraction releases the whole page for immediate recovery", async () => {
    await using project = await memoryProject()
    const reply = Promise.withResolvers<string>()
    const provider = startControlledStreamingProvider({ memoryReply: () => reply.promise })
    const owner = new AbortController()
    try {
      await configurePermissionProject(project.path, { providerID: "rollout-cancel", modelID: "session-prompt-owner-model" }, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          for (const kind of ["root", "mission", "assistant", "assistant"] as const) await reviewSession(kind)
          const run = (abort?: AbortSignal) => SessionRolloutMemory.extractEligibleForProject({ minIdleMs: 0, abort })
          const active = run(owner.signal)
          try {
            await waitFor(() => provider.requests.length === 2, "Expected two active extractions", 30_000)
          } finally {
            owner.abort(new Error("Stop review extraction"))
            reply.resolve(JSON.stringify({ noop: true }))
            await expect(active).rejects.toBeInstanceOf(LLMActivityAbortedError)
          }
          await Database.awaitEffectIdle(10_000)
          Database.close()
          expect(await run()).toMatchObject({ claimed: 4, noop: 4 })
          expect(provider.requests).toHaveLength(6)
        },
      })
    } finally {
      reply.resolve(JSON.stringify({ noop: true }))
      await provider.server.stop(true)
    }
  }, 90_000)

  test.each([
    ["summary", JSON.stringify({
      title: "Delayed review", slug: "late-review", outcome: "completed",
      handoffSummary: "Delayed publication", rolloutSummary: "Late results",
      globalPreferenceSignals: ["Prefer delayed responses"],
    })],
    ["noop", JSON.stringify({ noop: true })],
    ["error", "invalid extraction"],
  ] as const)("a late %s yields the existing handoff to a fresh extraction", async (_, response) => {
    await using project = await memoryProject()
    const reply = Promise.withResolvers<string>()
    let count = 0
    const provider = startControlledStreamingProvider({
      memoryReply: () => ++count === 1 ? reply.promise : JSON.stringify({ noop: true }),
    })
    try {
      await configurePermissionProject(project.path, { providerID: "rollout-expiry", modelID: "session-prompt-owner-model" }, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const sessionID = await reviewSession("assistant", true)
          const run = () => SessionRolloutMemory.extractEligibleForProject({ sessionID, minIdleMs: 0 })
          const late = run()
          try {
            await waitFor(() => provider.requests.length === 1, "Expected an in-flight extraction", 30_000)
            const table = MemoryRolloutSummaryTable
            Database.immediateTransaction(db => db.update(table).set({ lease_expires_at: Date.now() })
              .where(eq(table.session_id, sessionID)).run())
          } finally {
            reply.resolve(response)
          }
          const settled = await late
          await Database.awaitEffectIdle(10_000)
          Database.close()
          const retained = SessionRolloutMemory.read(Instance.project.id, { sessionID })
          const retry = await run()
          expect({ settled, retained, retry }).toMatchObject({
            settled: { claimed: 1, ready: 0, noop: 0, failed: 0, hasGlobalSignals: false },
            retained: { sessionID, sourceUpdatedAt: 1, usageCount: 3, content: "已完成交接复核" },
            retry: { claimed: 1, noop: 1 },
          })
          expect(provider.requests.map(r => r.kind)).toEqual(["memory", "memory"])
        },
      })
    } finally {
      reply.resolve(response)
      await provider.server.stop(true)
    }
  }, 90_000)

  test.each(["refresh", "first"])("deleting during %s extraction preserves the correct history boundary", async mode => {
    await using project = await memoryProject()
    const reply = Promise.withResolvers<string>()
    const provider = startControlledStreamingProvider({ memoryReply: () => reply.promise })
    try {
      await configurePermissionProject(project.path, { providerID: "rollout-forget", modelID: "session-prompt-owner-model" }, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const refreshing = mode === "refresh"
          const sessionID = await reviewSession("assistant", refreshing)
          const run = () => SessionRolloutMemory.extractEligibleForProject({ projectID, minIdleMs: 0 })
          const refresh = run()
          try {
            await waitFor(() => provider.requests.length === 1, "Expected a refresh request", 30_000)
            if (refreshing) {
              expect(SessionRolloutMemory.remove(projectID, sessionID)).toMatchObject({ sessionID, usageCount: 3 })
            } else {
              const receipt = await Server.App().request(`/experimental/project-memory/rollouts/${sessionID}`, {
                method: "DELETE", headers: { "x-opencorvus-directory": project.path },
              })
              expect(await receipt.json()).toEqual({ deleted: false, sessionID })
            }
          } finally {
            reply.resolve(JSON.stringify({
              title: "Current review", slug: "review", outcome: "completed",
              handoffSummary: "Review complete", rolloutSummary: "Current evidence",
            }))
            await refresh
          }
          await Database.awaitEffectIdle(10_000)
          Database.close()
          const atDeletion = Database.use(db => db.select().from(MemoryRolloutSummaryTable)
            .where(eq(MemoryRolloutSummaryTable.session_id, sessionID)).get())
          const messages = Database.use(db => db.select({ updated: MessageTable.time_updated }).from(MessageTable)
            .where(eq(MessageTable.session_id, sessionID)).all())
          const catchup = await run()
          await appendReview(sessionID)
          const continued = await run()
          expect({ atDeletion, catchup, continued }).toMatchObject({
            atDeletion: {
              extraction_status: refreshing ? "noop" : "ready",
              source_updated_at: Math.max(...messages.map(m => m.updated)),
            },
            catchup: { claimed: 0 },
            continued: { claimed: 1, ready: 1 },
          })
          expect(provider.requests.map(r => r.kind)).toEqual(["memory", "memory"])
        },
      })
    } finally {
      reply.resolve(JSON.stringify({ noop: true }))
      await provider.server.stop(true)
    }
  }, 90_000)

  test("decay keeps the last processed turn eligible only for genuinely newer evidence", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ memoryReply: () => JSON.stringify({
      title: "Handoff", slug: "review", outcome: "completed", handoffSummary: "Review done", rolloutSummary: "Evidence",
    }) })
    try {
      await configurePermissionProject(project.path, { providerID: "rollout-decay", modelID: "session-prompt-owner-model" }, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const sessionID = await reviewSession("assistant")
          const run = () => SessionRolloutMemory.extractEligibleForProject({ minIdleMs: 0 })
          expect(await run()).toMatchObject({ ready: 1 })
          const table = MemoryRolloutSummaryTable
          const source = Database.immediateTransaction(db => db.update(table)
            .set({ last_used_at: Date.now() - 40 * 86_400_000 }).where(eq(table.session_id, sessionID))
            .returning({ time: table.source_updated_at }).get()!)
          const decay = await run()
          await Database.awaitEffectIdle(10_000)
          Database.close()
          const cleared = Database.use(db => db.select().from(table).where(eq(table.session_id, sessionID)).get())
          await appendReview(sessionID)
          const next = await run()
          expect({ decay, cleared, next, requests: provider.requests.length }).toMatchObject({
            decay: { pruned: 1, claimed: 0 },
            cleared: { extraction_status: "noop", source_updated_at: source.time, usage_count: 0 },
            next: { claimed: 1, ready: 1 },
            requests: 2,
          })
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("retention prunes an indexed batch and keeps recent progress through the extraction window", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const now = Date.now()
        const day = 86_400_000
        const obsolete: string[] = []
        for (let i = 0; i < 8; i++) {
          const source = await Session.create({ kind: "assistant", title: "Archived review" })
          persistReview(source, i, now - 20 * day)
          obsolete.push(source.id)
        }
        const recent = await Session.create({ kind: "assistant", title: "Recent review" })
        persistReview(recent, 3, now - 2 * day)
        SessionRolloutMemory.remove(projectID, recent.id)
        const table = MemoryRolloutSummaryTable
        Database.immediateTransaction(db => db.update(table).set({ time_updated: now - 2 * day })
          .where(eq(table.project_id, projectID)).run())
        const live = await Session.create({ kind: "assistant", title: "Active review" })
        persistReview(live)
        const pruned = Database.immediateTransaction(db => {
          using statements = spyOn(Database.Client().$client, "prepare")
          const ids = SessionRolloutMemory.pruneStaleInTransaction(db, { projectID, now, maxUnusedDays: 1 })
          return { ids: ids.sort(), count: statements.mock.calls.length }
        })
        const remaining = Database.use(db => db.select({ id: table.session_id }).from(table).all())
        const indexed = Database.use(db => db.all<{ id: string }>(sql`SELECT session_id AS id FROM memory_rollout_fts`))
        expect({ pruned, remaining: remaining.map(r => r.id).sort(), indexed }).toEqual({
          pruned: { ids: obsolete.sort(), count: 2 }, remaining: [recent.id, live.id].sort(), indexed: [{ id: live.id }],
        })
      },
    })
  })

  test("changing the consolidation limit alone wakes and persists the new active ranking", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, { providerID: "rollout-ranking", modelID: "session-prompt-owner-model" }, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const configure = (limit: number) => Config.updateProjectPatch({
            experimental: { memory: { max_rollouts_for_consolidation: limit } },
          })
          await configure(2)
          const first = await Session.create({ kind: "assistant", title: "Earlier review" })
          const second = await Session.create({ kind: "assistant", title: "Current review" })
          persistReview(first, 1)
          persistReview(second, 5)
          const baseline = () => ProjectMemory.readForOrganization(projectID).snapshot.consolidatedRollouts.map(r => r.sessionID)
          await CrossSessionMemoryCoordinator.syncProject({ projectID })
          expect(baseline()).toEqual([second.id, first.id])
          await configure(1)
          expect((await Config.get()).experimental?.memory?.max_rollouts_for_consolidation).toBe(1)
          const wake = Database.immediateTransaction(db => ProjectMemory.requestOrganizationInTransaction(db, { projectID }))
          await CrossSessionMemoryCoordinator.syncProject({ projectID })
          await Database.awaitEffectIdle(10_000)
          Database.close()
          expect({ wake, active: baseline() }).toEqual({ wake: true, active: [second.id] })
          const request = JSON.stringify(provider.requests.at(-1)?.body)
          expect(request).toContain(`- rollout:${first.id} (prior-review)`)
          expect(request).toContain("ACTIVE SESSION ROLLOUT RANKING (1 active")
          expect(request).toContain(`rollout:${second.id} (prior-review) | outcome=completed | uses=5`)
          await CrossSessionMemoryCoordinator.syncProject({ projectID })
          expect(provider.requests.map(r => r.kind)).toEqual(["memory", "memory"])
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("a dense first rollout fits the organizer with its detailed evidence and exact pointers", async () => {
    await using project = await memoryProject()
    const fields = (width: number, label: string) =>
      Array.from({ length: 24 }, (_, index) => `${label}${index}末`.padEnd(width, "证"))
    const review = {
      title: "交接记录".padEnd(200, "文"), slug: "dense-review", outcome: "completed",
      handoffSummary: "保留原始证据".padEnd(600, "据"), rolloutSummary: "复查结果".repeat(600),
      keywords: fields(120, "关键词"), pointers: fields(300, "材料"),
    }
    let extraction = true
    const provider = startControlledStreamingProvider({
      memoryReply: () => JSON.stringify(extraction ? review : { baseRevision: 0, coveredOccurrenceIDs: [], disposition: "unchanged" }),
    })
    try {
      await configurePermissionProject(project.path, { providerID: "rollout-budget", modelID: "session-prompt-owner-model" }, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({ experimental: { memory: {
            document_token_limit: 9000, organizer_input_token_budget: 12000,
          } } })
          const projectID = Instance.project.id
          const addSession = async () => {
            const session = await Session.create({ kind: "assistant", title: "Dense review" })
            const user = makeUserMessage(session.id, "Record the verification evidence", Date.now())
            if (user.info.role === "user") delete user.info.extra
            await Session.persistMessage(user)
            await Session.persistMessage(makeCompletedAssistantMessage(session.id, user.info.id, Instance.directory, "Verified", Date.now()))
            return session.id
          }
          const sessionID = await addSession()
          const extracted = await SessionRolloutMemory.extractEligibleForProject({ projectID, minIdleMs: 0 })
          expect(extracted).toMatchObject({ ready: 1 })
          extraction = false
          const result = await CrossSessionMemoryCoordinator.syncProject({ projectID })
          expect(result.projectMemory.status).toBe("idle")
          const request = provider.requests[1]!.body as { messages: { role: string; content: string }[] }
          const section = request.messages.at(-1)!.content
          expect(section).toContain(`rollout:${sessionID}`)
          expect(section).toContain("复查结果")
          expect(section).toContain(review.keywords.at(-1)!)
          for (const pointer of review.pointers) expect(section.split(pointer)).toHaveLength(2)
          expect(Token.estimate(section)).toBeLessThanOrEqual(10_000)
          await Database.awaitEffectIdle(10_000)
          Database.close()
          const snapshot = () => ProjectMemory.readForOrganization(projectID).snapshot
          expect(snapshot().consolidatedRollouts).toMatchObject([{ sessionID }])
          await CrossSessionMemoryCoordinator.syncProject({ projectID })
          expect(provider.requests.map(r => r.kind)).toEqual(["memory", "memory"])

          extraction = true
          for (let i = 0; i < 6; i++) await addSession()
          expect(await SessionRolloutMemory.extractEligibleForProject({ projectID, minIdleMs: 0, maxClaimed: 6 }))
            .toMatchObject({ ready: 6 })
          await CrossSessionMemoryCoordinator.syncProject({ projectID })
          expect(snapshot()).toMatchObject({
            consolidatedRollouts: [{ sessionID }],
            notice: { status: "evidence_too_large", message: expect.stringContaining("session rollout index") },
          })
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test.each(["expiry", "withdrawal", "successor", "addition", "cancellation", "last note removal"])(
    "global consolidation settles against live sources and lease ownership after %s",
    async change => {
      await using project = await memoryProject()
      const response = Promise.withResolvers<string>()
      let first = true
      const addition = change === "addition"
      const emptied = change === "last note removal"
      const provider = startControlledStreamingProvider({ memoryReply: () => first ? response.promise : JSON.stringify({
        baseRevision: addition ? 1 : 0, disposition: "organized", markdown: "Current preferences",
      }) })
      try {
        await configurePermissionProject(project.path, { providerID: "global-settlement", modelID: "session-prompt-owner-model" }, provider.apiURL)
        using globalConfig = globalMemoryProvider(provider.apiURL)
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            const session = await Session.create({ kind: "assistant", title: "User preferences" })
            const note = GlobalUserMemory.addNote({ content: "Original preference", sourceSessionID: session.id })
            const run = (abort?: AbortSignal) => GlobalUserMemory.organize({ sessionID: session.id, abort })
            const table = GlobalUserMemoryTable
            const expire = () => Database.immediateTransaction(db => db.update(table)
              .set({ content: sql`json_set(${table.content}, '$.organizerLease.expiresAt', ${Date.now()})` }).run())
            const owner = new AbortController()
            const pending = run(owner.signal)
            try {
              await waitFor(() => provider.requests.length === 1, "Expected global organization", 30_000)
              if (change === "cancellation") owner.abort(new Error("Cancel preference organization"))
              if (change === "expiry") expire()
              if (change === "successor") {
                Database.immediateTransaction(db => db.update(table)
                  .set({ content: sql`json_set(${table.content}, '$.organizerLease.id', 'successor')` }).run())
              }
              if (change === "withdrawal" || emptied) expect(GlobalUserMemory.removeNote(note.id)).toBe(true)
              if (change === "withdrawal" || addition) GlobalUserMemory.addNote({ content: "New preference" })
            } finally {
              first = false
              response.resolve(JSON.stringify({ baseRevision: 0, disposition: "organized", markdown: "Original preference" }))
            }
            const receipt = {
              status: emptied ? "idle" : change === "successor" ? "organizing" : "retry_wait",
              revision: addition ? 1 : 0,
            } as const
            if (change === "cancellation") await expect(pending).rejects.toBeInstanceOf(LLMActivityAbortedError)
            else expect(await pending).toEqual(receipt)
            if (addition || change === "expiry") {
              await waitFor(() => GlobalUserMemory.read().revision === receipt.revision + 1, "Expected automatic preference recovery", 30_000)
              await Database.awaitEffectIdle(10_000)
              Database.close()
              expect(GlobalUserMemory.read()).toMatchObject({
                status: "idle", revision: receipt.revision + 1, content: "Current preferences\n", pendingChanges: 0,
              })
              return
            }
            await Database.awaitEffectIdle(10_000)
            Database.close()
            expect(GlobalUserMemory.read()).toMatchObject({
              ...receipt, pendingChanges: emptied ? 0 : 1, content: "",
            })
            if (emptied) GlobalUserMemory.addNote({ content: "New preference" })
            if (change === "successor") expire()
            expect(await run()).toEqual({ status: "idle", revision: receipt.revision + 1 })
            expect(GlobalUserMemory.read()).toMatchObject({
              status: "idle", revision: receipt.revision + 1, content: "Current preferences\n", pendingChanges: 0,
            })
          },
        })
      } finally {
        response.resolve("{}")
        await provider.server.stop(true)
      }
    },
    90_000,
  )

  test.each(["remaining handoff", "pending user input", "empty project"])(
    "retiring an in-flight project source preserves the %s across restart",
    async state => {
      await using project = await memoryProject()
      const reply = Promise.withResolvers<string>()
      let replacement: string | undefined
      const provider = startControlledStreamingProvider({ memoryReply: () => replacement ?? reply.promise })
      try {
        await configurePermissionProject(project.path, { providerID: "project-retirement", modelID: "session-prompt-owner-model" }, provider.apiURL)
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            const projectID = Instance.project.id
            const retired = await Session.create({ kind: "assistant", title: "Withdrawn handoff" })
            persistReview(retired, 10)
            const kept = await Session.create({ kind: "assistant", title: "Remaining session" })
            if (state === "remaining handoff") persistReview(kept, 3)
            if (state === "pending user input") await Session.persistMessage(makeUserMessage(kept.id, "Keep this preference", Date.now()))
            const ids = () => ProjectMemory.pending(projectID).map(entry => entry.occurrenceID)
            const coveredOccurrenceIDs = ids()
            if (state === "pending user input") expect(coveredOccurrenceIDs).toHaveLength(1)
            const run = () => CrossSessionMemoryCoordinator.syncProject({ projectID })
            const response = (markdown: string) => JSON.stringify({ baseRevision: 0, coveredOccurrenceIDs, disposition: "organized", markdown })
            const inFlight = run()
            try {
              await waitFor(() => provider.requests.length === 1, "Expected a project organizer request", 30_000)
              expect(JSON.stringify(provider.requests[0]!.body)).toContain(`rollout:${retired.id}`)
              expect(SessionRolloutMemory.remove(projectID, retired.id)?.sessionID).toBe(retired.id)
            } finally {
              reply.resolve(response(`# Outdated\n\nrollout:${retired.id}`))
            }
            const receipt = await inFlight
            await Database.awaitEffectIdle(10_000)
            Database.close()
            const status = state === "empty project" ? "idle" : "retry_wait"
            expect({ receipt: receipt.projectMemory, persisted: ProjectMemory.read(projectID), pending: ids() }).toMatchObject({
              receipt: { revision: 0, status }, persisted: { revision: 0, status, content: "" }, pending: coveredOccurrenceIDs,
            })
            if (state === "empty project") persistReview(kept, 1)
            replacement = response("# Current evidence")
            expect((await run()).projectMemory).toEqual({ status: "idle", revision: 1 })
            expect(ProjectMemory.read(projectID)).toMatchObject({ content: "# Current evidence\n", pendingCount: 0 })
          },
        })
      } finally {
        reply.resolve("{}")
        await provider.server.stop(true)
      }
    },
    90_000,
  )

  test("a new handoff during organization gets its own automatic consolidation after the current revision", async () => {
    await using project = await memoryProject()
    const first = Promise.withResolvers<string>()
    let attempt = 0
    const provider = startControlledStreamingProvider({
      memoryReply: () => ++attempt === 1 ? first.promise
        : JSON.stringify({ baseRevision: 1, coveredOccurrenceIDs: [], disposition: "unchanged" }),
    })
    try {
      await configurePermissionProject(project.path, { providerID: "project-wake", modelID: "session-prompt-owner-model" }, provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectID = Instance.project.id
          const initial = await Session.create({ kind: "assistant", title: "First review" })
          const later = await Session.create({ kind: "assistant", title: "New review" })
          persistReview(initial, 1)
          ProjectMemoryOrganizer.init()
          await waitFor(() => provider.requests.length === 1, "Expected startup organization", 30_000)
          persistReview(later, 2)
          first.resolve(JSON.stringify({ baseRevision: 0, coveredOccurrenceIDs: [], disposition: "organized", markdown: "# Initial review" }))
          await waitFor(() => ProjectMemory.read(projectID).revision === 2, "Expected automatic follow-up", 30_000)
          const snapshot = ProjectMemory.readForOrganization(projectID).snapshot
          expect(snapshot.consolidatedRollouts.map(item => item.sessionID)).toEqual([later.id, initial.id])
          expect(snapshot.markdown).toBe("# Initial review\n")
          expect(JSON.stringify(provider.requests[1]!.body)).toContain(`rollout:${later.id}`)
        },
      })
    } finally {
      first.resolve("{}")
      await provider.server.stop(true)
    }
  }, 90_000)

  test("global notes retain every pending source and show the latest hundred in stable order", () => {
    const entries = Array.from({ length: 104 }, (_, i) => ({
      id: `mem_${String(i).padStart(3, "0")}`, content: `Preference ${i}`, time_created: 1000 + Math.floor(i / 2),
    }))
    Database.immediateTransaction(db => db.insert(GlobalUserMemoryNoteTable).values(entries.toReversed()).run())
    const view = GlobalUserMemory.read()
    expect(view.pendingChanges).toBe(104)
    expect(view.notes.map(item => item.content)).toEqual(entries.slice(4).toReversed().map(item => item.content))
  })

  test("global preference selection ranks live signals before applying the source limit", async () => {
    await using project = await memoryProject()
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, { providerID: "global-selection", modelID: "session-prompt-owner-model" }, provider.apiURL)
      using globalConfig = globalMemoryProvider(provider.apiURL)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const live = await Session.create({ kind: "assistant", title: "Live preference" })
          const deleted = await Session.create({ kind: "assistant", title: "Retired preference" })
          persistReview(live, 1)
          persistReview(deleted, 200)
          Database.immediateTransaction(db => {
            const table = MemoryRolloutSummaryTable
            for (const [session, signal] of [[live, "Use short summaries"], [deleted, "Use long summaries"]] as const) {
              db.update(table).set({ global_preference_signals: [signal] }).where(eq(table.session_id, session.id)).run()
            }
            db.insert(ProtocolEventTable).values({
              id: Identifier.ascending("protocol_event"), kind: "event", type: "session.deleted",
              aggregate_type: "session", aggregate_id: deleted.id, source: "session.delete",
              seq: 1, emitted_at: Date.now(), payload: { cleanupOperationID: crypto.randomUUID() },
            }).run()
            for (let i = 0; i < 96; i++) {
              const session = Session.prepareRootNext({ kind: "assistant", directory: project.path, title: `Project only ${i}` })
              Session.persistPreparedNextInTransaction(db, session)
              persistReview(session, 2)
            }
          })
          const note = GlobalUserMemory.addNote({ content: "Show examples" })
          await Database.awaitEffectIdle(10_000)
          Database.close()
          const observed = (() => {
            using prepared = spyOn(Database.Client().$client, "prepare")
            const before = GlobalUserMemory.read()
            return { pending: before.pendingChanges, note: before.notes[0]?.id, statements: prepared.mock.calls.length }
          })()
          await GlobalUserMemory.organize({ sessionID: live.id })
          const request = provider.requests[0]!.body as { messages: { content: string }[] }
          const active = request.messages.at(-1)!.content.split("ALL CURRENTLY ACTIVE SOURCES:\n").at(-1)
          expect({ observed, active }).toEqual({
            // Global document, notes, live rollouts and one batched Project status read.
            observed: { pending: 2, note: note.id, statements: 4 },
            active: [
              `- [note:${note.id}] Explicit user global note (${note.id}): Show examples`,
              `- [rollout:${live.id}] Session rollout (prior-review): Use short summaries`,
            ].join("\n"),
          })
        },
      })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("short and long handoff searches agree on the best full match before partial matches", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const exact = await Session.create({ kind: "assistant", title: "Audit handoff handoff handoff" })
      const frequent = await Session.create({ kind: "assistant", title: "Invoice review" })
      persistReview(exact)
      persistReview(frequent, 12)
      await Database.awaitEffectIdle(30_000)
      Database.close()
      const page = (query: string, limit: number) => SessionRolloutMemory.search(exact.projectID, { query, limit })
        .results.map(hit => hit.sessionID)
      expect({
        first: page("handoff", 1), both: page("handoff", 2),
        allTerms: page("audit handoff", 1),
      }).toEqual({
        first: [frequent.id], both: [frequent.id, exact.id], allTerms: [exact.id],
      })
      using decoded = spyOn(MemoryRolloutSummaryTable.session_id, "mapFromDriverValue")
      const expanded = page("audit handoff", 2)
      expect(expanded).toEqual([exact.id, frequent.id])
      expect(decoded.mock.calls.map(([id]) => id)).toEqual(expanded)
    } })
  }, 60_000)

  test("full and partial handoff matches observe one commit when a peer updates both", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const exact = await Session.create({ kind: "assistant", title: "Audit records" })
      const partial = await Session.create({ kind: "assistant", title: "Invoices" })
      persistReview(exact, 1)
      persistReview(partial, 2)
      await Database.awaitEffectIdle(30_000)
      const search = () => SessionRolloutMemory.search(exact.projectID, { query: "audit handoff", limit: 2 })
        .results.map(hit => [hit.sessionID, hit.usageCount])
      const peer = new BunSQLite(Database.Path(), { readwrite: true })
      try {
        const column = MemoryRolloutSummaryTable.usage_count
        const decode = column.mapFromDriverValue.bind(column)
        using update = spyOn(column, "mapFromDriverValue").mockImplementationOnce(value => {
          peer.run("UPDATE memory_rollout_summary SET usage_count = usage_count + 1 WHERE session_id IN (?, ?)",
            [exact.id, partial.id])
          return decode(value)
        })
        expect([search(), Database.readSnapshot(search)]).toEqual([
          [[exact.id, 1], [partial.id, 2]],
          [[exact.id, 2], [partial.id, 3]],
        ])
      } finally {
        peer.close()
      }
    } })
  }, 60_000)

  test("reads a full page of ranked handoffs and indexed evidence in one statement", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const ids: string[] = []
        for (let i = 0; i < 12; i++) {
          const session = await Session.create({ kind: "assistant", title: `Verification ${i}` })
          persistReview(session, i)
          ids.push(session.id)
        }
        await Database.awaitEffectIdle(10_000)
        Database.close()
        const projectID = Instance.project.id
        using prepared = spyOn(Database.Client().$client, "prepare")
        const hits = SessionRolloutMemory.search(projectID, { query: "交接复核", limit: 12 }).results
        expect(hits.map(hit => hit.sessionID)).toEqual(ids.toReversed())
        expect(hits[0]).toMatchObject({
          projectID, citation: `rollout:${ids[11]}`, keywords: ["handoff"], pointers: ["evidence/11.ts"],
          usageCount: 11, matchOffset: "Review complete\n已完成".length, excerpt: expect.stringContaining("已完成交接复核"),
        })
        expect(prepared).toHaveBeenCalledTimes(1)
        const title = SessionRolloutMemory.search(projectID, { query: "Verification missing", limit: 3 }).results
        expect(title.map(({ matchField, excerpt, matchOffset }) => ({ matchField, excerpt, matchOffset })))
          .toEqual([11, 10, 9].map(index => ({ matchField: "title", excerpt: `Verification ${index}`, matchOffset: 0 })))
        expect(prepared).toHaveBeenCalledTimes(3)
      },
    })
  })

  test.each(["next_step", "next_turn", "single"] as const)(
    "a streamed root reply retains its citation through %s delivery",
    async lane => {
      await using project = await memoryProject()
      const delta = { content: "" }
      const provider = startControlledStreamingProvider({ promptDeltas: [delta] })
      const model = { providerID: "rollout-handoff", modelID: "session-prompt-owner-model" }
      try {
        await configurePermissionProject(project.path, model, provider.apiURL)
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            const source = await Session.create({ kind: "assistant", title: "Rollout source" })
            const consumer = await Session.create({ kind: "assistant", title: "Live correction" })
            const projectID = Instance.project.id
            persistReview(source)
            const first = `I checked rollout:${source.id}.`
            const second = "I also checked the latest correction."
            const enqueue = (target: "next_turn" | "next_step", text: string) => SessionInboxRunner.enqueueAndWake({
              sessionID: consumer.id, directory: project.path, lane: target, model, parts: [{ type: "text", text }],
            })
            enqueue("next_turn", "Summarize the previous review.")
            await waitFor(() => provider.promptRequests().length === 1, "First prompt did not reach the provider", 30_000)
            if (lane !== "single") enqueue(lane, "Include the later correction.")
            delta.content = first
            provider.promptRequests()[0]!.release()
            if (lane !== "single") {
              await waitFor(() => provider.promptRequests().length === 2, "Follow-up did not reach the provider", 30_000)
              delta.content = second
              provider.promptRequests()[1]!.release()
            }
            await SessionInboxRunner.waitForDrainForTest(consumer.id)
            await Database.awaitEffectIdle(10_000)
            Database.close()
            const messages = await Session.messages({ sessionID: consumer.id })
            const replies = messages.filter(message => message.info.role === "assistant")
              .flatMap(message => message.parts.flatMap(p => p.type === "text" && p.kind !== "context" ? [p.text] : []))
            expect(replies).toEqual(lane === "single" ? [first] : [first, second])
            const replay = await SessionLoop.loop({ sessionID: consumer.id, reply_to_message_id: messages[0]!.info.id })
            expect(replay.info.id).toBe(messages[1]!.info.id)
            expect(SessionRolloutMemory.read(projectID, { sessionID: source.id })).toMatchObject({
              sessionID: source.id, usageCount: 1, lastUsedAt: expect.any(Number),
            })
          },
        })
      } finally {
        for (const request of provider.requests) request.release()
        await provider.server.stop(true)
      }
    },
    90_000,
  )

  test("consolidates session rollouts into Project MEMORY.MD, tracks usage_count, prunes stale rollouts, and executes surgical forgetting", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const config = {
          model: `${testModelRef.providerID}/${testModelRef.modelID}`,
          experimental: {
            memory: {
              enabled: true,
              rollout_extraction: true,
              rollout_idle_ms: 1_000,
              max_unused_days: 30,
            },
          },
        } as Config.Info
        const configGetSpy = spyOn(Config, "get").mockResolvedValue(config)
        const effectiveSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(config)
        const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue(config)
        using globalConfig = spyOn(Config, "getGlobal").mockResolvedValue(config)
        using globalModel = spyOn(Provider, "getModelGlobal").mockResolvedValue(testModel())
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel())

        const sessionA = await Session.create({ kind: "assistant", title: "Auth token refresh" })
        const sessionB = await Session.create({ kind: "assistant", title: "SQLite v8 migration" })
        const now = Date.now()

        for (const [idx, s] of [sessionA, sessionB].entries()) {
          const u = makeUserMessage(s.id, `Execute task ${idx + 1}: ${s.title}`, now - 5_000 + idx * 1_000)
          await Session.persistMessage(u)
          await Session.persistMessage(
            makeCompletedAssistantMessage(
              s.id,
              u.info.id,
              Instance.directory,
              `Completed task ${idx + 1} with verified tests.`,
              now - 4_500 + idx * 1_000,
            ),
          )
        }

        const prefix = "## Verified Changes\n- Added `OCV2` v8 migration in `src/storage/migrations/index.ts`".padEnd(199, "文")
        const tail = "🦉 复核下一次启动"
        const organizerPrompts: string[] = []
        const streamSpy = mockPreparedStream(async (input) => {
          const agentPrompt = input.agent.prompt ?? ""
          if (agentPrompt === STAGE_ONE_SYSTEM_PROMPT) {
            const isA = input.sessionID === sessionA.id
            return textOnlyLLMStream(
              JSON.stringify({
                noop: false,
                slug: isA ? "auth-token-refresh" : "sqlite-v8-migration",
                title: isA ? "Auth token refresh retry fix" : "SQLite OCV2 v8 migration",
                outcome: isA ? "partial" : "completed",
                handoffSummary: isA
                  ? "Auth refresh mutex landed; session revocation edge case still open."
                  : "OCV2 v8 migration and FTS5 derived index verified.",
                rolloutSummary: isA
                  ? "## Tasks & Status\n- Landed refresh mutex in `src/auth/refresh.ts`\n- Next: handle 401 revocation"
                  : prefix + tail,
                keywords: isA ? ["refreshMutex", "401"] : ["OCV2", "memory_rollout_fts"],
                pointers: isA ? ["src/auth/refresh.ts"] : ["src/storage/migrations/index.ts"],
                globalPreferenceSignals: isA ? ["Always verify database migrations before committing"] : [],
              }),
            )
          }
          if (agentPrompt === GLOBAL_CONSOLIDATION_PROMPT) {
            const userText = String(input.messages[0]?.content ?? "")
            const revMatch = /^baseRevision must be (\d+)\.$/mu.exec(userText)
            const baseRevision = revMatch ? Number(revMatch[1]) : 0
            return textOnlyLLMStream(
              JSON.stringify({
                baseRevision,
                disposition: "organized",
                markdown: "## User Preferences\n- Always verify database migrations before committing.",
              }),
            )
          }

          // Project MEMORY.MD Organizer
          const batchMsg = String(input.messages[1]?.content ?? "")
          const rolloutMsg = String(input.messages[2]?.content ?? "")
          organizerPrompts.push(rolloutMsg)
          const revMatch = /^baseRevision must be (\d+)\.$/mu.exec(batchMsg)
          const covMatch = /^coveredOccurrenceIDs must be exactly (.+)\.$/mu.exec(batchMsg)
          const baseRevision = Number(revMatch![1])
          const coveredOccurrenceIDs = JSON.parse(covMatch![1]!) as string[]
          const hasRemovedA = rolloutMsg.includes(`REMOVED SESSION ROLLOUTS`) && rolloutMsg.includes(`rollout:${sessionA.id}`)
          const markdown = hasRemovedA
            ? `# Project Context\n\n## What's in Memory\n### 2026-12-17\n- \`rollout:${sessionB.id}\`: OCV2 v8 migration and FTS5 derived index verified.`
            : `# Project Context\n\n## Active Goals & Handoffs\n- Finish 401 revocation handling (\`rollout:${sessionA.id}\`).\n\n## What's in Memory\n### 2026-12-17\n- \`rollout:${sessionA.id}\`: Auth refresh mutex landed.\n- \`rollout:${sessionB.id}\`: OCV2 v8 migration verified.`
          return textOnlyLLMStream(
            JSON.stringify({
              baseRevision,
              coveredOccurrenceIDs,
              disposition: "organized",
              markdown,
            }),
          )
        })

        try {
          const sync1 = await CrossSessionMemoryCoordinator.syncProject({
            projectID,
            minIdleMs: 0,
          })
          expect(sync1.extraction).toMatchObject({ claimed: 2, ready: 2 })
          const doc1 = ProjectMemory.read(projectID)
          expect(doc1.rolloutCount).toBe(2)
          expect(doc1.content).toContain(`rollout:${sessionA.id}`)
          expect(doc1.content).toContain(`rollout:${sessionB.id}`)

          // Verify BUILTIN_TOOL_MANIFEST registers the new read actions as observation-only.
          expect(BUILTIN_TOOL_MANIFEST.memory.observationOnlyActions).toEqual(
            expect.arrayContaining(["rollout_list", "rollout_search", "rollout_read", "global_read"]),
          )

          // Active tool drill-down via MemoryTool(action="rollout_read") increments usage_count to 1.
          const consumerSession = await Session.create({ kind: "assistant", title: "Handoff consumer" })
          const toolInstance = await ToolRegistry.initialize(MemoryTool, { agentID: "assistant" })
          const context: Tool.Context = {
            sessionID: consumerSession.id,
            messageID: Identifier.ascending("message"),
            agent: "assistant",
            executionSurface: Tool.executionSurface(["memory"], []),
            abort: new AbortController().signal,
            messages: [],
            metadata: () => undefined,
          }
          const readOut = await toolInstance.execute(
            { action: "rollout_read", sessionId: `rollout:${sessionB.id}`, limit: 200 }, context,
          )
          const parsedRead = JSON.parse(readOut.output)
          expect(parsedRead.rollout).toMatchObject({
            content: prefix, offset: 0, nextOffset: 199, truncated: true,
            sessionID: sessionB.id,
            usageCount: 1,
            pointers: ["src/storage/migrations/index.ts"],
          })

          const search = await toolInstance.execute({ action: "rollout_search", query: "OCV2" }, context)
          expect(JSON.parse(search.output)).toMatchObject({
            scope: "project", authority: "historical_evidence_only", results: [{ citation: parsedRead.rollout.citation }],
          })

          // Passive citation observation from another session increments usage_count to 2.
          const cited = SessionRolloutMemory.recordPassiveCitations({
            projectID,
            consumerSessionID: consumerSession.id,
            text: `Continuing from rollout:${sessionB.id} and rollout:${sessionB.id}. ` +
              "Labels rollout:sqlite-v8-migration and rollout:auth-token-refresh.",
          })
          expect({
            cited, counts: SessionRolloutMemory.list(projectID).map(item => [item.sessionID, item.usageCount]),
          }).toEqual({ cited: [sessionB.id], counts: [[sessionB.id, 2], [sessionA.id, 0]] })
          expect(SessionRolloutMemory.read(projectID, { sessionID: "sqlite-v8-migration" })).toMatchObject({
            sessionID: sessionB.id, usageCount: 2,
          })
          expect(SessionRolloutMemory.recordPassiveCitations({
            projectID, consumerSessionID: consumerSession.id,
            text: `rollout:${sessionB.id} rollout:${sessionA.id} rollout:${sessionB.id}`,
          })).toEqual([sessionB.id, sessionA.id])
          expect(SessionRolloutMemory.recordPassiveCitations({
            projectID, consumerSessionID: sessionA.id, text: `rollout:${sessionA.id} rollout:${sessionB.id}`,
          })).toEqual([sessionB.id])

          const page = async (offset: number) => {
            const result = await toolInstance.execute({
              action: "rollout_read", sessionId: parsedRead.rollout.citation, offset, limit: 200,
            }, context)
            return JSON.parse(result.output)
          }
          const first = await page(0)
          expect(first).toMatchObject({
            scope: "project", authority: "historical_evidence_only",
            rollout: { sessionID: sessionB.id, offset: 0, content: prefix, nextOffset: 199, truncated: true },
          })
          const last = await page(first.rollout.nextOffset)
          expect(last.rollout).toMatchObject({
            offset: 199, content: tail, nextOffset: null, usageCount: 6, totalChars: prefix.length + tail.length,
          })
          expect(first.rollout.content + last.rollout.content).toBe(prefix + tail)

          // Surgical forgetting: removing sessionA rollout produces REMOVED diff and updates MEMORY.MD.
          const removed = SessionRolloutMemory.remove(projectID, sessionA.id)
          expect(removed?.sessionID).toBe(sessionA.id)
          const preForget = ProjectMemory.readForOrganization(projectID)
          expect(preForget.rolloutDiff.removed.map((r) => r.sessionID)).toEqual([sessionA.id])

          const sync2 = await CrossSessionMemoryCoordinator.syncProject({
            projectID,
            minIdleMs: 0,
          })
          expect(sync2.projectMemory.status).toBe("idle")
          expect(organizerPrompts.at(-1)).toContain("REMOVED SESSION ROLLOUTS")
          const doc2 = ProjectMemory.read(projectID)
          expect(doc2.rolloutCount).toBe(1)
          expect(doc2.content).toBe(
            `# Project Context\n\n## What's in Memory\n### 2026-12-17\n- \`rollout:${sessionB.id}\`: OCV2 v8 migration and FTS5 derived index verified.\n`,
          )

          // Retention decay: aging sessionB's last_used_at beyond 30 days prunes it cleanly.
          const fortyDaysAgo = Date.now() - 40 * 86_400_000
          Database.immediateTransaction((db) => {
            db.update(MemoryRolloutSummaryTable)
              .set({ last_used_at: fortyDaysAgo, time_updated: fortyDaysAgo })
              .where(eq(MemoryRolloutSummaryTable.session_id, sessionB.id))
              .run()
          })
          const pruned = Database.immediateTransaction((db) =>
            SessionRolloutMemory.pruneStaleInTransaction(db, { projectID, maxUnusedDays: 30 }),
          )
          expect(pruned).toEqual([sessionB.id])
          expect(await page(0)).toEqual({
            error: `Session rollout summary ${parsedRead.rollout.citation} not found in this Project`,
          })
        } finally {
          streamSpy.mockRestore()
          modelSpy.mockRestore()
          baseSpy.mockRestore()
          effectiveSpy.mockRestore()
          configGetSpy.mockRestore()
        }
      },
    })
  })

  test("handoff discovery, evidence reads and forgetting decode only their own projections", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Prior review" })
      const { projectID, id: sessionID } = session
      persistReview(session)
      await Database.awaitEffectIdle(30_000)
      Database.close()
      const table = MemoryRolloutSummaryTable
      using handoffs = spyOn(table.handoff_summary, "mapFromDriverValue")
      using bodies = spyOn(table.rollout_summary, "mapFromDriverValue")
      using preferences = spyOn(table.global_preference_signals, "mapFromDriverValue")
      const counts = () => [handoffs.mock.calls.length, bodies.mock.calls.length, preferences.mock.calls.length]
      const identity = { sessionID, citation: `rollout:${sessionID}`, handoffSummary: "Review complete" }
      expect(SessionRolloutMemory.list(projectID)).toMatchObject([{ ...identity, usageCount: 0 }])
      const listed = counts()
      expect(SessionRolloutMemory.search(projectID, { query: "handoff" }).results).toMatchObject([identity])
      expect(SessionRolloutMemory.read(projectID, { sessionID, recordUsage: true })).toMatchObject({
        ...identity, usageCount: 1, content: "已完成交接复核",
      })
      expect(Database.readSnapshot(db => SessionRolloutMemory.selectForConsolidationInTransaction(db, { projectID })))
        .toMatchObject([{ sessionID, usageCount: 1, rolloutSummary: "已完成交接复核" }])
      const detailed = counts()
      expect(SessionRolloutMemory.remove(projectID, sessionID)).toMatchObject({ ...identity, usageCount: 1 })
      expect([listed, detailed, counts()]).toEqual([[1, 0, 0], [4, 3, 0], [5, 3, 0]])
    } })
  }, 60_000)

  test("memory policy discovery reads one visible handoff identity until a local note supplies context", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const prior = await Session.create({ kind: "assistant", title: "Audit" })
      const current = await Session.create({ kind: "assistant", title: "Continue the audit" })
      const projectID = Instance.project.id
      const section = () => MemoryInjection.systemPromptSection({
        projectID, sessionID: current.id, memoryToolAvailable: true,
      })
      expect(await section()).toBeNull()
      persistReview(prior)
      await Database.awaitEffectIdle(30_000)
      Database.close()
      using ids = spyOn(MemoryRolloutSummaryTable.session_id, "mapFromDriverValue")
      using texts = spyOn(MemoryRolloutSummaryTable.rollout_summary, "mapFromDriverValue")
      const handoff = await section()
      expect(handoff).toContain("rollout_read")
      Memory.writeFile({ projectId: projectID, source: "agent", title: "Audit", kind: "note", content: "Use cents." })
      expect(await section()).toBe(handoff)
      expect([...ids.mock.calls, ...texts.mock.calls].map(([value]) => value)).toEqual([prior.id])
    } })
  }, 60_000)

  test("a project with global memory disabled sees the local edit on its own turn", async () => {
    await using local = await memoryProject()
    await using peer = await memoryProject()
    const model = { providerID: "global-observation", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true, memoryReply: () =>
      JSON.stringify({ baseRevision: 0, disposition: "organized", markdown: "## User Preferences\nList open questions first." }) })
    try {
      for (const project of [local, peer]) await configurePermissionProject(project.path, model, provider.apiURL)
      const submit = async (id: string, text: string) => {
        const messageID = Identifier.ascending("message")
        await SessionHarnessDriver.open(id).submit({ type: "user_turn", agent: "coding", model, messageID, text, wait: true })
        await SessionPrompt.release(id, local.path)
        return messageID
      }
      using globalConfig = globalMemoryProvider(provider.apiURL)
      const initial = await Instance.provide({ directory: local.path, fn: async () => {
        await Config.updateProjectPatch({ experimental: { memory: { enabled: true, global_enabled: false } } })
        const session = await Session.create({ kind: "assistant", title: "Local preferences only" })
        return { id: session.id, first: await submit(session.id, "Review shipping.") }
      } })
      await Instance.provide({ directory: peer.path, fn: async () => {
        const session = await Session.create({ kind: "assistant" })
        const observe = () => SessionRuntimeContext.projectMemoryUpdate(session.id, Instance.project.id, [])
        const baseline = observe()
        if (baseline.kind !== "baseline") throw new Error("Expected the peer's initial memory baseline")
        Database.immediateTransaction(baseline.commit)
        GlobalUserMemory.addNote({ content: "List open questions first.", sourceSessionID: session.id })
        expect(await GlobalUserMemory.organize({ sessionID: session.id })).toMatchObject({ revision: 1 })
        expect(observe().kind).toBe("project_memory")
      } })
      await Instance.provide({ directory: local.path, fn: async () => {
        const second = await submit(initial.id, "Review billing.")
        Memory.writeFile({ projectId: Instance.project.id, source: "agent", title: "Billing", kind: "note", content: "Review invoice totals." })
        const third = await submit(initial.id, "Check invoice totals.")
        await Database.awaitEffectIdle(30_000)
        Database.close()
        const history = await Session.messages({ sessionID: initial.id })
        expect(history.filter(row => row.info.role === "user").map(row => row.info.id)).toEqual([initial.first, second, third])
        expect(history.flatMap(row => row.parts.flatMap(part =>
          part.type === "text" && SessionRuntimeContext.readMetadata(part.metadata)?.kind === "project_memory"
            ? [row.info.id] : []))).toEqual([third])
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 120_000)

  test("global memory policy changes apply to both the hot and reopened admitted prefix", async () => {
    await using project = await memoryProject()
    const model = { providerID: "global-window", modelID: "session-prompt-owner-model" }
    const markdown = "## User Preferences\n" + Array.from({ length: 18 }, (_, i) =>
      `- For review ${i + 1}, list open questions before implementation notes.`).join("\n")
    const provider = startControlledStreamingProvider({ memoryReply: () =>
      JSON.stringify({ baseRevision: 0, disposition: "organized", markdown }) })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      using globalConfig = globalMemoryProvider(provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { id: sessionID } = await Session.create({ kind: "assistant", title: "Memory policy change" })
        GlobalUserMemory.addNote({ content: "List open questions first.", sourceSessionID: sessionID })
        expect(await GlobalUserMemory.organize({ sessionID })).toMatchObject({ revision: 1 })
        const read = (enabled: boolean, limit = 1500) => SessionLoop.TestHooks.projectMemoryContext({
          projectID: Instance.project.id, sessionID, memoryToolAvailable: true,
          config: Config.Info.parse({ experimental: { memory: { global_enabled: enabled, global_token_limit: limit } } }),
        })
        const initial = await read(true)
        expect(initial.text).toContain(markdown)
        SystemPrompt.recordActivePrefix(sessionID, { ...model, system0: initial.text, tools: {} }, initial.source)
        const inspect = async () => [
          (await read(false)).text,
          (await read(true, 100)).text,
          (await read(true)).text,
        ]
        const hot = await inspect()
        await Database.awaitEffectIdle(30_000)
        MemoryInjection.clearSession(sessionID)
        Database.close()
        const reopened = await inspect()
        const expected = ["", expect.stringContaining("global budget 100"), initial.text]
        expect([hot, reopened]).toEqual([expected, expected])
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("shares Global USER_MEMORY.MD across projects while keeping Project MEMORY.MD and rollouts strictly project-isolated", async () => {
    await using projectA = await memoryProject("dual-scope-project-a")
    await using projectB = await memoryProject("dual-scope-project-b")

    const config = {
      model: `${testModelRef.providerID}/${testModelRef.modelID}`,
      experimental: {
        memory: {
          enabled: true,
          global_enabled: true,
          global_token_limit: 1_500,
          auto_inject: true,
          rollout_extraction: true,
          rollout_idle_ms: 1_000,
        },
      },
    } as Config.Info
    const configGetSpy = spyOn(Config, "get").mockResolvedValue(config)
    const effectiveSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(config)
    const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue(config)
    using globalConfig = spyOn(Config, "getGlobal").mockResolvedValue(config)
    using globalModel = spyOn(Provider, "getModelGlobal").mockResolvedValue(testModel())
    const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel())

    const streamSpy = mockPreparedStream(async (input) => {
      const agentPrompt = input.agent.prompt ?? ""
      if (agentPrompt === STAGE_ONE_SYSTEM_PROMPT) {
        return textOnlyLLMStream(
          JSON.stringify({
            noop: false,
            slug: "project-a-payment-webhook",
            title: "Implement Project A Stripe webhook verifier",
            outcome: "completed",
            handoffSummary: "Project A webhook signature verifier completed in src/billing/webhook.ts.",
            rolloutSummary: "## Verified Changes\n- Added `verifyWebhook` in `src/billing/webhook.ts`",
            keywords: ["verifyWebhook"],
            pointers: ["src/billing/webhook.ts"],
            globalPreferenceSignals: ["Respond in concise Chinese and run typecheck before committing"],
          }),
        )
      }
      if (agentPrompt === GLOBAL_CONSOLIDATION_PROMPT) {
        const userText = String(input.messages[0]?.content ?? "")
        const revMatch = /^baseRevision must be (\d+)\.$/mu.exec(userText)
        const baseRevision = revMatch ? Number(revMatch[1]) : 0
        return textOnlyLLMStream(
          JSON.stringify({
            baseRevision,
            disposition: "organized",
            markdown:
              "## User Preferences\n- Respond in concise Chinese.\n- Run typecheck and real verification gates before committing.",
          }),
        )
      }
      const batchMsg = String(input.messages[1]?.content ?? "")
      const revMatch = /^baseRevision must be (\d+)\.$/mu.exec(batchMsg)
      const covMatch = /^coveredOccurrenceIDs must be exactly (.+)\.$/mu.exec(batchMsg)
      return textOnlyLLMStream(
        JSON.stringify({
          baseRevision: Number(revMatch![1]),
          coveredOccurrenceIDs: JSON.parse(covMatch![1]!),
          disposition: "organized",
          markdown: "# Project A Memory\n\n- Billing webhook verifier lives in `src/billing/webhook.ts`.",
        }),
      )
    })

    try {
      let projectASessionID = ""
      await Instance.provide({
        directory: projectA.path,
        fn: async () => {
          const s = await Session.create({ kind: "assistant", title: "Project A billing" })
          projectASessionID = s.id
          const u = makeUserMessage(s.id, "Implement webhook signature verifier; please reply concisely in Chinese.", 30_000)
          await Session.persistMessage(u)
          await Session.persistMessage(
            makeCompletedAssistantMessage(s.id, u.info.id, Instance.directory, "已完成 webhook 验签实现。", 30_200),
          )
          GlobalUserMemory.addNote({
            content: "Prefer root-cause fixes without fallback layers.",
            sourceProjectID: Instance.project.id,
            sourceSessionID: s.id,
          })
          await CrossSessionMemoryCoordinator.syncProject({ minIdleMs: 0 })
          expect(SessionRolloutMemory.list(Instance.project.id).map((r) => r.sessionID)).toEqual([projectASessionID])
        },
      })

      await Instance.provide({
        directory: projectB.path,
        fn: async () => {
          const projectBID = Instance.project.id
          const sessionB = await Session.create({ kind: "assistant", title: "Project B fresh start" })

          // Project B has zero project rollouts and empty Project MEMORY.MD, preserving strict multi-project isolation.
          expect(SessionRolloutMemory.list(projectBID)).toEqual([])
          expect(SessionRolloutMemory.read(projectBID, { sessionID: projectASessionID })).toBeNull()
          expect(ProjectMemory.read(projectBID)).toMatchObject({
            content: "",
            revision: 0,
            rolloutCount: 0,
          })

          // Meanwhile Global USER_MEMORY.MD is available and injected into Project B's prompt prefix.
          const globalRead = GlobalUserMemory.read()
          expect(globalRead.revision).toBeGreaterThan(0)
          expect(globalRead.notes).toHaveLength(1)
          expect(globalRead.content).toContain("## User Preferences")

          const promptSection = await MemoryInjection.systemPromptSection({
            projectID: projectBID,
            sessionID: sessionB.id,
            memoryToolAvailable: true,
            config,
          })
          expect(promptSection).toContain("## Global USER_MEMORY.MD")
          expect(promptSection).toContain("Respond in concise Chinese.")
        },
      })
    } finally {
      streamSpy.mockRestore()
      modelSpy.mockRestore()
      baseSpy.mockRestore()
      effectiveSpy.mockRestore()
      configGetSpy.mockRestore()
    }
  })

  test("triggers immediate background sibling catch-up on new root session creation and serves HTTP endpoints", async () => {
    await using project = await memoryProject("near-real-time-handoff-routes")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        const config = {
          model: `${testModelRef.providerID}/${testModelRef.modelID}`,
          experimental: {
            memory: {
              enabled: true,
              rollout_extraction: true,
              rollout_idle_ms: 60_000,
            },
          },
        } as Config.Info
        const configGetSpy = spyOn(Config, "get").mockResolvedValue(config)
        const effectiveSpy = spyOn(EffectiveConfig, "effective").mockResolvedValue(config)
        const baseSpy = spyOn(EffectiveConfig, "base").mockResolvedValue(config)
        using globalConfig = spyOn(Config, "getGlobal").mockResolvedValue(config)
        using globalModel = spyOn(Provider, "getModelGlobal").mockResolvedValue(testModel())
        const modelSpy = spyOn(Provider, "getModel").mockResolvedValue(testModel())

        const streamSpy = mockPreparedStream(async (input) => {
          const agentPrompt = input.agent.prompt ?? ""
          if (agentPrompt === STAGE_ONE_SYSTEM_PROMPT) {
            return textOnlyLLMStream(
              JSON.stringify({
                noop: false,
                slug: "immediate-sibling-handoff",
                title: "Near-real-time sibling handoff",
                outcome: "partial",
                handoffSummary: "Step 1 complete; resume step 2 in next session.",
                rolloutSummary: "## Open Questions & Next Steps\n- Resume step 2 in `src/coordinator.ts`",
                keywords: ["siblingHandoff"],
                pointers: ["src/coordinator.ts"],
                globalPreferenceSignals: [],
              }),
            )
          }
          if (agentPrompt === GLOBAL_CONSOLIDATION_PROMPT) {
            return textOnlyLLMStream(JSON.stringify({ baseRevision: 0, disposition: "unchanged" }))
          }
          const batchMsg = String(input.messages[1]?.content ?? "")
          const revMatch = /^baseRevision must be (\d+)\.$/mu.exec(batchMsg)
          const covMatch = /^coveredOccurrenceIDs must be exactly (.+)\.$/mu.exec(batchMsg)
          return textOnlyLLMStream(
            JSON.stringify({
              baseRevision: Number(revMatch![1]),
              coveredOccurrenceIDs: JSON.parse(covMatch![1]!),
              disposition: "organized",
              markdown: "# Handoff Router\n\n- Resume step 2 via `src/coordinator.ts`.",
            }),
          )
        })

        try {
          // Session 1 finishes just 100ms ago (well inside the 60s idle debounce window).
          const session1 = await Session.create({ kind: "assistant", title: "Session 1" })
          const now = Date.now()
          const u1 = makeUserMessage(session1.id, "Start two-step refactor", now - 200)
          await Session.persistMessage(u1)
          await Session.persistMessage(
            makeCompletedAssistantMessage(session1.id, u1.info.id, Instance.directory, "Finished step 1.", now - 100),
          )

          CrossSessionMemoryCoordinator.init()

          // Opening Session 2 immediately triggers sibling catch-up with minIdleMs = 0!
          await Session.create({ kind: "assistant", title: "Session 2 continuation" })
          await waitFor(
            () => SessionRolloutMemory.list(projectID).some((r) => r.sessionID === session1.id),
            "Expected Session 2 creation to catch up Session 1 rollout summary immediately",
          )
          await waitFor(
            () => ProjectMemory.read(projectID).content.includes("Handoff Router"),
            "Expected Project MEMORY.MD to consolidate Session 1 rollout",
          )

          // Verify HTTP routes for project rollouts and global user memory.
          Server.resetProjectRoutesAppForTest()
          const app = Server.App()
          const headers = { "x-opencorvus-directory": project.path }

          const listRes = await app.request("/experimental/project-memory/rollouts?query=siblingHandoff", { headers })
          expect(listRes.status).toBe(200)
          const listJson = (await listRes.json()) as { items: Array<{ sessionID: string; slug: string }> }
          expect(listJson.items.map((i) => i.sessionID)).toEqual([session1.id])

          const detailRes = await app.request(`/experimental/project-memory/rollouts/${session1.id}`, { headers })
          expect(detailRes.status).toBe(200)
          const detailJson = (await detailRes.json()) as { sessionID: string; content: string; pointers: string[] }
          expect(detailJson).toMatchObject({
            sessionID: session1.id,
            pointers: ["src/coordinator.ts"],
          })
          expect(detailJson.content).toContain("Resume step 2")

          const noteRes = await app.request("/global/user-memory/notes", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ content: "Always run check:database-migrations after schema edits." }),
          })
          expect(noteRes.status).toBe(200)
          const noteJson = (await noteRes.json()) as {
            note: { id: string; content: string }
            document: { notes: Array<{ id: string }> }
          }
          expect(noteJson.document.notes.map((n) => n.id)).toEqual([noteJson.note.id])
        } finally {
          streamSpy.mockRestore()
          modelSpy.mockRestore()
          baseSpy.mockRestore()
          effectiveSpy.mockRestore()
          configGetSpy.mockRestore()
        }
      },
    })
  })

  test("upgrades an OCV2 v7 database in place while preserving project, session, and memory rows", async () => {
    await using tempDir = await memoryDirectory()
    const dbPath = path.join(tempDir.path, "ocv2-v7-upgrade.db")

    // Build an authentic OCV2 v7 WAL database by replaying migrations 1..7.
    const raw = new BunSQLite(dbPath, { create: true })
    try {
      raw.exec("PRAGMA journal_mode = WAL")
      raw.exec("PRAGMA foreign_keys = ON")
      for (const migration of DATABASE_MIGRATIONS.filter((m) => m.version <= 7)) {
        if (migration.ddl) raw.exec(migration.ddl)
        if (migration.sql) raw.exec(migration.sql)
        migration.migrate?.(raw, { databasePath: dbPath })
      }
      reconcileDerivedIndexesInTransaction(raw)
      raw.exec(`PRAGMA application_id = ${DATABASE_APPLICATION_ID}`)
      raw.exec("PRAGMA user_version = 7")

      raw
        .query(
          "INSERT INTO project (id, worktree, name, sandboxes, generation, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "proj_v7_1",
          "/workspace/v7",
          "Legacy V7 Project",
          "[]",
          "00000000-0000-4000-8000-000000000007",
          1_000,
          1_000,
        )
      raw
        .query(
          "INSERT INTO session (id, project_id, slug, directory, title, version, kind, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run("ses_v7_1", "proj_v7_1", "legacy-session", "/workspace/v7", "Legacy V7 Session", "1", "assistant", 1_100, 1_200)
      raw
        .query(
          "INSERT INTO memory_file (id, project_id, title, source, kind, importance, confidence, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run("mem_v7_1", "proj_v7_1", "Preserved Note", "user", "note", 80, 90, 1_300, 1_300)
    } finally {
      raw.close()
    }

    const upgraded = new BunSQLite(dbPath)
    try {
      upgraded.exec("PRAGMA foreign_keys = ON")
      const receipt = migrateSchema({
        sqlite: upgraded,
        databasePath: dbPath,
        migrations: DATABASE_MIGRATIONS,
        currentDDL: SCHEMA_DDL,
        applicationId: DATABASE_APPLICATION_ID,
        reconcileDerivedIndexes: reconcileDerivedIndexesInTransaction,
        validate: () => undefined,
      })
      const currentVersion = DATABASE_MIGRATIONS.at(-1)!.version
      expect(receipt).toMatchObject({
        action: "migrated",
        from: 7,
        to: currentVersion,
      })

      const userVersion = upgraded.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version
      expect(userVersion).toBe(currentVersion)

      const preservedNote = upgraded
        .query<{ id: string; title: string }, [string]>("SELECT id, title FROM memory_file WHERE id = ?")
        .get("mem_v7_1")
      expect(preservedNote).toEqual({ id: "mem_v7_1", title: "Preserved Note" })

      const newTables = upgraded
        .query<{ name: string }, []>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('memory_rollout_summary', 'global_user_memory', 'global_user_memory_note') ORDER BY name ASC",
        )
        .all()
        .map((row) => row.name)
      expect(newTables).toEqual(["global_user_memory", "global_user_memory_note", "memory_rollout_summary"])
    } finally {
      upgraded.close()
    }
  })
})

test("bounded rollout extraction retains the human anchor and indexes safe slug evidence", async () => {
  await using project = await memoryProject()
  const provider = startControlledStreamingProvider({ memoryReply: () => JSON.stringify({
    slug: "handover password=ExamplePlaceholder", title: "Complete", outcome: "completed",
    handoffSummary: "Verify the report", rolloutSummary: "Report delivered",
  }) })
  try {
    await configurePermissionProject(project.path, { providerID: "anchor", modelID: "session-prompt-owner-model" }, provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const projectID = Instance.project.id
      const session = await Session.create({ kind: "assistant" })
      const start = Date.now() - 50000
      const user = makeUserMessage(session.id, "Inspect the original report", start)
      await Session.persistMessage(user)
      Database.immediateTransaction(db => {
        for (let i = 1; i < 320; i++) {
          const time = start + i * 100
          const { id, sessionID, ...data } = makeCompletedAssistantMessage(session.id, user.info.id, project.path, "step", time).info
          db.insert(MessageTable).values({ id, session_id: sessionID, data, time_created: time, time_updated: time }).run()
        }
      })
      await Session.persistMessage(makeCompletedAssistantMessage(session.id, user.info.id, project.path, "Delivered report", start + 32000))
      expect(await SessionRolloutMemory.extractEligibleForProject({ projectID, sessionID: session.id, minIdleMs: 0 }))
        .toMatchObject({ ready: 1 })
      const request = JSON.stringify(provider.requests[0]!.body)
      expect(request).toContain("Inspect the original report")
      expect(request).toContain("intermediate steps omitted")
      expect(request).toContain("Delivered report")
      expect(SessionRolloutMemory.search(projectID, { query: "handover" }).results)
        .toMatchObject([{ matchField: "slug", matchOffset: 0, excerpt: "handover-password-redacted" }])
    } })
  } finally {
    await provider.server.stop(true)
    await resetMemoryDatabase()
  }
}, 60000)

test("global consolidation covers only admitted sources and drains both additions and removals", async () => {
  await using project = await memoryProject()
  const provider = startControlledStreamingProvider({ autoRelease: true })
  try {
    await configurePermissionProject(project.path, { providerID: "batch", modelID: "session-prompt-owner-model" }, provider.apiURL)
    using globalConfig = globalMemoryProvider(provider.apiURL)
    await Instance.provide({ directory: project.path, fn: async () => {
      const sessionID = (await Session.create({ kind: "assistant" })).id
      const ids = Array.from({ length: 130 }, (_, index) =>
        GlobalUserMemory.addNote({ content: "Preference number " + index, sourceSessionID: sessionID }).id)
      const organize = async (revision: number) => {
        expect(await GlobalUserMemory.organize({ sessionID })).toMatchObject({ status: "retry_wait", revision })
        await waitFor(() => GlobalUserMemory.read().pendingChanges === 0, "global coverage did not drain", 30000)
        expect(GlobalUserMemory.read()).toMatchObject({ revision: revision + 1, status: "idle" })
      }
      await organize(1)
      expect(Database.use(db => readStoredEnvelope(db)!.consolidatedSources.length)).toBe(ids.length)
      for (const id of ids) GlobalUserMemory.removeNote(id)
      await organize(3)
      expect(provider.requests.map(request => JSON.stringify(request.body).includes("REMOVED SOURCES (purge")))
        .toEqual([false, false, true, true])
    } })
  } finally {
    await provider.server.stop(true)
    await resetMemoryDatabase()
  }
}, 90000)
