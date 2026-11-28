import { afterEach, expect, test } from "bun:test"
import { Memory } from "../../src/memory"
import { Instance } from "../../src/project/instance"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

const original = "已通过正式Office交付北仓类型状态结算.xlsx；最终交付PDF。N07金额为空；N03、N08为数字零。"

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
      expect(Memory.getChunksInProject({ projectId, fileId: file.id }).map(({ content }) => content)).toEqual([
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
