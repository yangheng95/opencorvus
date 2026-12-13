import { afterEach, expect, test } from "bun:test"
import { createAgentContextToolFactory, prefetchContext } from "../../src/agent/context-tools"
import { Memory } from "../../src/memory"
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
