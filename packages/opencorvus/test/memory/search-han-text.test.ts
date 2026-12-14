import { afterEach, expect, test } from "bun:test"
import { createAgentContextToolFactory, prefetchContext } from "../../src/agent/context-tools"
import { Memory } from "../../src/memory"
import { ProjectMemory } from "../../src/memory/project-memory"
import { insertEntry } from "../../src/memory/project-memory-entry"
import { projectDocumentExcerpt } from "../../src/memory/search-text"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { Database, sql } from "../../src/storage/db"
import { Server } from "../../src/server/server"
import { MemoryTool } from "../../src/tool/memory"
import { Tool } from "../../src/tool/tool"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const original = "已通过正式Office交付北仓类型状态结算.xlsx；最终交付PDF。N07金额为空；N03、N08为数字零。"

test("full memory reads retain the writer's section order across all readers", async () => {
  await using project = await memoryProject("memory-order")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const content = "## 原约定\n周一签收。\n\n## 第一次更正\n改周二。\n\n## 当前约定\n现改为周四。"
      const file = Memory.writeFile({ projectId, source: "user", title: "交接历史", content })
      const session = await Session.create({ kind: "assistant", title: "Read correction chronology" })
      const memory = await MemoryTool.init()
      const stage = createAgentContextToolFactory(project.path).materializeExact("memory")!
      const previous = Database.use((db) =>
        db.get<{ reverse_unordered_selects: number }>(sql`PRAGMA reverse_unordered_selects`),
      )
      try {
        Database.use((db) => db.run(sql`PRAGMA reverse_unordered_selects = ON`))
        const args = { action: "get", fileId: file.id } as const
        const response = await memory.execute(args, {
          sessionID: session.id, messageID: "", agent: "work", abort: new AbortController().signal,
          messages: [], metadata() {}, executionSurface: Tool.executionSurface(["memory"], []),
        })
        expect(JSON.parse(response.output)).toMatchObject({ fileId: file.id, title: file.title, text: content })
        const stageResult = await stage.execute!(args as never, { toolCallId: "history-review", messages: [] })
        expect(stageResult).toContain(content)
        const panel = await Server.App().request(`/panel/knowledge/memory/${file.id}`, {
          headers: { "x-opencorvus-directory": project.path },
        })
        expect(await panel.json()).toMatchObject({ file: { id: file.id, title: file.title }, content })
      } finally {
        Database.use((db) => db.run(previous?.reverse_unordered_selects
          ? sql`PRAGMA reverse_unordered_selects = ON`
          : sql`PRAGMA reverse_unordered_selects = OFF`))
      }
    },
  })
})

test("decomposed filename queries keep accented words intact in search and stage prefetch", async () => {
  await using project = await memoryProject("accented-filename")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const filename = "dépôt-Zürich.xlsx"
      const content = `入库凭据 ${filename} 存放于南桥卷。`
      const file = Memory.writeFile({ projectId, source: "user", title: "凭据目录", content })
      const query = filename.normalize("NFD")
      for (const resultUnit of ["chunk", "file"] as const) {
        expect(Memory.search({ projectId, query, resultUnit })).toMatchObject([{ fileId: file.id, content }])
      }
      expect(prefetchContext(query, "")).toContain(content)
      expect(Memory.recall({ projectId, query: query + " monthly report" })).toMatchObject([{ fileId: file.id, content }])
    },
  })
})

test("the real writer and index recover whole filenames, short Han phrases and mixed text with original passages", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const file = Memory.writeFile({ projectId, source: "user", title: "原交付记录", content: original })
      for (const query of [
        "北仓类型状态结算.xlsx 交付 最终 PDF",
        "北仓类型状态结算.xlsx",
        "交付",
        "最终",
        "结算",
        "空",
        "N07金额",
      ]) {
        expect(Memory.search({ projectId, query }).map(({ fileId, content }) => ({ fileId, content }))).toEqual([
          { fileId: file.id, content: original },
        ])
      }
      const result = Memory.search({ projectId, query: "数字零", resultUnit: "file" })
      expect(result.map(({ fileId, content }) => ({ fileId, content }))).toEqual([
        { fileId: file.id, content: original },
      ])
      expect(result[0]!.excerpt).toContain("N03、N08为数字零")
      expect(Memory.readFileInProject({ projectId, fileId: file.id })!.chunks.map(({ content }) => content)).toEqual([
        original,
      ])
    },
  })
})

test("conjunctive phrases, source and kind filtering select the exact current project file", async () => {
  await using project = await memoryProject("han-scope-current")
  await using other = await memoryProject("han-scope-other")
  await Instance.provide({
    directory: other.path,
    fn: async () => {
      Memory.writeFile({
        projectId: Instance.project.id,
        title: "Other owner",
        source: "user",
        kind: "fact",
        content: original,
      })
    },
  })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      Memory.writeFile({
        projectId,
        title: "Partial record",
        source: "user",
        kind: "fact",
        content: "交付北仓类型状态结算.xlsx；预备记录。",
      })
      Memory.writeFile({ projectId, title: "Agent record", source: "agent", kind: "fact", content: original })
      Memory.writeFile({ projectId, title: "Ordinary note", source: "user", kind: "note", content: original })
      const expected = Memory.writeFile({
        projectId,
        title: "Correct original",
        source: "user",
        kind: "fact",
        content: original,
      })
      expect(
        Memory.search({
          projectId,
          query: "北仓类型状态结算.xlsx 最终 PDF",
          kinds: ["fact"],
          sources: ["user"],
          resultUnit: "file",
        }).map(({ fileId, content, kind, source }) => ({ fileId, content, kind, source })),
      ).toEqual([{ fileId: expected.id, content: original, kind: "fact", source: "user" }])
    },
  })
})

test("a keyed production update keeps its identity and serves the current Han index and original content", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const first = Memory.writeFile({
        projectId,
        source: "user",
        title: "初始结算",
        key: "han-handoff",
        content: original,
      })
      const content = "新一轮复核结算已通过，保留源字节与数字零口径。"
      const updated = Memory.writeFile({ projectId, source: "user", title: "当前结算", key: "han-handoff", content })
      expect(updated.id).toBe(first.id)
      expect(
        Memory.search({ projectId, query: "复核结算 数字零" }).map(({ fileId, fileTitle, content }) => ({
          fileId,
          fileTitle,
          content,
        })),
      ).toEqual([{ fileId: first.id, fileTitle: "当前结算", content }])
    },
  })
})

test("project evidence locates distinct words, reports further sections and preserves original offsets", () => {
  const prefix = "# Shipping cart\n\n## Artist\n\nCartography\n\n"
  const first = "## Art\n\nOriginal handling instructions."
  const markdown = prefix + first + "\n\n## Revised art\n\nSigned and received."
  expect(projectDocumentExcerpt(markdown, "art")).toMatchObject({
    offset: prefix.length, excerpt: first, matchingSections: 2, partialSection: false,
  })
  expect(projectDocumentExcerpt(markdown, "art signed")).toMatchObject({
    offset: markdown.indexOf("## Revised"), excerpt: "## Revised art\n\nSigned and received.", matchingSections: 1,
  })
})

test("nearby headings preserve a continuous passage and prefer a complete local match", () => {
  const prefix = "# Dispatch\r\n\r\n## Atlas\r\n温控回执缺失待核。\r\n\r\n"
  const weekend = "## 周末验单\r\n签收十分钟内可补交。"
  const combined = prefix.slice(prefix.indexOf("## Atlas")) + weekend
  const query = "周末验单 ATLAS 温控回执 Atlas"
  expect(projectDocumentExcerpt(prefix + weekend, query)).toEqual({
    offset: prefix.indexOf("## Atlas"), excerpt: combined, spannedSections: 2,
    matchingSections: 0, partialSection: false,
  })
  const amendment = "## Atlas 周末验单\n温控回执在签收五分钟内可补交。"
  const updated = prefix + weekend + "\n\n" + amendment
  expect(projectDocumentExcerpt(updated, query)).toEqual({
    offset: updated.indexOf(amendment), excerpt: amendment, spannedSections: 1,
    matchingSections: 1, partialSection: false,
  })
})

test("a bounded cross-section excerpt retains whole phrases and the original Unicode offsets", () => {
  const opening = "## 交接\n" + "🙂".repeat(390)
  const paired = "𠮷野港" + "。".repeat(670) + "\n\n## 回执\n" + "re\u0301sume\u0301.xlsx"
  const text = opening + paired + "🙂".repeat(390)
  const match = projectDocumentExcerpt(text, "RÉSUMÉ.xlsx 𠮷野港")!
  expect(match).toMatchObject({ spannedSections: 2, partialSection: true })
  expect(match.excerpt).toContain(paired)
  expect(match.excerpt.length).toBeLessThanOrEqual(700)
  expect(text.slice(match.offset, match.offset + match.excerpt.length)).toBe(match.excerpt)
  expect(Buffer.from(match.excerpt).toString("utf8")).toBe(match.excerpt)
})

test("the shortest section range wins and each Han phrase has a single source section", () => {
  const earlier = "# 北仓 周日 温控\n\n## 回执\n周一。\n\n## 温控回执\n常规。\n\n## 库房\n西门。\n\n"
  const adjacent = "## 北仓\n周日。\n\n## 温控回执\n延长五分钟。"
  const markdown = earlier + adjacent
  expect(projectDocumentExcerpt(markdown, "北仓 温控回执 周日")).toEqual({
    offset: earlier.length, excerpt: adjacent, spannedSections: 2,
    matchingSections: 0, partialSection: false,
  })
})

test("document matches are located before clipping even across distant words or a partial lookalike", () => {
  const paired = "结转" + "○".repeat(456) + "印章核验"
  const text = "空".repeat(326) + paired + "余".repeat(400)
  const distant = projectDocumentExcerpt(text, "结转 印章核验")
  expect(distant?.excerpt).toContain(paired)
  expect(distant?.excerpt.length).toBeLessThanOrEqual(700)
  const similar = "a ".repeat(348) + " artist" + " ... ".repeat(31) + " art accepted."
  expect(projectDocumentExcerpt(similar, "art")?.excerpt).toContain("art accepted.")
})

test("an open conversation reads the current Project handoff alongside the original keyed note", async () => {
  await using project = await memoryProject("handoff")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const reader = await Session.create({ kind: "assistant", title: "Open conversation" })
      const writer = await Session.create({ kind: "assistant", title: "Progress report" })
      const tool = await MemoryTool.init()
      const search = async (query: string) => {
        const result = await tool.execute({ action: "search", query }, {
          sessionID: reader.id, messageID: "", agent: "work", abort: new AbortController().signal,
          messages: [], metadata() {}, executionSurface: Tool.executionSurface(["memory"], []),
        })
        return JSON.parse(result.output)
      }
      const old = "海岬清册由松林组负责，等待回单。"
      const note = Memory.writeFile({
        projectId: projectID, source: "agent", title: "海岬清册", content: old, key: "handoff", kind: "fact",
      })
      const result = { fileId: note.id, textCoverage: "full_file", snippet: old }
      expect((await search("海岬清册")).results).toMatchObject([result])
      const publish = (revision: number, markdown: string) => Database.immediateTransaction((db) => {
        const occurrenceID = `handoff-${revision}`
        insertEntry(db, {
          version: 1, projectID, occurrenceKind: "message", occurrenceID,
          ownerKind: "conversation", ownerID: writer.id, sessionID: writer.id,
          ownerNameAtCapture: writer.title, surface: "session.prompt", timeCreated: Date.now(),
          text: markdown, attachments: [], context: [],
        })
        ProjectMemory.beginOrganizerAttemptInTransaction(db, { projectID, leaseID: occurrenceID, expectedRevision: revision })
        ProjectMemory.commitOrganizationInTransaction(db, {
          projectID, leaseID: occurrenceID, baseRevision: revision, coveredOccurrenceIDs: [occurrenceID], markdown,
        })
      })
      const handoff = "## 海岬清册\n\n回单已到。只剩装订，青禾组等封签。"
      const prefix = "# 记忆\n\n## 原始资料\n\n其他项目记录。\n\n"
      publish(0, prefix + handoff + "\n\n## 另一事项\n\n北台。")
      expect(await search("海岬清册")).toMatchObject({
        results: [result],
        projectDocument: { filename: "MEMORY.MD", revision: 1, offset: prefix.length, excerpt: handoff },
      })
      const latest = "## 海岬清册\n\n装订已完成，已结案。"
      const evidence = "𠮷野港交割单 re\u0301sume\u0301.xlsx 已签收。"
      const markdown = prefix + latest + "\n\n## 清单\n" + "🙂".repeat(800) + evidence
      publish(1, markdown)
      expect(await search("海岬清册")).toMatchObject({
        results: [result], projectDocument: { revision: 2, excerpt: latest },
      })
      const page = await search("𠮷野港 RÉSUMÉ.xlsx")
      expect(page.projectDocument).toMatchObject({ scope: "project", revision: 2, matchingSections: 1, partialSection: true })
      expect(page.projectDocument.excerpt).toContain(evidence)
      expect(page.projectDocument.excerpt.length).toBeLessThanOrEqual(700)
      const stored = ProjectMemory.read(projectID).content
      const { offset, excerpt } = page.projectDocument
      expect(stored.slice(offset, offset + excerpt.length)).toBe(excerpt)
      expect(Buffer.from(excerpt, "utf8").toString("utf8")).toBe(excerpt)
      const current = "# 交接表\n\n缺回单待核。\n\n## 周末交付\n海岬清册由周组验单。"
      publish(2, current)
      expect(await search("交接表 海岬清册 缺回单")).toMatchObject({
        projectDocument: {
          scope: "project", filename: "MEMORY.MD", revision: 3,
          offset: 0, excerpt: current, spannedSections: 2, partialSection: false,
        },
      })
    },
  })
})

test("a late native match reaches the memory tool, stage reader and task prefetch", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const evidence = "𠮷野泊位由琥珀组六号负责，核验数为 893 箱。"
      const content = Array.from({ length: 72 }, (_, i) => `第${i + 1}段已经登记箱号和班次。`).join("") + evidence
      const file = Memory.writeFile({ projectId, source: "user", title: "航线分段验收", content })
      const session = await Session.create({ kind: "assistant", title: "Review the current berth" })
      const context: Tool.Context = {
        sessionID: session.id, messageID: "", agent: "work", abort: new AbortController().signal,
        messages: [], metadata() {}, executionSurface: Tool.executionSurface(["memory"], []),
      }
      const memory = await MemoryTool.init()
      const query = "𠮷野泊位"
      const response = await memory.execute({ action: "search", query }, context)
      const [hit] = JSON.parse(response.output).results
      expect(hit.fileId).toBe(file.id)
      expect(hit.textCoverage).toBe("excerpt")
      expect(hit.snippet).toContain(evidence)
      expect(hit.snippet.length).toBeLessThanOrEqual(700)
      const stage = createAgentContextToolFactory(project.path).materializeExact("memory")!
      const result = await stage.execute!(
        { action: "search", query, maxResults: 3, minScore: 0.1 } as never,
        { toolCallId: "berth-review", messages: [] },
      )
      expect(result).toContain(evidence)
      expect(result).toContain("excerpt")
      expect(prefetchContext(query, "")).toContain(evidence)
      const read = await memory.execute({ action: "get", fileId: hit.fileId }, context)
      expect(JSON.parse(read.output).text).toBe(content)
      const byTitle = await memory.execute({ action: "search", query: "航线分段验收" }, context)
      expect(prefetchContext("航线分段验收", "")).toContain(`航线分段验收: ${content.slice(0, 219)}…`)
      expect(JSON.parse(byTitle.output).results[0]).toMatchObject({
        fileTitle: "航线分段验收", textCoverage: "excerpt", snippet: content.slice(0, 699) + "…",
      })
      const handoff = "## 复核\n码头核对为十一箱。"
      const complete = handoff + "\n\n## 归档\n后续以二次复点数为准。"
      const multi = Memory.writeFile({ projectId, source: "user", title: "记录册", content: complete })
      const oneSection = await memory.execute({ action: "search", query: "码头核对", maxResults: 1 }, context)
      expect(JSON.parse(oneSection.output).results).toMatchObject([
        { fileId: multi.id, snippet: handoff, textCoverage: "excerpt" },
      ])
      const full = await memory.execute({ action: "get", fileId: multi.id }, context)
      expect(JSON.parse(full.output).text).toBe(complete)
      const short = Memory.writeFile({ projectId, source: "user", title: "黄桥库", content: "点收完毕。" })
      const shortHit = await memory.execute({ action: "search", query: "黄桥库" }, context)
      expect(JSON.parse(shortHit.output).results).toMatchObject([
        { fileId: short.id, snippet: "点收完毕。", textCoverage: "full_file" },
      ])
      const stageFull = await stage.execute!(
        { action: "search", query: "黄桥库", maxResults: 1, minScore: 0.1 } as never,
        { toolCallId: "title-review", messages: [] },
      )
      expect(stageFull).toContain("full_file")
    },
  })
})

test("native matching keeps accented spelling, authored spacing and supplementary Han in original excerpts", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const content =
        "Keep the signed checklist at the receiving desk. ".repeat(15) +
        "🧮 𠮷野家复核：café intakeledger   最终交付原件。"
      const file = Memory.writeFile({ projectId, source: "user", title: "原始复核", content })
      for (const query of ["CAFE intakeledger", "𠮷野家", "最终交付"]) {
        const result = Memory.search({ projectId, query, resultUnit: "file" })
        expect(result.map(({ fileId, content }) => ({ fileId, content }))).toEqual([{ fileId: file.id, content }])
        expect(result[0]!.excerpt).toContain("𠮷野家复核：café intakeledger   最终交付原件。")
      }
    },
  })
})
