import { afterAll, beforeAll, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { File } from "../src/file"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { fileSource } from "../src/tool/source"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

let temporaryDirectory = ""
let citedPath = ""
let uncitedPath = ""

beforeAll(async () => {
  temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "opencorvus-source-content-"))
  citedPath = path.join(temporaryDirectory, "cited-source.ts")
  uncitedPath = path.join(temporaryDirectory, "uncited-host-secret.txt")
  await writeFile(citedPath, "export const cited = 42\n", "utf8")
  await writeFile(uncitedPath, "HOST_UNCITED_SECRET\n", "utf8")
})

afterAll(async () => {
  await resetMemoryDatabase()
  if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true })
})

test("reads an external absolute file backed by a persisted source-file citation and rejects uncited host paths", async () => {
  await using project = await memoryProject("source-content")
  const inWorkspacePath = path.join(project.path, "inside.ts")
  await writeFile(inWorkspacePath, "export const inside = true\n", "utf8")

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Source Citation Session" })
      const userMsgID = Identifier.ascending("message")
      const assistantMsgID = Identifier.ascending("message")
      const created = Date.now()
      await Session.updateMessage({
        id: userMsgID,
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "chat",
        model: { providerID: "test", modelID: "test-model" },
        time: { created },
      })
      await Session.updateMessage({
        id: assistantMsgID,
        sessionID: session.id,
        role: "assistant",
        author: "chat",
        parentID: userMsgID,
        agent: "chat",
        providerID: "test",
        modelID: "test-model",
        cost: 0,
        path: { cwd: project.path, root: project.path },
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: created + 1 },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"),
        sessionID: session.id,
        messageID: assistantMsgID,
        ...fileSource({ path: citedPath, title: "cited-source.ts" }),
      })
      await Session.updateMessage({
        id: assistantMsgID,
        sessionID: session.id,
        role: "assistant",
        author: "chat",
        parentID: userMsgID,
        agent: "chat",
        providerID: "test",
        modelID: "test-model",
        cost: 0,
        path: { cwd: project.path, root: project.path },
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: created + 1, completed: created + 2 },
      })

      expect(await File.readSource(citedPath)).toEqual({
        type: "text",
        content: "export const cited = 42\n",
      })
      expect(await File.readSource(inWorkspacePath)).toEqual({
        type: "text",
        content: "export const inside = true\n",
      })
      await expect(File.readSource(uncitedPath)).rejects.toBeInstanceOf(File.InvalidPathError)
      await expect(File.openDownload(uncitedPath, undefined, "source")).rejects.toBeInstanceOf(File.InvalidPathError)
    },
  })
}, 20_000)
