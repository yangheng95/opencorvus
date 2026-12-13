import { afterEach, expect, test } from "bun:test"
import { Memory } from "../../src/memory"
import { Instance } from "../../src/project/instance"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(resetMemoryDatabase)

test("title-only matches return the canonical file, original passage and original title excerpt", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const title = "类型状态结算工作簿已核验交付：𠮷野家 café  原件"
      const content = "北仓实际8行，7个数值，净额17.65；空金额保持空白。"
      const file = Memory.writeFile({ projectId, title, content, source: "user", kind: "episode" })
      for (const query of ["类型状态结算工作簿已核验交付", "工作簿", "𠮷野家", "CAFE 原件"]) {
        const chunks = Memory.search({ projectId, query })
        expect(chunks.map(({ fileId, fileTitle, content }) => ({ fileId, fileTitle, content }))).toEqual([
          { fileId: file.id, fileTitle: title, content },
        ])
        expect(
          Memory.search({ projectId, query, resultUnit: "file" }).map(({ fileId, excerpt }) => ({ fileId, excerpt })),
        ).toEqual([{ fileId: file.id, excerpt: title }])
      }
      expect(Memory.readFileInProject({ projectId, fileId: file.id })!.chunks.map(({ content }) => content)).toEqual([content])
    },
  })
})

test("conjunctive terms may match title and body while the excerpt shows the original body match", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const content = "北仓原件核对：café  intakeledger，空白与数字零分开。"
      const file = Memory.writeFile({ projectId, title: "类型状态工作簿交付", content, source: "user" })
      expect(
        Memory.search({ projectId, query: "工作簿 北仓 CAFE", resultUnit: "file" }).map(
          ({ fileId, content, excerpt }) => ({ fileId, content, excerpt }),
        ),
      ).toEqual([{ fileId: file.id, content, excerpt: content }])
    },
  })
})

test("a phrase selects a genuine same-column occurrence across separate title and body fields", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      Memory.writeFile({ projectId, title: "已交付", content: "原件待查看。", source: "user" })
      const file = Memory.writeFile({ projectId, title: "交付原件", content: "真实连词出现在标题。", source: "user" })
      expect(Memory.search({ projectId, query: "交付原" }).map(({ fileId }) => fileId)).toEqual([file.id])
    },
  })
})

test("keyed title replacement and direct chunk writes both index the current canonical title", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      const file = Memory.writeFile({
        projectId,
        title: "第一轮交接",
        content: "原文。",
        source: "user",
        key: "title-owner",
      })
      const updated = Memory.writeFile({
        projectId,
        title: "核验后正式交接",
        content: "本次完整原文。",
        source: "user",
        key: "title-owner",
      })
      expect(updated.id).toBe(file.id)
      expect(
        Memory.search({ projectId, query: "核验后正式交接" }).map(({ fileId, content }) => ({ fileId, content })),
      ).toEqual([{ fileId: file.id, content: "本次完整原文。" }])
      Memory.writeChunks(file.id, projectId, "直接写入的当前正文。")
      expect(
        Memory.search({ projectId, query: "核验后正式交接", resultUnit: "file" }).map(
          ({ fileId, content, excerpt }) => ({ fileId, content, excerpt }),
        ),
      ).toEqual([{ fileId: file.id, content: "直接写入的当前正文。", excerpt: "核验后正式交接" }])
    },
  })
})

test("title results retain project, source and kind ownership and admit distinct files before limiting", async () => {
  await using project = await memoryProject("title-current")
  await using other = await memoryProject("title-other")
  await Instance.provide({
    directory: other.path,
    fn: async () => {
      Memory.writeFile({ projectId: Instance.project.id, title: "共同标题", content: "另一个项目。", source: "user" })
    },
  })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectId = Instance.project.id
      Memory.writeFile({ projectId, title: "共同标题", content: "Agent正文。", source: "agent", kind: "note" })
      Memory.writeFile({ projectId, title: "共同标题", content: "用户事件。", source: "user", kind: "episode" })
      const first = Memory.writeFile({
        projectId,
        title: "共同标题：长记录",
        content: "## 第一段\n甲。\n## 第二段\n乙。\n## 第三段\n丙。",
        source: "user",
        kind: "note",
      })
      const second = Memory.writeFile({
        projectId,
        title: "共同标题：短记录",
        content: "唯一正文。",
        source: "user",
        kind: "note",
      })
      expect(
        Memory.search({
          projectId,
          query: "共同标题",
          resultUnit: "file",
          limit: 2,
          sources: ["user"],
          kinds: ["note"],
        })
          .map(({ fileId }) => fileId)
          .sort(),
      ).toEqual([first.id, second.id].sort())
      expect(
        Memory.search({ projectId, query: "共同标题", sources: ["user"], kinds: ["note"] })
          .map(({ content }) => content)
          .sort(),
      ).toEqual(["## 第一段\n甲。", "## 第二段\n乙。", "## 第三段\n丙。", "唯一正文。"].sort())
    },
  })
})
