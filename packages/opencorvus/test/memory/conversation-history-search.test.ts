import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { decodeReadOutput } from "@opencorvus-ai/transport-protocol"
import { parseHistoryCitation } from "@opencorvus-ai/util/conversation-history"
import { Database, eq, sql } from "@/storage/db"
import { PartTable, SessionTable } from "@/session/session.sql"
import { Bus } from "@/bus"
import { AttachmentStore } from "@/storage/attachment-store"
import { Truncate } from "@/tool/truncation"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { requireRuntimePackage } from "@/runtime/package-require"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MemoryTool } from "@/tool/memory"
import { ReadTool } from "@/tool/read"
import { WriteTool } from "@/tool/write"
import { RunScriptTool } from "@/tool/run-script"
import { CapabilityRules } from "@/capability/rules"
import { readAttachmentRuleScope } from "@/permission/invocation"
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
  extraParts?: Array<
    Omit<Message.TextPart, "id" | "sessionID" | "messageID"> | Omit<Message.FilePart, "id" | "sessionID" | "messageID">
  >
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
  cwd?: string
  structured?: unknown
  reasoning?: string
  toolInput?: Record<string, unknown>
  toolSources?: Message.SourcePayload[]
  toolMetadata?: Record<string, unknown>
  toolFiles?: Array<Pick<Message.FilePart, "filename" | "mime" | "url">>
  attachments?: string[]
}) {
  const messageID = Identifier.ascending("message")
  const parts: Message.Part[] = [
    ...(input.reasoning ? [{
      type: "reasoning" as const, id: Identifier.ascending("part"), sessionID: input.sessionID, messageID,
      time: { start: input.created, end: input.created + 1 }, text: input.reasoning,
    }] : []),
    ...(input.attachments ?? []).map((filename, index) => ({
      id: Identifier.ascending("part"),
      sessionID: input.sessionID,
      messageID,
      type: "file" as const,
      mime: "text/csv",
      filename,
      url: `file:///public/${index}.csv`,
    })),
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
        input: input.toolInput ?? {},
        output: "ok",
        attachments: input.toolFiles?.map((file) => ({
          ...file, type: "file" as const, id: Identifier.ascending("part"), messageID, sessionID: input.sessionID,
        })),
        title: toolName,
        metadata: input.toolMetadata ?? {},
        time: { start: input.created, end: input.completed ?? input.created + 1 },
      },
    })),
    ...(input.toolSources ?? []).map(source => ({
      ...source, id: Identifier.ascending("part"), sessionID: input.sessionID, messageID,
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
      structured: input.structured,
      finish: "stop",
      modelID: "mock",
      providerID: "test",
      path: { cwd: input.cwd ?? Instance.directory, root: Instance.worktree },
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
      const checkpoint = await persistAssistantTurn({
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
      const internal = await persistUserTurn({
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

      const searchRaw = await tool.execute({ action: "history_search", query: "北仓对账 PDF", contextWindow: 1 }, ctx)
      const searchPayload = JSON.parse(searchRaw.output) as ConversationHistory.SearchResponse
      expect(searchPayload.authority).toBe("historical_evidence_only")
      expect(searchPayload.results.map((item) => item.messageID)).toEqual([target.messageID])

      const hit = searchPayload.results[0]!
      expect(hit.sessionID).toBe(prior.id)
      expect(hit.sessionTitle).toBe("北仓对账与回放设计")
      expect(hit.textCoverage).toBe("full_message")
      expect(hit.context).toMatchObject({ hasOlder: true, hasNewer: true })
      expect(hit.excerpt).toContain("北仓对账零元行和PDF原件")
      expect(hit.excerpt).toContain("<redacted>")
      expect(hit.citation).toBe(`history:${prior.id}/${target.messageID}`)
      expect(parseHistoryCitation(hit.citation)).toEqual({ sessionID: prior.id, messageID: target.messageID })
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
      const citation = { action: "history_context", messageID: target.messageID, before: 1, after: 1 } as const
      const direct = await tool.execute(citation, ctx)
      expect(JSON.parse(direct.output)).toEqual(contextPayload)
      const mismatch = await tool.execute({ ...citation, sessionID: active.id }, ctx)
      expect(JSON.parse(mismatch.output)).toEqual({
        error: `Historical message ${target.messageID} in session ${active.id} not found in this Project`,
      })
      for (const messageID of [checkpoint, internal.messageID, otherMessageID]) {
        const result = await tool.execute({ action: "history_context", messageID }, ctx)
        expect(JSON.parse(result.output)).toEqual({ error: `Historical message ${messageID} not found in this Project` })
      }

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

test("a short correction and its sole reply expose complete evidence in one history search", async () => {
  await using project = await memoryProject("history-complete-turn")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "跨会话更正" })
      const text = "…交接改在玉兰厅，按箱登记，仍由青禾组接收。"
      const first = await persistUserTurn({ sessionID: source.id, text, created: 1000 })
      const reply = await persistAssistantTurn({
        sessionID: source.id,
        parentID: first.messageID,
        text: "确认",
        created: 1100,
      })
      const reader = await Session.create({ kind: "assistant", title: "核对" })
      const tool = await MemoryTool.init()
      const ctx = toolContext(reader.id, Instance.project.id)
      const search = async (contextWindow: number) =>
        JSON.parse(
          (
            await tool.execute(
              { action: "history_search", query: "玉兰厅", contextWindow, excludeCurrentSession: true },
              ctx,
            )
          ).output,
        ) as ConversationHistory.SearchResponse
      expect((await search(1)).results).toMatchObject([
        {
          messageID: first.messageID,
          textCoverage: "full_message",
          excerpt: text,
          context: {
            hasOlder: false,
            hasNewer: false,
            after: [{ messageID: reply, text: "确认", truncated: false }],
          },
        },
      ])
      expect((await search(0)).results[0]!.context).toMatchObject({ hasOlder: false, hasNewer: true })
      const withFile = await persistUserTurn({
        sessionID: source.id,
        created: 1200,
        text: "玉兰厅更新见清单",
        extraParts: [{ type: "file", mime: "text/csv", filename: "清单.csv", url: "file:///public/items.csv" }],
      })
      const fileHit = (await search(0)).results.find((item) => item.messageID === withFile.messageID)
      expect(fileHit).toMatchObject({ textCoverage: "excerpt", excerpt: "玉兰厅更新见清单" })
      const context = ConversationHistory.readContext({
        projectId: Instance.project.id,
        sessionID: source.id,
        messageID: withFile.messageID,
        targetOffset: -2,
        before: 1,
      })
      expect(context?.messages).toMatchObject([
        { messageID: reply, text: "确认" },
        { messageID: withFile.messageID, text: "清单", attachments: ["清单.csv"], nextOffset: null },
      ])
    },
  })
})

test("history_context binds original project files and same-name tool results to their visible messages", async () => {
  await using project = await memoryProject("history-originals")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const source = await Session.create({ kind: "assistant", title: "Source" })
      const reader = await Session.create({ kind: "assistant", title: "Reader" })
      const save = (value: string) => AttachmentStore.write(projectID, Buffer.from(value), "text/plain", "report.txt")
      const before = await save("Dock 3")
      const after = await save("Dock 8")
      const user = await persistUserTurn({
        sessionID: source.id, text: "Check the dock change", created: 500,
        extraParts: [{ type: "file", url: before.url, mime: before.mime, filename: "report.txt" }],
      })
      const result = await persistAssistantTurn({
        sessionID: source.id, parentID: user.messageID, text: "", created: 501, toolNames: ["read"],
        toolFiles: [before, { ...after, url: after.url.replace(projectID, "prj_elsewhere") },
          { ...after, url: "file:///elsewhere.txt" }, after],
      })
      const memory = await MemoryTool.init()
      const raw = await memory.execute({ action: "history_context", messageID: user.messageID, before: 0, after: 1 },
        toolContext(reader.id, projectID))
      const page = JSON.parse(raw.output) as ConversationHistory.ContextResponse
      expect(page.messages).toMatchObject([
        { messageID: user.messageID, attachmentRefs: [{ url: before.url, filename: "report.txt" }] },
        { messageID: result, attachmentRefs: [
          { tool: "read", url: before.url, filename: "report.txt" },
          { tool: "read", url: after.url, filename: "report.txt" },
        ] },
      ])
      const refs = page.messages[1]!.attachmentRefs!
      expect(refs.map((item) => item.url)).toEqual([before.url, after.url])
      const upload = page.messages[0]!.attachmentRefs![0]!
      expect(upload.locator).toBe(`attachment:${upload.partID}/file/0`)
      expect(ConversationHistory.resolveAttachmentLocator(upload.locator!, projectID)).toEqual({
        url: before.url, filename: "report.txt", locator: upload.locator,
      })
      expect(refs[1]!.locator).toBe(`attachment:${refs[1]!.partID}/result/3`)
      const original = AttachmentStore.resolveReadLocator(after.url, projectID)!
      expect(await readAttachmentRuleScope({ files: [refs[1]!.locator] })).toEqual({ resource: { paths: [original.path] } })
      expect(() => ConversationHistory.resolveAttachmentLocator(upload.locator!, "prj_elsewhere"))
        .toThrow("Historical attachment unavailable in this project")
      expect(() => ConversationHistory.resolveAttachmentLocator(`attachment:${upload.partID}/file/1`, projectID))
        .toThrow("Historical attachment unavailable in this project")
      const file = AttachmentStore.nameFromUrl(refs[1]!.url)!
      expect((await AttachmentStore.read(file.projectID, file.name))?.toString()).toBe("Dock 8")
      await Session.removeMessage({ sessionID: source.id, messageID: result })
      expect(() => AttachmentStore.resolveReadLocator(refs[1]!.locator!, projectID))
        .toThrow("Historical attachment unavailable in this project")
      expect(ConversationHistory.resolveAttachmentLocator(upload.locator!, projectID).url).toBe(before.url)
      await Session.removeMessage({ sessionID: source.id, messageID: user.messageID })
      expect(() => ConversationHistory.resolveAttachmentLocator(upload.locator!, projectID))
        .toThrow("Historical attachment unavailable in this project")
    },
  })
})

test("replayed upload positions keep independent names across native and script calls sharing identical bytes", async () => {
  await using project = await memoryProject("upload-file-positions")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const source = await Session.create({ kind: "assistant", title: "Upload" })
    const reader = await Session.create({ kind: "assistant", title: "Reader" })
    const bytes = await fs.readFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"))
    const image = await AttachmentStore.write(projectID, bytes, "image/png", "stored.png")
    const names = ["校样-甲.png", "校样-乙.png", "长".repeat(205) + ".png"]
    const user = await persistUserTurn({
      sessionID: source.id, text: "Compare", created: 100,
      extraParts: names.map(filename => ({
        type: "file", presentation: "attachment-index", url: image.url, mime: image.mime, filename,
      })),
    })
    const refs = ConversationHistory.readContext({ projectId: projectID, messageID: user.messageID })!.messages[0]!.attachmentRefs!
    expect(refs[2]!.filename!.length).toBe(200)
    const ctx: Tool.Context = {
      ...toolContext(reader.id, projectID),
      executionAuthority: { kind: "conversation", sessionID: reader.id, projectID, directory: project.path },
      executionSurface: Tool.executionSurface(["read", "write", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
    }
    const files = [1, 2, 0, 1].map(i => refs[i]!.locator!)
    const ordered = [names[1], names[2], names[0], names[1]]
    const readerTool = await ReadTool.init()
    {
      using metadata = spyOn(AttachmentStore, "readReference")
      using history = spyOn(ConversationHistory, "resolveAttachmentLocator")
      const scope = await readAttachmentRuleScope({ files })
      const batch = await readerTool.execute({ files }, ctx)
      expect(decodeReadOutput(batch.output, batch.metadata)?.sections.map(section => section.path)).toEqual(files)
      expect(batch.attachments!.map(file => file.filename)).toEqual(ordered)
      expect(batch.sources!.map(file => file.title)).toEqual(ordered)
      const retry = await readerTool.execute({ files: files.toReversed() }, ctx)
      expect(retry.attachments!.map(file => file.filename)).toEqual(ordered.toReversed())
      const key = [projectID, AttachmentStore.nameFromUrl(image.url)!.name]
      expect(metadata.mock.calls.map(([project, name]) => [project, name])).toEqual([key, key])
      expect([...new Set(scope.resource.paths)]).toEqual([AttachmentStore.resolveAbsolute(projectID, key[1]!)!])
      // Rule evaluation and both executions independently resolve the three upload positions.
      expect(history.mock.calls.map(([locator]) => files.indexOf(locator))).toEqual([0, 1, 2, 0, 1, 2, 0, 2, 1])
    }
    const script = await (await RunScriptTool.init()).execute({
      allow_mutations: true,
      code: `const files = ${JSON.stringify(files)}
        await tools.read({files})
        await tools.write({filePath:"copy.png",attachmentUrl:files[0]})`,
    }, ctx)
    expect(script.attachments!.map(file => file.filename)).toEqual(ordered)
    expect(script.metadata).toMatchObject({ files: [{ source: { filename: names[1], url: image.url } }] })
    expect(await fs.readFile(path.join(project.path, "copy.png"))).toEqual(bytes)
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: image.url })).reference.filename).toBe("stored.png")
  } })
}, 45_000)

test("history retains each native replacement and script write at its original file index after a reversal", async () => {
  await using project = await memoryProject("history-write-originals")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const source = await Session.create({ kind: "assistant", title: "Proof" })
    const reader = await Session.create({ kind: "assistant", title: "Reader" })
    const user = await persistUserTurn({ sessionID: source.id, text: "Change the plate", created: 500 })
    const ctx: Tool.Context = {
      ...toolContext(source.id, projectID),
      executionAuthority: { kind: "conversation", sessionID: source.id, projectID, directory: project.path },
      executionSurface: Tool.executionSurface(["read", "write", "run_script"], CapabilityRules.fromConfig({ "*": "allow" })),
    }
    const save = async (tool: string, toolMetadata: Record<string, unknown>, created: number) =>
      persistAssistantTurn({ sessionID: source.id, parentID: user.messageID, text: "", created, toolNames: [tool], toolMetadata })
    const a = await AttachmentStore.write(projectID, Buffer.from([1, 0, 2]), "application/octet-stream", "same.bin")
    const b = await AttachmentStore.write(projectID, Buffer.from([2, 0, 1, 3]), "application/octet-stream", "same.bin")
    const filePath = "proof/印版.bin"
    const write = await WriteTool.init()
    const creation = await write.execute({ filePath, attachmentUrl: a.url }, ctx)
    await save("write", creation.metadata, 501)
    const edit = await write.execute({ filePath, expectedAttachmentUrl: a.url, attachmentUrl: b.url }, ctx)
    const messageID = await save("write", edit.metadata, 502)
    const script = await (await RunScriptTool.init()).execute({
      allow_mutations: true,
      code: `await tools.write({filePath:"readme.txt", content:"Reverted"})
        await tools.write(${JSON.stringify({ filePath, expectedAttachmentUrl: b.url, attachmentUrl: a.url })})
        return 2`,
    }, ctx)
    const revert = await save("run_script", script.metadata, 503)
    const history = await MemoryTool.init()
    const result = await history.execute({ action: "history_context", messageID, before: 1, after: 1 }, toolContext(reader.id, projectID))
    const page: ConversationHistory.ContextResponse = JSON.parse(result.output)
    expect(page.messages.map(message => message.attachmentRefs)).toMatchObject([
      [{ tool: "write", fileIndex: 0, filePath, role: "after", url: a.url, bytes: 3 }],
      [{ fileIndex: 0, filePath, role: "before", url: a.url }, { fileIndex: 0, filePath, role: "after", url: b.url, bytes: 4 }],
      [{ tool: "run_script", fileIndex: 1, filePath, role: "before", url: b.url },
        { tool: "run_script", fileIndex: 1, filePath, role: "after", url: a.url }],
    ])
    const next = ConversationHistory.readContext({ projectId: projectID, messageID: revert, attachmentOffset: 1 })
    expect(next?.messages).toMatchObject([{ attachmentRefCount: 2, attachmentOffset: 1, attachmentRefs: [{ role: "after", url: a.url }] }])
    expect(await fs.readFile(path.join(project.path, filePath))).toEqual(Buffer.from([1, 0, 2]))
    const original = await AttachmentStore.readVerifiedReference({ projectID, url: page.messages[1]!.attachmentRefs![1]!.url })
    expect(original.bytes).toEqual(Buffer.from([2, 0, 1, 3]))
    const [before, after] = page.messages[1]!.attachmentRefs!
    const scriptBefore = page.messages[2]!.attachmentRefs![0]!
    expect(before!.locator).toBe(`attachment:${before!.partID}/before/0`)
    expect(scriptBefore.locator).toBe(`attachment:${scriptBefore.partID}/before/1`)
    const other: Tool.Context = {
      ...ctx, sessionID: reader.id,
      executionAuthority: { kind: "conversation", sessionID: reader.id, projectID, directory: project.path },
    }
    const copy = "copy.bin"
    await write.execute({ filePath: copy, attachmentUrl: before!.locator! }, other)
    const replacement = await write.execute({
      filePath: copy, attachmentUrl: scriptBefore.locator!, expectedAttachmentUrl: before!.locator!,
    }, other)
    expect(replacement.metadata).toMatchObject({ previousSource: { url: a.url }, source: { url: b.url } })
    expect(await fs.readFile(path.join(project.path, copy))).toEqual(original.bytes)
    await expect(write.execute({ filePath: copy, attachmentUrl: after!.locator!, expectedAttachmentUrl: before!.locator! }, other))
      .rejects.toMatchObject({ name: "FileWriteConflictError" })
  } })
}, 30_000)

test("history associates a crop with its original and preserves the input index across a missing batch item", async () => {
  await using project = await memoryProject("history-image-slots")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const session = await Session.create({ kind: "assistant", title: "Detail" })
    const user = await persistUserTurn({ sessionID: session.id, text: "See detail", created: 500 })
    const ctx: Tool.Context = {
      ...toolContext(session.id, projectID),
      executionAuthority: { kind: "conversation", sessionID: session.id, projectID, directory: project.path },
      executionSurface: Tool.executionSurface(["read"], []),
    }
    const filePath = "panel.png"
    await fs.copyFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"), path.join(project.path, filePath))
    const read = await ReadTool.init()
    const region = { filePath, imageRegion: { x1: 250, y1: 500, x2: 750, y2: 1000, zoom: 32 } }
    const pixels = {
      sourceWidth: 128, sourceHeight: 128, left: 32, top: 64, width: 64, height: 64,
      outputWidth: 1024, outputHeight: 1024,
    }
    const full = await read.execute({ filePath, asAttachment: true }, ctx)
    const single = await read.execute(region, ctx)
    const adjacent = { filePath, imageRegion: { x1: 249, y1: 126, x2: 748, y2: 501, zoom: 2 } }
    const batch = await read.execute({ files: [filePath, "missing.txt", region, adjacent] }, ctx)
    const turns: string[] = []
    for (const result of [full, single, batch]) {
      turns.push(await persistAssistantTurn({
        sessionID: session.id, parentID: user.messageID, text: "", created: 501 + turns.length,
        toolNames: ["read"], toolMetadata: result.metadata, toolFiles: result.attachments,
      }))
    }
    const url = batch.attachments![0]!.url
    const detailUrl = batch.attachments![1]!.url
    const page = ConversationHistory.readContext({ projectId: projectID, messageID: turns[0]!, before: 0, after: 2 })
    expect(page?.messages.map(message => message.attachmentRefs)).toMatchObject([
      [{ role: "original", fileIndex: 0, url }],
      [{ role: "region", fileIndex: 0, url: detailUrl, imageRegion: pixels }, { role: "original", fileIndex: 0, url }],
      [
        { role: "original", fileIndex: 0, url },
        { role: "region", fileIndex: 2, url: detailUrl, imageRegion: pixels },
        { role: "region", fileIndex: 3, url: batch.attachments![2]!.url, imageRegion: {
          sourceWidth: 128, sourceHeight: 128, left: 31, top: 16, width: 65, height: 49,
          outputWidth: 130, outputHeight: 98,
        } },
        { role: "original", fileIndex: 2, url },
        { role: "original", fileIndex: 3, url },
      ],
    ])
    const [fullRef, crop, , original] = page!.messages[2]!.attachmentRefs!
    expect(crop!.imageRegion).toEqual(pixels)
    expect(original!.read).toEqual({ filePath: original!.locator! })
    const files = [crop!.locator!, original!.read!, fullRef!.locator!]
    using decoded = spyOn(JSON, "parse")
    const decodedPositions = () => decoded.mock.results.flatMap(({ value }) =>
      Array.isArray(value) && value[1]?.imageRegion?.detail?.url === detailUrl ? [value.map(row => row.index)] : [])
    const scope = await readAttachmentRuleScope({ files })
    expect(scope.resource.paths.map(item => path.basename(item))).toEqual(
      [detailUrl, url, url].map(item => AttachmentStore.nameFromUrl(item)!.name),
    )
    expect(decodedPositions()).toEqual([[0, 2, 3]])
    decoded.mockClear()
    const reread = await read.execute({ files }, ctx)
    expect(decodeReadOutput(reread.output, reread.metadata)?.sections.map(section => section.path))
      .toEqual([crop!.locator!, original!.locator!, fullRef!.locator!])
    expect(reread.attachments!.map(item => item.url)).toEqual([detailUrl, url, url])
    expect(decodedPositions()).toEqual([[0, 2, 3]])
    decoded.mockClear()
    const reversed = await read.execute({ files: files.toReversed() }, ctx)
    expect(reversed.attachments!.map(item => item.url)).toEqual([url, url, detailUrl])
    expect(decodedPositions()).toEqual([[0, 2, 3]])
    expect(() => ConversationHistory.resolveAttachmentLocator(`attachment:${crop!.partID}/original/1`, projectID))
      .toThrow("Historical attachment unavailable in this project")
    await Session.removeMessage({ sessionID: session.id, messageID: turns[2]! })
    await expect(read.execute({ files }, ctx)).rejects.toThrow("Historical attachment unavailable in this project")
  } })
}, 30_000)

test("history labels same-name originals and crops by the executed workspace paths after replacement", async () => {
  await using project = await memoryProject("history-read-paths")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const session = await Session.create({ kind: "assistant", title: "Archive" })
    const user = await persistUserTurn({ sessionID: session.id, text: "Compare", created: 500 })
    const ctx: Tool.Context = {
      ...toolContext(session.id, projectID),
      executionAuthority: { kind: "conversation", sessionID: session.id, projectID, directory: project.path },
      executionSurface: Tool.executionSurface(["read"], []),
    }
    const a = "南/版 #1.png"
    const b = "北/版 #1.png"
    const original = await fs.readFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"))
    for (const label of [a, b]) {
      await fs.mkdir(path.dirname(path.join(project.path, label)))
      await fs.writeFile(path.join(project.path, label), original)
    }
    const read = await ReadTool.init()
    const files = [b, "missing.txt", {
      filePath: path.join(project.path, a), imageRegion: { x1: 0, y1: 0, x2: 500, y2: 500 },
    }]
    const batch = await read.execute({ files }, ctx)
    const single = await read.execute({ filePath: a }, ctx)
    const messageID = await persistAssistantTurn({
      sessionID: session.id, parentID: user.messageID, text: "", created: 501,
      toolNames: ["read"], toolInput: { files }, toolSources: batch.sources,
      toolMetadata: batch.metadata, toolFiles: batch.attachments,
    })
    const redirected = await persistAssistantTurn({
      sessionID: session.id, parentID: user.messageID, text: "", created: 502,
      toolNames: ["read"], toolInput: { filePath: b }, toolSources: single.sources,
      toolMetadata: { ...single.metadata, redirectedReadPaths: [a] }, toolFiles: single.attachments,
    })
    await fs.writeFile(path.join(project.path, a), "replaced")
    const memory = await MemoryTool.init()
    const reply = await memory.execute({ action: "history_context", messageID, before: 0, after: 1 }, toolContext(session.id, projectID))
    const page = JSON.parse(reply.output) as ConversationHistory.ContextResponse
    const url = single.attachments![0]!.url
    const detail = batch.attachments![1]!.url
    const refs = page.messages.map(m => m.attachmentRefs!)
    expect(refs).toMatchObject([
      [{ role: "original", fileIndex: 0, filePath: b, url }, { role: "region", fileIndex: 2, filePath: a, url: detail },
        { role: "original", fileIndex: 2, filePath: a, url }],
      [{ fileIndex: 0, filePath: a, url }],
    ])
    const sole = refs[1]![0]!
    expect(sole.locator).toBe(`attachment:${sole.partID}/result/0`)
    const replay = await read.execute({ files: [sole.locator!, refs[0]![1]!.locator!, refs[0]![2]!.locator!] }, ctx)
    expect(replay.attachments!.map(file => file.url)).toEqual([url, detail, url])
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: replay.attachments![0]!.url })).bytes).toEqual(original)
    const next = ConversationHistory.readContext({ projectId: projectID, messageID, before: 0, after: 0, attachmentOffset: 2 })!
    expect(next.messages[0]!.attachmentRefs).toEqual([refs[0]![2]!])
    expect(page.messages[1]!.messageID).toBe(redirected)
    for (const [index, cwd] of ["/data/work bench", "D:\\work bench"].entries()) {
      const sourcePath = (index === 0 ? path.posix : path.win32).join(cwd, a)
      const archived = await persistAssistantTurn({
        sessionID: session.id, parentID: user.messageID, text: "", created: 503 + index, cwd,
        toolNames: ["read"], toolInput: { filePath: "./draft/../" + a },
        toolSources: [{ type: "source-file", path: sourcePath, title: a, sourceId: "original" }],
        toolMetadata: single.metadata, toolFiles: single.attachments,
      })
      const record = ConversationHistory.readContext({ projectId: projectID, messageID: archived, before: 0, after: 0 })!
      expect(record.messages[0]!.attachmentRefs).toMatchObject([{ fileIndex: 0, filePath: a, url }])
    }
  } })
}, 30_000)

test("a measured pixel color survives a scripted read, file replacement and history lookup from another session", async () => {
  await using project = await memoryProject("history-pixel")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const session = await Session.create({ kind: "assistant", title: "Sample ink" })
    const reader = await Session.create({ kind: "assistant", title: "Restore ink" })
    const user = await persistUserTurn({ sessionID: session.id, text: "Read the swatch", created: 500 })
    const sharp = requireRuntimePackage<typeof import("sharp", { with: { "resolution-mode": "require" } })>("sharp")
    const bytes = await sharp(Buffer.from([17, 37, 53, 255, 91, 179, 243, 67]), {
      raw: { width: 2, height: 1, channels: 4 },
    }).png().toBuffer()
    const file = path.join(project.path, "swatch.png")
    await fs.writeFile(file, bytes)
    const context = (sessionID: string): Tool.Context => ({
      ...toolContext(sessionID, projectID),
      executionAuthority: { kind: "conversation", sessionID, projectID, directory: project.path },
      executionSurface: Tool.executionSurface(["read", "run_script", "memory"], CapabilityRules.fromConfig({ "*": "allow" })),
    })
    const result = await (await RunScriptTool.init()).execute({
      code: 'return (await tools.read({filePath:"swatch.png",imageRegion:{x:1,y:0,width:1,height:1,zoom:4}})).metadata.imageRegion.pixelRGBA',
    }, context(session.id))
    expect(result.output).toContain("#5BB3F343")
    const messageID = await persistAssistantTurn({
      sessionID: session.id, parentID: user.messageID, text: "", created: 501, toolNames: ["run_script"],
      toolMetadata: result.metadata, toolFiles: result.attachments, toolSources: result.sources,
    })
    await fs.writeFile(file, await sharp(bytes).negate({ alpha: false }).png().toBuffer())
    const read = await ReadTool.init()
    const imageRegion = { x: 1, y: 0, width: 1, height: 1, zoom: 4 }
    const replacement = await read.execute({ filePath: "swatch.png", imageRegion }, context(session.id))
    await persistAssistantTurn({
      sessionID: session.id, parentID: user.messageID, text: "", created: 502, toolNames: ["read"],
      toolMetadata: replacement.metadata, toolFiles: replacement.attachments, toolSources: replacement.sources,
    })
    Database.close()
    const history = await (await MemoryTool.init()).execute({
      action: "history_context", messageID, before: 0, after: 1,
    }, context(reader.id))
    const page = JSON.parse(history.output) as ConversationHistory.ContextResponse
    const refs = page.messages[0]!.attachmentRefs!
    expect(refs).toMatchObject([
      { fileIndex: 0, role: "region", imageRegion: { left: 1, top: 0, width: 1, height: 1, outputWidth: 4, outputHeight: 4, pixelRGBA: "#5BB3F343" } },
      { fileIndex: 0, role: "original", filename: "swatch.png" },
    ])
    const original = ConversationHistory.resolveAttachmentLocator(refs[1]!.locator!, projectID)
    expect((await AttachmentStore.readVerifiedReference({ projectID, url: original.url })).bytes).toEqual(bytes)
    const newer = page.messages[1]!.attachmentRefs!
    expect(newer).toMatchObject([
      { fileIndex: 0, role: "region", imageRegion: { pixelRGBA: "#A44C0C43" } },
      { fileIndex: 0, role: "original", filename: "swatch.png" },
    ])
    const mixed = await read.execute({ files: [
      { filePath: refs[1]!.locator!, imageRegion },
      { filePath: newer[1]!.locator!, imageRegion },
      refs[0]!.locator!, newer[0]!.locator!,
    ] }, context(reader.id))
    expect(mixed.attachments!.map(item => item.url)).toEqual([
      refs[0]!.url, newer[0]!.url, refs[0]!.url, newer[0]!.url,
    ])
  } })
}, 45_000)

test("script history keeps parallel same-name crops, repeated originals and a snapshot through reopen", async () => {
  await using project = await memoryProject("history-script-snapshots")
  await Instance.provide({ directory: project.path, fn: async () => {
    const projectID = Instance.project.id
    const session = await Session.create({ kind: "assistant", title: "Read report" })
    const reader = await Session.create({ kind: "assistant", title: "Archive" })
    const user = await persistUserTurn({ sessionID: session.id, text: "Compare images", created: 500 })
    const a = "east/board.png", b = "west/board.png"
    const bytes = await fs.readFile(path.resolve(import.meta.dir, "../../../overlay/src-tauri/icons/128x128.png"))
    for (const file of [a, b]) {
      await fs.mkdir(path.dirname(path.join(project.path, file)))
      await fs.writeFile(path.join(project.path, file), bytes)
    }
    await fs.writeFile(path.join(project.path, "note.txt"), "before")
    const context = (sessionID: string): Tool.Context => ({
      ...toolContext(sessionID, projectID),
      executionAuthority: { kind: "conversation", sessionID, projectID, directory: project.path },
      executionSurface: Tool.executionSurface(["read", "run_script", "memory", "write"], CapabilityRules.fromConfig({ "*": "allow" })),
    })
    const result = await (await RunScriptTool.init()).execute({
      allow_mutations: true,
      code: `const imageRegion = {x1:125, y1:250, x2:875, y2:500, zoom:3}
        const [, , , note] = await Promise.all([
          tools.read({files:["west/board.png", "missing.png", {filePath:"east/board.png", imageRegion}, "note.txt", "west"]}),
          tools.read({filePath:"west/board.png", imageRegion}),
          tools.read({filePath:"east/board.png"}),
          tools.read({filePath:"note.txt", asAttachment:true})
        ])
        await tools.write({filePath:"copy.txt", attachmentUrl:note.metadata.source.url})
        return {snapshots:[{index:3,filePath:"invented.png"}]}`,
    }, context(session.id))
    const messageID = await persistAssistantTurn({
      sessionID: session.id, parentID: user.messageID, text: "", created: 501, toolNames: ["run_script"],
      toolMetadata: result.metadata, toolFiles: result.attachments, toolSources: result.sources,
    })
    await fs.writeFile(path.join(project.path, "note.txt"), "after")
    await fs.writeFile(path.join(project.path, a), "replaced")
    const [original, crop] = result.attachments!
    Database.close()
    const history = await (await MemoryTool.init()).execute({
      action: "history_context", messageID, before: 0, after: 0,
    }, context(reader.id))
    const refs = (JSON.parse(history.output) as ConversationHistory.ContextResponse).messages[0]!.attachmentRefs!
    const pixels = {
      sourceWidth: 128, sourceHeight: 128, left: 16, top: 32, width: 96, height: 32,
      outputWidth: 288, outputHeight: 96,
    }
    expect(refs).toMatchObject([
      { fileIndex: 0, role: "original", filePath: b, url: original!.url },
      { fileIndex: 2, role: "region", filePath: a, url: crop!.url, imageRegion: pixels },
      { fileIndex: 5, role: "region", filePath: b, url: crop!.url, imageRegion: pixels },
      { fileIndex: 6, role: "original", filePath: a, url: original!.url },
      { fileIndex: 2, role: "original", filePath: a, url: original!.url },
      { fileIndex: 5, role: "original", filePath: b, url: original!.url },
      { fileIndex: 7, role: "original", filePath: "note.txt", bytes: 6 },
      { fileIndex: 0, role: "after", filePath: "copy.txt", bytes: 6 },
    ])
    const read = await ReadTool.init()
    const copies = await read.execute({ files: [refs[5]!.locator!, refs[1]!.locator!, refs[4]!.locator!] }, context(reader.id))
    expect(copies.attachments?.map(file => file.url)).toEqual([original!.url, crop!.url, original!.url])
    const note = await read.execute({ filePath: refs[6]!.locator! }, context(reader.id))
    expect(note.output).toContain("1: before")
  } })
}, 45_000)

test("a long tool attachment list pages whole references independently of the text position", async () => {
  await using project = await memoryProject("history-attachment-pages")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const source = await Session.create({ kind: "assistant", title: "Reports" })
      const user = await persistUserTurn({ sessionID: source.id, text: "Batch reports", created: 700 })
      const files = Array.from({ length: 180 }, (_, index) =>
        AttachmentStore.describe(projectID, Buffer.from(`row ${index}`), "text/plain", `报告 ${index}.txt`).reference)
      const messageID = await persistAssistantTurn({
        sessionID: source.id, parentID: user.messageID, text: "Prefix.正文", created: 701,
        toolNames: ["read"], toolFiles: files,
      })
      const memory = await MemoryTool.init()
      const ctx = toolContext(source.id, projectID)
      const neighbor = await memory.execute({
        action: "history_context", messageID: user.messageID, before: 0, after: 1,
      }, ctx)
      const discovered = JSON.parse(neighbor.output) as ConversationHistory.ContextResponse
      expect(discovered.messages.map((item) => item.messageID)).toEqual([user.messageID, messageID])
      const firstPage = discovered.messages[1]!
      expect(firstPage.attachmentRefCount).toBe(files.length)
      expect(firstPage.nextAttachmentOffset).toBe(firstPage.attachmentRefs!.length)
      expect(firstPage.attachmentRefs![0]!.url).toBe(files[0]!.url)
      const followUp = await persistUserTurn({ sessionID: source.id, text: "Earlier reports", created: 702 })
      const older = ConversationHistory.readContext({
        projectId: projectID, messageID: followUp.messageID, before: 1, after: 0,
      })!
      expect(older.messages.map((item) => item.messageID)).toEqual([messageID, followUp.messageID])
      expect(older.messages[0]!.attachmentRefs![0]!.url).toBe(files[0]!.url)
      const received: ConversationHistory.AttachmentRef[] = []
      let offset: number | null = 0
      do {
        const raw = await memory.execute({
          action: "history_context", messageID, targetOffset: 7, attachmentOffset: offset,
        }, ctx)
        expect(Buffer.byteLength(raw.output)).toBeLessThanOrEqual(ConversationHistory.MAX_RESPONSE_BYTES)
        const page = JSON.parse(raw.output) as ConversationHistory.ContextResponse
        expect(page.messages).toMatchObject([{
          messageID, text: "正文", offset: 7, attachmentOffset: received.length, attachmentRefCount: files.length,
        }])
        const row = page.messages[0]!
        received.push(...row.attachmentRefs!)
        offset = row.nextAttachmentOffset ?? null
        if (offset !== null) {
          expect(offset).toBe(received.length)
          expect(offset).toBeGreaterThan(row.attachmentOffset!)
        }
      } while (offset !== null)
      expect(received.map(({ filename, url }) => [filename, url])).toEqual(files.map((file) => [file.filename, file.url]))
      expect(ConversationHistory.resolveAttachmentLocator(received.at(-1)!.locator!, projectID).url).toBe(files.at(-1)!.url)
    },
  })
})

test("history reads the same visible fields for short and large structured answers", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Invoice history" })
    const sessionID = session.id
    const first = await persistUserTurn({ sessionID, text: "Locate invoice 31", created: 100 })
    const reply = (parentID: string, created: number, size: number) => persistAssistantTurn({
      sessionID, parentID, created, text: "Invoice reviewed.", cwd: path.join(project.path, "invoice-scope"),
      structured: { trace: "x".repeat(size) }, reasoning: "y".repeat(size),
    })
    const short = await reply(first.messageID, 200, 1)
    const followup = await persistUserTurn({ sessionID, text: "Confirm total", created: 300 })
    const large = await reply(followup.messageID, 400, 256 * 1024)
    await Database.awaitEffectIdle(30_000)
    Database.close()
    using decoded = spyOn(JSON, "parse")
    using parts = spyOn(PartTable.data, "mapFromDriverValue")
    const page = ConversationHistory.readContext({
      sessionID, projectId: Instance.project.id, messageID: large, before: 2, after: 0,
    })
    expect(page).toMatchObject({ hasOlder: true, messages: [
      { messageID: short, role: "assistant", author: "chat", text: "Invoice reviewed." },
      { messageID: followup.messageID, role: "user", text: "Confirm total" },
      { messageID: large, role: "assistant", author: "chat", text: "Invoice reviewed." },
    ] })
    const sizes = decoded.mock.calls.flatMap(([raw]) =>
      typeof raw === "string" && raw.includes("invoice-scope") ? [Buffer.byteLength(raw)] : [])
    expect(sizes).toHaveLength(2)
    expect(sizes[1]).toBe(sizes[0]!)
    expect(parts.mock.results.map(result => result.value)).toEqual(Array(3).fill(expect.objectContaining({ type: "text" })))
  } })
}, 60_000)

test("both history windows use message identity to resolve equal timestamps", async () => {
  await using project = await memoryProject("history-time-ties")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "同刻交接" })
      const turns: { messageID: string; text: string }[] = []
      for (const text of ["first-note", "second-note", "third-note"]) {
        const { messageID } = await persistUserTurn({ sessionID: source.id, created: 1200, text })
        turns.push({ messageID, text })
      }
      // Live appends advance the timestamp. Reproduce historical rows with a preserved tie.
      Database.transaction((db) => {
        db.run(sql`UPDATE message SET time_created = 1200, data = json_set(data, '$.time.created', 1200)
          WHERE session_id = ${source.id}`)
      })
      const [before, target, after] = turns.sort((a, b) => (a.messageID < b.messageID ? -1 : 1))
      const scope = { sessionID: source.id, projectId: Instance.project.id }
      const result = ConversationHistory.readContext({ ...scope, messageID: target!.messageID })
      expect(result?.messages.map(({ messageID, text, timeCreated }) => ({ messageID, text, timeCreated }))).toEqual(
        turns.map((turn) => ({ ...turn, timeCreated: 1200 })),
      )
      const search = (contextWindow: number) =>
        ConversationHistory.search({ ...scope, query: target!.text, contextWindow })
      expect(search(1).results[0]!.context).toMatchObject({
        before: [before],
        after: [after],
        hasOlder: false,
        hasNewer: false,
      })
      expect(search(0).results[0]!.context).toMatchObject({ hasOlder: true, hasNewer: true })
    },
  })
})

test("history_context pages a multi-part correction past 4000 code units without altering the source projection", async () => {
  await using project = await memoryProject("history-long-correction")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "Long transfer note" })
      const head = "清河码头初稿按筐核对。"
      const prefix = head + "\n\n"
      const padding = "甲".repeat(3999 - prefix.length)
      const tail = "🧭…最终更正：改为每周二 08:35 按箱登记。"
      const target = await persistUserTurn({
        sessionID: source.id,
        created: 1000,
        text: head,
        extraParts: [{ type: "text", kind: "user_content", source: "user", text: padding + tail }],
      })
      await persistAssistantTurn({ sessionID: source.id, parentID: target.messageID, text: "确认", created: 1100 })
      const reader = await Session.create({ kind: "assistant", title: "New reader" })
      const ctx = toolContext(reader.id, Instance.project.id)
      const tool = await MemoryTool.init()
      const read = async (targetOffset: number) => {
        const result = await tool.execute(
          {
            action: "history_context",
            sessionID: source.id,
            messageID: target.messageID,
            maxCharsPerMessage: 4000,
            targetOffset,
          },
          ctx,
        )
        expect(Buffer.byteLength(result.output, "utf8")).toBeLessThanOrEqual(ConversationHistory.MAX_RESPONSE_BYTES)
        return JSON.parse(result.output) as ConversationHistory.ContextResponse
      }
      const first = await read(0)
      const firstPage = first.messages.find((message) => message.isTarget)!
      expect(firstPage).toMatchObject({ offset: 0, nextOffset: 3999, truncated: true, text: prefix + padding })
      const last = await read(firstPage.nextOffset!)
      expect(last).toMatchObject({
        hasNewer: true,
        messages: [{ messageID: target.messageID, offset: 3999, nextOffset: null, text: tail }],
      })
      expect(firstPage.text + last.messages[0]!.text).toBe(prefix + padding + tail)
      const continued = await tool.execute({
        action: "history_context", messageID: target.messageID, targetOffset: firstPage.nextOffset!,
      }, ctx)
      expect(JSON.parse(continued.output)).toEqual(last)
      expect(firstPage.totalChars).toBe(3999 + tail.length)
      expect((await read(-tail.length)).messages).toEqual(last.messages)
      expect((await read(4000)).messages[0]).toMatchObject({ offset: 3999, nextOffset: null, text: tail })
      expect((await read(1 - tail.length)).messages[0]).toMatchObject({
        offset: 4001,
        nextOffset: null,
        text: tail.slice(2),
      })
      const search = JSON.parse((await tool.execute({ action: "history_search", query: "清河码头" }, ctx)).output)
      expect(search.results).toMatchObject([
        {
          messageID: target.messageID,
          partID: target.partID,
          textCoverage: "excerpt",
          excerpt: head,
        },
      ])
      const start = "乙".repeat(186) + " password="
      const masked = await persistUserTurn({
        sessionID: source.id,
        created: 1200,
        text: start + "synthetic-test-value 收货登记",
      })
      const page = (targetOffset: number) =>
        ConversationHistory.readContext({
          sessionID: source.id,
          projectId: Instance.project.id,
          messageID: masked.messageID,
          targetOffset,
          before: 0,
          after: 0,
          maxCharsPerMessage: 200,
        })!.messages[0]!
      const firstMasked = page(0)
      const secondMasked = page(firstMasked.nextOffset!)
      expect(firstMasked.text + secondMasked.text).toBe(start + "<redacted> 收货登记")
      expect(secondMasked).toMatchObject({ offset: 200, nextOffset: null, text: "acted> 收货登记" })
    },
  })
})

test("historical hits seek directly into the same sanitized message across text parts", async () => {
  await using project = await memoryProject("history-match-offset")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "不等长手稿" })
      const reader = await Session.create({ kind: "assistant", title: "跨会话查证" })
      const preface = "🧭卷首 浮光别签 921 " + "仓库清点记录。".repeat(970)
      const lead = "𠮷野家 〔"
      const body = "浮光别签 83455〕\n" + "纸样验收及清点。".repeat(30) + "末条 61277"
      const first = await persistUserTurn({
        sessionID: source.id,
        created: 1000,
        text: "  " + preface + lead + body + "  ",
      })
      const second = await persistUserTurn({
        sessionID: source.id,
        created: 1100,
        text: preface + " credential=synthetic-probe  ",
        extraParts: [
          { type: "text", kind: "context", source: "system", text: "宿主信息" },
          { type: "file", mime: "text/csv", filename: "留样.csv", url: "file:///public/probe.csv" },
          { type: "text", text: "\n  " + lead + body + "\t" },
        ],
      })
      const tool = await MemoryTool.init()
      const ctx = toolContext(reader.id, Instance.project.id)
      const raw = await tool.execute({ action: "history_search", query: "浮光别签 83455", contextWindow: 0 }, ctx)
      const { results } = JSON.parse(raw.output) as ConversationHistory.SearchResponse
      for (const [turn, prefix] of [
        [first, preface],
        [second, preface + " credential=<redacted>\n\n"],
      ] as const) {
        const hit = results.find((item) => item.messageID === turn.messageID)!
        const offset = prefix.length + lead.length
        expect(hit).toMatchObject({ textCoverage: "excerpt", matchOffset: offset, totalChars: offset + body.length })
        const page = await tool.execute(
          {
            action: "history_context",
            sessionID: hit.sessionID,
            messageID: hit.messageID,
            targetOffset: hit.matchOffset,
          },
          ctx,
        )
        expect(JSON.parse(page.output).messages).toMatchObject([
          { messageID: turn.messageID, offset, nextOffset: null, text: body },
        ])
      }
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
      const edit = {
        id: turn.partID,
        messageID: turn.messageID,
        sessionID: archivedSession.id,
        type: "text" as const,
        text: "修订后关键字 beta_marker_更新",
      }
      const updates: Message.Part[] = []
      const stop = Bus.subscribe(Message.Event.PartUpdated, ({ properties: { part } }) => {
        if (part.id === edit.id) updates.push(part)
      })
      try {
        await Session.updatePart(edit)
        expect(updates).toMatchObject([edit])
      } finally {
        stop()
      }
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
        (await tool.execute({ action: "history_search", query: "beta_marker", excludeCurrentSession: true }, ctx))
          .output,
      ) as ConversationHistory.SearchResponse
      expect(excludedCurrent.results.map((item) => ({ sessionID: item.sessionID, messageID: item.messageID }))).toEqual(
        [{ sessionID: activeSession.id, messageID: activeTurn.messageID }],
      )

      const readByID = async () =>
        JSON.parse((await tool.execute({ action: "history_context", messageID: turn.messageID }, ctx)).output)
      expect(await readByID()).toMatchObject({
        session: { id: archivedSession.id, archived: true },
        messages: [{ messageID: turn.messageID, text: "修订后关键字 beta_marker_更新" }],
      })
      await Session.removeMessage({ sessionID: archivedSession.id, messageID: turn.messageID })
      expect(await readByID()).toEqual({ error: `Historical message ${turn.messageID} not found in this Project` })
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
      expect(tightContext.messages[0]).toMatchObject({
        offset: 0, nextOffset: 200, text: "budget_probe_turn_10 ".padEnd(200, "x"),
      })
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
        (
          await tool.execute(
            { action: "history_search", query: "nai\u0308ve re\u0301sume\u0301", contextWindow: 0 },
            ctx,
          )
        ).output,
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

test("historical tools return complete budgeted JSON with explicit long-title previews and original identities", async () => {
  await using project = await memoryProject("history-title-metadata-budget")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const title = `海岬482 / ${"公开交付记录 😀 ".repeat(4000)}`
      const session = await Session.create({ kind: "assistant", title })
      const text = "海岬482交付要求：PDF原件、CSV数据。"
      const target = await persistUserTurn({ sessionID: session.id, text, created: 8000 })
      const active = await Session.create({ kind: "assistant", title: "核查历史交付" })
      const tool = await MemoryTool.init()
      const ctx = toolContext(active.id, Instance.project.id)
      const searchRaw = await tool.execute(
        { action: "history_search", query: "海岬482", excludeCurrentSession: true, contextWindow: 0 },
        ctx,
      )
      const search = JSON.parse(searchRaw.output) as ConversationHistory.SearchResponse
      expect(Buffer.byteLength(searchRaw.output, "utf8")).toBeLessThanOrEqual(ConversationHistory.MAX_RESPONSE_BYTES)
      expect(search).toMatchObject({
        authority: "historical_evidence_only",
        results: [
          {
            sessionID: session.id,
            messageID: target.messageID,
            partID: target.partID,
            citation: `history:${session.id}/${target.messageID}`,
            sessionTitleTruncated: true,
            sessionTitleTotalChars: title.trim().length,
          },
        ],
      })
      expect(search.results[0]!.sessionTitle.length).toBeLessThanOrEqual(200)
      expect(search.results[0]!.sessionTitle.isWellFormed()).toBe(true)
      expect(search.results[0]!.sessionTitle.endsWith("…")).toBe(true)
      const contextRaw = await tool.execute(
        { action: "history_context", sessionID: session.id, messageID: target.messageID, before: 0, after: 0 },
        ctx,
      )
      const context = JSON.parse(contextRaw.output) as ConversationHistory.ContextResponse
      expect(Buffer.byteLength(contextRaw.output, "utf8")).toBeLessThanOrEqual(ConversationHistory.MAX_RESPONSE_BYTES)
      expect(context).toMatchObject({
        authority: "historical_evidence_only",
        targetMessageID: target.messageID,
        hasOlder: false,
        hasNewer: false,
        session: { id: session.id, titleTruncated: true, titleTotalChars: title.trim().length },
        messages: [{ messageID: target.messageID, isTarget: true, text, truncated: false }],
      })
      expect(context.session.title).toBe(search.results[0]!.sessionTitle)
      expect((await Session.get(session.id)).title).toBe(title)
    },
  })
})

test("history metadata budget fits escaped attachment and tool previews while preserving target text and canonical rows", async () => {
  await using project = await memoryProject("history-variable-metadata-budget")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "元数据预算" })
      const user = await persistUserTurn({
        sessionID: session.id,
        text: "metadata_probe 保留PDF原件和CSV数据",
        created: 9000,
      })
      const author = '公开作者😀\\"'.repeat(6000)
      const names = Array.from({ length: 240 }, (_, index) => `public_${index}_😀\\\"${"工具".repeat(140)}`)
      const labels = Array.from({ length: 10 }, (_, index) => `公开附件${index}_😀\\\"${"数据".repeat(450)}.csv`)
      const assistant = await persistAssistantTurn({
        sessionID: session.id,
        parentID: user.messageID,
        text: "明确答复：PDF原件、CSV数据。",
        author,
        toolNames: names,
        attachments: labels,
        created: 9010,
      })
      const rows = () =>
        Database.use((db) => db.all(sql`SELECT * FROM part WHERE message_id = ${assistant} ORDER BY id`))
      const original = rows()
      const tool = await MemoryTool.init(),
        ctx = toolContext(session.id, Instance.project.id)
      const raw = await tool.execute(
        {
          action: "history_context",
          sessionID: session.id,
          messageID: assistant,
          before: 1,
          after: 0,
          maxCharsPerMessage: 4000,
        },
        ctx,
      )
      const response = JSON.parse(raw.output) as ConversationHistory.ContextResponse
      expect(Buffer.byteLength(raw.output, "utf8")).toBeLessThanOrEqual(ConversationHistory.MAX_RESPONSE_BYTES)
      const target = response.messages.find((message) => message.isTarget)!
      expect(target).toMatchObject({
        messageID: assistant,
        text: "明确答复：PDF原件、CSV数据。",
        metadataTruncated: true,
        authorTotalChars: author.length,
        attachmentCount: labels.length,
        toolNameCount: names.length,
      })
      expect(target.author.isWellFormed()).toBe(true)
      expect(target.attachments!.length).toBeGreaterThan(0)
      expect(target.toolNames!.length).toBeGreaterThan(0)
      for (const [previews, originals] of [
        [target.attachments!, labels],
        [target.toolNames!, names],
      ])
        for (const [index, preview] of previews.entries()) {
          expect(preview.isWellFormed()).toBe(true)
          expect(originals[index]!.startsWith(preview.endsWith("…") ? preview.slice(0, -1) : preview)).toBe(true)
        }
      const searchRaw = await tool.execute({ action: "history_search", query: "metadata_probe", contextWindow: 1 }, ctx)
      const search = JSON.parse(searchRaw.output) as ConversationHistory.SearchResponse
      expect(Buffer.byteLength(searchRaw.output, "utf8")).toBeLessThanOrEqual(ConversationHistory.MAX_RESPONSE_BYTES)
      expect(search.results[0]).toMatchObject({
        messageID: user.messageID,
        partID: user.partID,
        citation: `history:${session.id}/${user.messageID}`,
        context: {
          after: [
            {
              messageID: assistant,
              text: "明确答复：PDF原件、CSV数据。",
              metadataTruncated: true,
              attachmentCount: labels.length,
              toolNameCount: names.length,
            },
          ],
        },
      })
      expect(rows()).toEqual(original)
    },
  })
})

test("history context reserves final false flags at the exact page boundary and continues with original neighbors", async () => {
  await using project = await memoryProject("history-final-flags-budget")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "final flags budget" })
      const turns: Awaited<ReturnType<typeof persistUserTurn>>[] = []
      for (let index = 0; index < 9; index++)
        turns.push(
          await persistUserTurn({
            sessionID: session.id,
            text: "x".repeat(index === 7 ? 1000 : 3900),
            created: 10000 + index,
          }),
        )
      const base = ConversationHistory.readContext({
        projectId: Instance.project.id,
        sessionID: session.id,
        messageID: turns[0]!.messageID,
        before: 0,
        after: 7,
        maxCharsPerMessage: 4000,
      })!
      expect(base.messages.map((message) => message.messageID)).toEqual(turns.slice(0, 8).map((turn) => turn.messageID))
      const reservedBytes = Buffer.byteLength(
        JSON.stringify({ ...base, hasOlder: true, hasNewer: true, truncated: true }),
        "utf8",
      )
      const boundaryText = "x".repeat(1000 + ConversationHistory.MAX_RESPONSE_BYTES - reservedBytes)
      expect(boundaryText.length).toBeGreaterThan(1000)
      expect(boundaryText.length).toBeLessThanOrEqual(4000)
      await Session.updatePart({
        id: turns[7]!.partID,
        sessionID: session.id,
        messageID: turns[7]!.messageID,
        type: "text",
        text: boundaryText,
      })
      const tool = await MemoryTool.init(),
        ctx = toolContext(session.id, Instance.project.id)
      const raw = await tool.execute(
        {
          action: "history_context",
          sessionID: session.id,
          messageID: turns[0]!.messageID,
          before: 0,
          after: 8,
          maxCharsPerMessage: 4000,
        },
        ctx,
      )
      const page = JSON.parse(raw.output) as ConversationHistory.ContextResponse
      expect(Buffer.byteLength(raw.output, "utf8")).toBeLessThanOrEqual(ConversationHistory.MAX_RESPONSE_BYTES)
      expect(page).toMatchObject({
        hasOlder: false,
        hasNewer: true,
        truncated: true,
        targetMessageID: turns[0]!.messageID,
        newestMessageID: turns[6]!.messageID,
      })
      expect(page.messages.map((message) => message.messageID)).toEqual(turns.slice(0, 7).map((turn) => turn.messageID))
      const next = ConversationHistory.readContext({
        projectId: Instance.project.id,
        sessionID: session.id,
        messageID: turns[7]!.messageID,
        before: 0,
        after: 1,
        maxCharsPerMessage: 4000,
      })!
      expect(next).toMatchObject({ hasOlder: true, hasNewer: false, targetMessageID: turns[7]!.messageID })
      expect(next.messages.map((message) => ({ id: message.messageID, text: message.text }))).toEqual([
        { id: turns[7]!.messageID, text: boundaryText },
        { id: turns[8]!.messageID, text: "x".repeat(3900) },
      ])
    },
  })
})
