import { afterEach, expect, test } from "bun:test"
import { Database, eq } from "@/storage/db"
import { SessionTable } from "@/session/session.sql"
import { Truncate } from "@/tool/truncation"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MemoryTool } from "@/tool/memory"
import { Tool } from "@/tool/tool"
import { ConversationHistory } from "@/memory/conversation-history"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function toolContext(sessionID: string, projectID: string): Tool.Context {
  return {
    sessionID,
    messageID: Identifier.ascending("message"),
    callID: `call-${Identifier.ascending("part")}`,
    agent: "chat",
    messages: [],
    abort: new AbortController().signal,
    executionSurface: Tool.executionSurface([MemoryTool.id], []),
    extra: { projectID },
    metadata() {},
  }
}

async function persistUserTurn(input: {
  sessionID: string
  text: string
  author?: string
  created: number
  extraParts?: Array<Omit<Message.TextPart, "id" | "sessionID" | "messageID">>
}) {
  const messageID = Identifier.ascending("message")
  const partID = Identifier.ascending("part")
  const parts: Message.Part[] = [
    {
      id: partID,
      sessionID: input.sessionID,
      messageID,
      type: "text",
      text: input.text,
    },
    ...(input.extraParts ?? []).map((extra) => ({
      ...extra,
      id: Identifier.ascending("part"),
      sessionID: input.sessionID,
      messageID,
    })),
  ]
  const persisted = await Session.persistMessage({
    info: {
      id: messageID,
      sessionID: input.sessionID,
      role: "user",
      author: input.author ?? "user",
      agent: "chat",
      model: { providerID: "test", modelID: "mock" },
      time: { created: input.created },
    },
    parts,
  })
  return { messageID: persisted.info.id, partID }
}

async function persistAssistantTurn(input: {
  sessionID: string
  parentID: string
  text: string
  created: number
  completed?: number
  summary?: boolean
  author?: string
  toolNames?: string[]
}) {
  const messageID = Identifier.ascending("message")
  const parts: Message.Part[] = [
    ...(input.text
      ? [
          {
            id: Identifier.ascending("part"),
            sessionID: input.sessionID,
            messageID,
            type: "text" as const,
            text: input.text,
          },
        ]
      : []),
    ...(input.toolNames ?? []).map((toolName, index) => ({
      id: Identifier.ascending("part"),
      sessionID: input.sessionID,
      messageID,
      type: "tool" as const,
      callID: `call-${messageID}-${index}`,
      tool: toolName,
      state: {
        status: "completed" as const,
        input: {},
        output: "ok",
        title: toolName,
        metadata: {},
        time: { start: input.created, end: input.completed ?? input.created + 1 },
      },
    })),
  ]
  const persisted = await Session.persistMessage({
    info: {
      id: messageID,
      sessionID: input.sessionID,
      role: "assistant",
      author: input.author ?? "chat",
      agent: input.author === "compaction" ? "compaction" : "chat",
      parentID: input.parentID,
      summary: input.summary,
      finish: "stop",
      modelID: "mock",
      providerID: "test",
      path: { cwd: Instance.directory, root: Instance.worktree },
      cost: 0,
      tokens: { input: 10, output: 10, reasoning: 0, total: 20, cache: { read: 0, write: 0 } },
      time: { created: input.created, completed: input.completed ?? input.created + 1 },
    },
    parts,
  })
  return persisted.info.id
}

test("memory history_search and history_context retrieve Chinese/English user inputs, redacted excerpts, and surrounding turns", async () => {
  await using projectA = await memoryProject("history-search-a")
  await using projectB = await memoryProject("history-search-b")

  let otherSessionID = ""
  let otherMessageID = ""
  await Instance.provide({
    directory: projectB.path,
    fn: async () => {
      const otherSession = await Session.create({ kind: "assistant", title: "Project B Session" })
      otherSessionID = otherSession.id
      const turn = await persistUserTurn({
        sessionID: otherSession.id,
        text: "在另一个项目讨论北仓对账规则和SQLite架构",
        created: 1000,
      })
      otherMessageID = turn.messageID
    },
  })

  await Instance.provide({
    directory: projectA.path,
    fn: async () => {
      const prior = await Session.create({ kind: "assistant", title: "北仓对账与回放设计" })
      const first = await persistUserTurn({
        sessionID: prior.id,
        text: "先核对去年的历史账单明细。",
        created: 2000,
      })
      const firstReply = await persistAssistantTurn({
        sessionID: prior.id,
        parentID: first.messageID,
        text: "已整理好去年的账单结构，接下来请确认核销规则。",
        created: 2005,
      })
      const target = await persistUserTurn({
        sessionID: prior.id,
        text: "务必保留北仓对账零元行和PDF原件，注意 token=secret-tok-99887766 不要写入日志。用户回查词：独有系统附件标记。",
        created: 2010,
        extraParts: [
          {
            type: "text",
            kind: "context",
            source: "system",
            text: "Host-provided file context with keyword 独有系统附件标记",
          },
        ],
      })
      // Add an internal compaction summary message right after target — context reader must skip it
      await persistAssistantTurn({
        sessionID: prior.id,
        parentID: target.messageID,
        text: "Compaction checkpoint summary",
        author: "compaction",
        summary: true,
        created: 2012,
      })
      const targetReply = await persistAssistantTurn({
        sessionID: prior.id,
        parentID: target.messageID,
        text: "收到，已锁定零元行保留策略，并通过脚本校验 PDF 原件，access_token=abc123456789 已脱敏。",
        toolNames: ["read", "edit"],
        created: 2015,
      })
      const followup = await persistUserTurn({
        sessionID: prior.id,
        text: "很好，继续补齐回归测试。",
        created: 2020,
      })
      await persistAssistantTurn({
        sessionID: prior.id,
        parentID: followup.messageID,
        text: "回归测试全部通过。",
        created: 2025,
      })

      // Non-eligible sessions & authors in Project A
      const sysSession = await Session.create({ kind: "system", title: "System Helper" })
      await persistUserTurn({
        sessionID: sysSession.id,
        text: "系统内部提及北仓对账零元行",
        created: 2030,
      })
      await persistUserTurn({
        sessionID: prior.id,
        author: "orchestrator",
        text: "调度器内部派发北仓对账零元行",
        created: 2035,
      })

      const active = await Session.create({ kind: "assistant", title: "当前新会话" })
      const tool = await MemoryTool.init()
      const ctx = toolContext(active.id, Instance.project.id)

      const searchRaw = await tool.execute(
        { action: "history_search", query: "北仓对账 PDF", contextWindow: 1 },
        ctx,
      )
      const searchPayload = JSON.parse(searchRaw.output) as ConversationHistory.SearchResponse
      expect(searchPayload.authority).toBe("historical_evidence_only")
      expect(searchPayload.results.map((item) => item.messageID)).toEqual([target.messageID])

      const hit = searchPayload.results[0]!
      expect(hit.sessionID).toBe(prior.id)
      expect(hit.sessionTitle).toBe("北仓对账与回放设计")
      expect(hit.excerpt).toContain("北仓对账零元行和PDF原件")
      expect(hit.excerpt).toContain("<redacted>")
      expect(hit.citation).toBe(`history:${prior.id}/${target.messageID}`)
      expect(hit.context.before.map((msg) => msg.messageID)).toEqual([firstReply])
      expect(hit.context.after.map((msg) => msg.messageID)).toEqual([targetReply])
      expect(hit.context.after[0]!.toolNames).toEqual(["read", "edit"])
      expect(hit.context.after[0]!.text).toContain("<redacted>")

      // The same words in user text and host context retain the real user Part identity.
      const hostContextSearch = JSON.parse(
        (await tool.execute({ action: "history_search", query: "独有系统附件标记" }, ctx)).output,
      ) as ConversationHistory.SearchResponse
      expect(hostContextSearch.results.map((item) => ({ messageID: item.messageID, partID: item.partID }))).toEqual([
        { messageID: target.messageID, partID: target.partID },
      ])

      // Deep-dive history_context window returns chronological turns with pagination flags
      const contextRaw = await tool.execute(
        {
          action: "history_context",
          sessionID: prior.id,
          messageID: target.messageID,
          before: 1,
          after: 1,
          maxCharsPerMessage: 400,
        },
        ctx,
      )
      const contextPayload = JSON.parse(contextRaw.output) as ConversationHistory.ContextResponse
      expect(contextPayload.authority).toBe("historical_evidence_only")
      expect(contextPayload.session.id).toBe(prior.id)
      expect(contextPayload.targetMessageID).toBe(target.messageID)
      expect(contextPayload.hasOlder).toBe(true)
      expect(contextPayload.hasNewer).toBe(true)
      expect(contextPayload.messages.map((msg) => ({ id: msg.messageID, target: msg.isTarget ?? false }))).toEqual([
        { id: firstReply, target: false },
        { id: target.messageID, target: true },
        { id: targetReply, target: false },
      ])

      // Project isolation: Project B session cannot be read from Project A
      const crossProjectRaw = await tool.execute(
        { action: "history_context", sessionID: otherSessionID, messageID: otherMessageID },
        ctx,
      )
      expect(JSON.parse(crossProjectRaw.output)).toEqual({
        error: `Historical message ${otherMessageID} in session ${otherSessionID} not found in this Project`,
      })
    },
  })
})

test("history_search returns authoritative active matches through edits, archive scope, and deletion", async () => {
  await using project = await memoryProject("history-sync-lifecycle")

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const archivedSession = await Session.create({ kind: "assistant", title: "已归档会话" })
      const turn = await persistUserTurn({
        sessionID: archivedSession.id,
        text: "初始关键字 alpha_marker",
        created: 3000,
      })
      await Session.updatePartData({
        partID: turn.partID,
        data: { type: "text", text: "修订后关键字 beta_marker_更新" },
      })
      await Session.setArchived({ sessionID: archivedSession.id, time: 3500 })
      const activeSession = await Session.create({ kind: "assistant", title: "Active search source" })
      const activeTurn = await persistUserTurn({
        sessionID: activeSession.id,
        text: "beta_marker active source remains authoritative",
        created: 3600,
      })

      const tool = await MemoryTool.init()
      const ctx = toolContext(archivedSession.id, Instance.project.id)

      const updatedHit = JSON.parse(
        (await tool.execute({ action: "history_search", query: "beta_marker 更新" }, ctx)).output,
      ) as ConversationHistory.SearchResponse
      expect(updatedHit.results.map((item) => ({ id: item.messageID, archived: item.sessionArchived }))).toEqual([
        { id: turn.messageID, archived: true },
      ])

      const activeOnly = JSON.parse(
        (await tool.execute({ action: "history_search", query: "beta_marker", includeArchived: false }, ctx)).output,
      ) as ConversationHistory.SearchResponse
      expect(activeOnly.results.map((item) => ({ sessionID: item.sessionID, messageID: item.messageID }))).toEqual([
        { sessionID: activeSession.id, messageID: activeTurn.messageID },
      ])

      const excludedCurrent = JSON.parse(
        (await tool.execute({ action: "history_search", query: "beta_marker", excludeCurrentSession: true }, ctx)).output,
      ) as ConversationHistory.SearchResponse
      expect(excludedCurrent.results.map((item) => ({ sessionID: item.sessionID, messageID: item.messageID }))).toEqual([
        { sessionID: activeSession.id, messageID: activeTurn.messageID },
      ])

      await Session.removeMessage({ sessionID: archivedSession.id, messageID: turn.messageID })
      const afterDelete = JSON.parse(
        (await tool.execute({ action: "history_search", query: "beta_marker" }, ctx)).output,
      ) as ConversationHistory.SearchResponse
      expect(afterDelete.results.map((item) => ({ sessionID: item.sessionID, messageID: item.messageID }))).toEqual([
        { sessionID: activeSession.id, messageID: activeTurn.messageID },
      ])
    },
  })
})

test("history_search retains the canonical pre-compaction user input through a real fork", async () => {
  await using project = await memoryProject("history-fork-and-compaction")

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const original = await Session.create({ kind: "assistant", title: "原始压缩前会话" })
      const earlyUser = await persistUserTurn({
        sessionID: original.id,
        text: "压缩前关键约束：必须保留独一无二口令 gamma_compaction_anchor",
        created: 4000,
      })
      const earlyReply = await persistAssistantTurn({
        sessionID: original.id,
        parentID: earlyUser.messageID,
        text: "已记录 gamma_compaction_anchor 约束。",
        created: 4005,
      })
      // Publish a completed compaction summary checkpoint replacing earlier turns
      const summaryID = await persistAssistantTurn({
        sessionID: original.id,
        parentID: earlyUser.messageID,
        text: "Compressed continuation summary without verbatim old wording.",
        author: "compaction",
        summary: true,
        created: 4010,
      })
      await Session.publishCompactionCheckpoint({
        info: {
          id: summaryID,
          sessionID: original.id,
          role: "assistant",
          author: "compaction",
          agent: "compaction",
          parentID: earlyUser.messageID,
          summary: true,
          finish: "stop",
          modelID: "mock",
          providerID: "test",
          path: { cwd: Instance.directory, root: Instance.worktree },
          cost: 0,
          tokens: { input: 10, output: 10, reasoning: 0, total: 20, cache: { read: 0, write: 0 } },
          time: { created: 4010, completed: 4011 },
        },
        part: {
          id: Identifier.ascending("part"),
          sessionID: original.id,
          messageID: summaryID,
          type: "compaction",
          auto: true,
          anchor_id: earlyUser.messageID,
        },
      })

      // Run the production copier, then resolve the exact canonical source identity.
      await Session.fork({ sessionID: original.id })

      const tool = await MemoryTool.init()
      const ctx = toolContext(original.id, Instance.project.id)
      const searchPayload = JSON.parse(
        (await tool.execute({ action: "history_search", query: "gamma_compaction_anchor" }, ctx)).output,
      ) as ConversationHistory.SearchResponse
      expect(searchPayload.results.map((item) => ({ sessionID: item.sessionID, messageID: item.messageID }))).toEqual([
        { sessionID: original.id, messageID: earlyUser.messageID },
      ])
      expect(searchPayload.results[0]!.context.after.map((msg) => msg.messageID)).toEqual([earlyReply])
    },
  })
})

test("history_search tracks live session.project_id after Project convergence reassignment", async () => {
  await using duplicateProject = await memoryProject("history-converge-dup")
  await using canonicalProject = await memoryProject("history-converge-canonical")

  let convergedSessionID = ""
  let convergedMessageID = ""
  await Instance.provide({
    directory: duplicateProject.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "待收敛会话" })
      convergedSessionID = session.id
      const turn = await persistUserTurn({
        sessionID: session.id,
        text: "跨项目收敛后仍应可检索 convergence_live_owner_token",
        created: 5000,
      })
      convergedMessageID = turn.messageID
    },
  })

  await Instance.provide({
    directory: canonicalProject.path,
    fn: async () => {
      // Simulate ProjectIdentityConvergence reassigning session.project_id without rewriting Parts.
      const canonicalProjectID = Instance.project.id
      Database.use((db) =>
        db
          .update(SessionTable)
          .set({ project_id: canonicalProjectID })
          .where(eq(SessionTable.id, convergedSessionID))
          .run(),
      )

      const active = await Session.create({ kind: "assistant", title: "规范项目当前会话" })
      const tool = await MemoryTool.init()
      const ctx = toolContext(active.id, canonicalProjectID)
      const searchPayload = JSON.parse(
        (await tool.execute({ action: "history_search", query: "convergence_live_owner_token" }, ctx)).output,
      ) as ConversationHistory.SearchResponse
      expect(searchPayload.results.map((item) => ({ sessionID: item.sessionID, messageID: item.messageID }))).toEqual([
        { sessionID: convergedSessionID, messageID: convergedMessageID },
      ])
    },
  })
})

test("history_context and history_search enforce serialized byte budgets and exact maxChars UTF-16 truncation bounds", async () => {
  await using project = await memoryProject("history-byte-budget-and-utf16")

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "大体积上下文窗口" })
      const turns: Array<{ messageID: string; partID: string }> = []
      for (let i = 0; i < 21; i++) {
        // Include a surrogate-pair emoji near the 200-char boundary to verify UTF-16 truncation safety.
        const body = `budget_probe_turn_${i} ${"x".repeat(190)}😀${"z".repeat(4200)}`
        turns.push(
          await persistUserTurn({
            sessionID: session.id,
            text: body,
            created: 6000 + i * 10,
          }),
        )
      }

      const tool = await MemoryTool.init()
      const ctx = toolContext(session.id, Instance.project.id)
      const center = turns[10]!

      // 21 messages x 4,000 chars would exceed Truncate.MAX_BYTES (50 KiB); must stay <= 32 KiB valid JSON.
      const contextResult = await tool.execute(
        {
          action: "history_context",
          sessionID: session.id,
          messageID: center.messageID,
          before: 10,
          after: 10,
          maxCharsPerMessage: 4000,
        },
        ctx,
      )
      const contextBytes = Buffer.byteLength(contextResult.output, "utf8")
      expect(contextBytes).toBeLessThanOrEqual(ConversationHistory.MAX_RESPONSE_BYTES)
      expect(contextBytes).toBeLessThan(Truncate.MAX_BYTES)
      const contextPayload = JSON.parse(contextResult.output) as ConversationHistory.ContextResponse
      expect(contextPayload.authority).toBe("historical_evidence_only")
      expect(contextPayload.targetMessageID).toBe(center.messageID)
      expect(contextPayload.truncated).toBe(true)
      expect(contextPayload.hasOlder).toBe(true)
      expect(contextPayload.hasNewer).toBe(true)
      expect(contextPayload.messages.some((msg) => msg.messageID === center.messageID && msg.isTarget)).toBe(true)
      for (const msg of contextPayload.messages) {
        expect(msg.text.length).toBeLessThanOrEqual(4000)
        expect(msg.truncated).toBe(true)
      }

      // Verify exact maxChars=200 bound with surrogate pair at the cutoff produces <= 200 code units and valid UTF-16.
      const tightContext = JSON.parse(
        (
          await tool.execute(
            {
              action: "history_context",
              sessionID: session.id,
              messageID: center.messageID,
              before: 0,
              after: 0,
              maxCharsPerMessage: 200,
            },
            ctx,
          )
        ).output,
      ) as ConversationHistory.ContextResponse
      const tightText = tightContext.messages[0]!.text
      expect(tightText.length).toBeLessThanOrEqual(200)
      expect(tightText.endsWith("…")).toBe(true)
      expect(tightText.isWellFormed()).toBe(true)

      // 20 large hits x contextWindow=3 must also stay strictly <= 32 KiB valid JSON with truncated=true.
      const searchResult = await tool.execute(
        { action: "history_search", query: "budget_probe_turn", maxResults: 20, contextWindow: 3 },
        ctx,
      )
      const searchBytes = Buffer.byteLength(searchResult.output, "utf8")
      expect(searchBytes).toBeLessThanOrEqual(ConversationHistory.MAX_RESPONSE_BYTES)
      expect(searchBytes).toBeLessThan(Truncate.MAX_BYTES)
      const searchPayload = JSON.parse(searchResult.output) as ConversationHistory.SearchResponse
      expect(searchPayload.authority).toBe("historical_evidence_only")
      expect(searchPayload.truncated).toBe(true)
      expect(searchPayload.results.length).toBeGreaterThan(0)
      expect(searchPayload.results.length).toBeLessThan(20)
    },
  })
})

test("history_search matches decomposed Unicode combining marks (NFD/NFC) and handles embedded NUL bytes safely", async () => {
  await using project = await memoryProject("history-nfd-and-nul")

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Unicode与空字节检索" })
      const precomposedTurn = await persistUserTurn({
        sessionID: session.id,
        text: "保留原始法语词 naïve 与 résumé 检查记录",
        created: 7000,
      })
      const decomposedTurn = await persistUserTurn({
        sessionID: session.id,
        text: "分解态重音词 cafe\u0301_decomposed_marker 已入库",
        created: 7010,
      })
      const nulTurn = await persistUserTurn({
        sessionID: session.id,
        text: "前段内容 nul_shared_marker\u0000后段内容 nul_tail_keyword",
        created: 7020,
      })
      const siblingTurn = await persistUserTurn({
        sessionID: session.id,
        text: "正常相邻记录 nul_shared_marker 保持可读",
        created: 7030,
      })

      const tool = await MemoryTool.init()
      const ctx = toolContext(session.id, Instance.project.id)

      // Decomposed NFD query matches precomposed indexed text.
      const nfdQueryResult = JSON.parse(
        (await tool.execute({ action: "history_search", query: "nai\u0308ve re\u0301sume\u0301", contextWindow: 0 }, ctx))
          .output,
      ) as ConversationHistory.SearchResponse
      expect(nfdQueryResult.results.map((item) => item.messageID)).toEqual([precomposedTurn.messageID])

      // Precomposed NFC query matches decomposed indexed text.
      const nfcQueryResult = JSON.parse(
        (await tool.execute({ action: "history_search", query: "café_decomposed_marker", contextWindow: 0 }, ctx))
          .output,
      ) as ConversationHistory.SearchResponse
      expect(nfcQueryResult.results.map((item) => item.messageID)).toEqual([decomposedTurn.messageID])

      // Embedded NUL does not break highlight() / memorySourceExcerpt or abort sibling hits.
      const nulResult = JSON.parse(
        (await tool.execute({ action: "history_search", query: "nul_shared_marker", contextWindow: 0 }, ctx)).output,
      ) as ConversationHistory.SearchResponse
      expect(new Set(nulResult.results.map((item) => item.messageID))).toEqual(
        new Set([nulTurn.messageID, siblingTurn.messageID]),
      )
      const nulHit = nulResult.results.find((item) => item.messageID === nulTurn.messageID)!
      expect(nulHit.excerpt).toContain("nul_shared_marker")
      expect(nulHit.excerpt).toContain("nul_tail_keyword")
    },
  })
})
