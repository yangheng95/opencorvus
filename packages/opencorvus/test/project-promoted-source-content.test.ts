import { afterAll, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { randomUUID } from "node:crypto"
import { File } from "../src/file"
import { Instance } from "../src/project/instance"
import { ImplicitProject } from "../src/project/implicit-project"
import { Project } from "../src/project/project"
import { ProjectTable } from "../src/project/project.sql"
import { PromotionJournal } from "../src/project/promotion-journal"
import { Session } from "../src/session"
import { SessionTable } from "../src/session/session.sql"
import { Database, eq } from "../src/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("committed project promotion reads historical sources at the published location after reopening", async () => {
  await using parent = await memoryProject("promoted-source-parent")
  const anonymous = await ImplicitProject.create()
  const relative = path.join("资料", "说明.txt")
  const historicalPath = path.join(anonymous.directory, relative)
  const content = "项目整理\r\n记录编号：824\n"
  await fs.mkdir(path.dirname(historicalPath), { recursive: true })
  await fs.writeFile(historicalPath, content)
  const promoted = await Instance.provide({
    directory: anonymous.directory,
    fn: () => ImplicitProject.promote({
      project: anonymous.project,
      name: "named sources",
      destinationParent: parent.path,
      beforeMove: () => Instance.dispose(),
    }),
  })
  const publishedPath = path.join(promoted.directory, relative)
  expect(await fs.readFile(publishedPath, "utf8")).toBe(content)
  // A new resource at the old address must not determine the cited project's bytes.
  await fs.mkdir(path.dirname(historicalPath), { recursive: true })
  await fs.writeFile(historicalPath, "a different file at the old address\n")
  await Instance.provide({ directory: promoted.directory, fn: async () => {
    expect(await File.readSource(historicalPath)).toEqual({ type: "text", content })
    const authority = {
      projectID: Instance.project.id,
      projectGeneration: Instance.projectGeneration,
      worktree: Instance.worktree,
      file: historicalPath,
    }
    expect(await PromotionJournal.resolveSourcePath(authority)).toBe(publishedPath)
    for (const current of [
      { ...authority, projectID: "another-project" },
      { ...authority, projectGeneration: randomUUID() },
      { ...authority, worktree: parent.path },
      { ...authority, file: anonymous.directory + "-sibling/说明.txt" },
    ]) expect(await PromotionJournal.resolveSourcePath(current)).toBe(current.file)
  } })
  await Instance.disposeAll()
  await Instance.provide({ directory: promoted.directory, fn: async () => {
    expect(await File.readSource(historicalPath)).toEqual({ type: "text", content })
    expect(await File.readSource(publishedPath)).toEqual({ type: "text", content })
  } })
}, 60_000)

test("a rolled back publication reads its restored source and retains the rollback receipt", async () => {
  await using parent = await memoryProject("rolled-back-source-parent")
  const anonymous = await ImplicitProject.create()
  const source = path.join(anonymous.directory, "source.txt")
  const content = "restored source bytes\n"
  await fs.writeFile(source, content)
  const failure = new Error("source publication interrupted after preparation")
  {
    using hook = ImplicitProject.PromotionTestHooks.installAfterPrepared(() => { throw failure })
    await expect(Instance.provide({
      directory: anonymous.directory,
      fn: () => ImplicitProject.promote({
        project: anonymous.project,
        name: "rolled-back sources",
        destinationParent: parent.path,
        beforeMove: () => Instance.dispose(),
      }),
    })).rejects.toBe(failure)
  }
  const receipt = (await PromotionJournal.all()).find((entry) => entry.projectID === anonymous.project.id)!
  expect(receipt.terminal).toBe("rolled_back")
  await Instance.provide({ directory: anonymous.directory, fn: async () => {
    expect(await File.readSource(source)).toEqual({ type: "text", content })
    expect(await PromotionJournal.resolveSourcePath({
      projectID: Instance.project.id,
      projectGeneration: Instance.projectGeneration,
      worktree: receipt.destination,
      file: source,
    })).toBe(source)
  } })
}, 60_000)

test("forward promotion recovery converges request-intent sessions and preserves createWithRequestID replay", async () => {
  await using parent = await memoryProject("promoted-intent-recovery-parent")
  const anonymous = await ImplicitProject.create()
  const requestID = `promote-intent-${randomUUID()}`
  const title = "Request Intent Session"
  const created = await Instance.provide({
    directory: anonymous.directory,
    fn: () => Session.createWithRequestID({ requestID, kind: "assistant", title }),
  })
  expect(created.directory).toBe(anonymous.directory)
  const storedIntentDirectory = () =>
    Database.use((db) =>
      db
        .select({ metadata: SessionTable.metadata })
        .from(SessionTable)
        .where(eq(SessionTable.id, created.id))
        .get(),
    )?.metadata?.__opencorvusCreateIntent as { directory?: string } | undefined
  expect(storedIntentDirectory()?.directory).toBe(anonymous.directory)

  const interruption = new Error("promotion interrupted after database relocation before journal commit settle")
  const originalSettle = PromotionJournal.settle.bind(PromotionJournal)
  let interrupted = false
  const settleSpy = spyOn(PromotionJournal, "settle").mockImplementation(async (operationID, outcome, payload) => {
    if (!interrupted && outcome === "committed") {
      interrupted = true
      throw interruption
    }
    return originalSettle(operationID, outcome, payload)
  })
  try {
    await expect(
      Instance.provide({
        directory: anonymous.directory,
        fn: () =>
          ImplicitProject.promote({
            project: anonymous.project,
            name: "named intent recovery",
            destinationParent: parent.path,
            beforeMove: () => Instance.dispose(),
          }),
      }),
    ).rejects.toBe(interruption)
  } finally {
    settleSpy.mockRestore()
  }

  const destination = path.join(await fs.realpath(parent.path), "named intent recovery")
  const openEntry = await PromotionJournal.get(anonymous.project.id)
  expect(openEntry).toEqual(
    expect.objectContaining({
      projectID: anonymous.project.id,
      destination,
      published: true,
    }),
  )
  const relocatedWorktree = Database.use((db) =>
    db
      .select({ worktree: ProjectTable.worktree })
      .from(ProjectTable)
      .where(eq(ProjectTable.id, anonymous.project.id))
      .get()?.worktree,
  )
  expect(relocatedWorktree).toBe(destination)
  expect(storedIntentDirectory()?.directory).toBe(destination)

  const recovered = await ImplicitProject.recoverPromotions()
  expect(recovered).toEqual({ forward: 1, backward: 0, failures: [] })
  expect(Project.get(anonymous.project.id)?.worktree).toBe(destination)
  expect(await PromotionJournal.terminal(openEntry!.operationID)).toEqual(
    expect.objectContaining({ occurrenceID: openEntry!.operationID, outcome: "committed" }),
  )

  await Instance.disposeAll()
  await Instance.provide({
    directory: destination,
    fn: async () => {
      const replayed = await Session.createWithRequestID({ requestID, kind: "assistant", title })
      expect(replayed.id).toBe(created.id)
      expect(replayed.directory).toBe(destination)
    },
  })
}, 60_000)
