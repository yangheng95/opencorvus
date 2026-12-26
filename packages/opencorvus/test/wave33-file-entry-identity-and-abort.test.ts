import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { createRightSidebarConversationSession } from "@/chat/session"
import { Identifier } from "@/id/id"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionStatus } from "@/session/status"
import { publishSessionStatus } from "@/session/status-publication"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await resetMemoryDatabase()
})

function retentionRequest(directory: string, route: string, method = "GET", body?: object) {
  return runOutsideInstanceContext(() => Server.App().request(route, {
    method, headers: { "x-opencorvus-directory": directory, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  }))
}

async function ownedInput(session: Session.Info) {
  const input = await Session.updateMessage({
    id: Identifier.ascending("message"), sessionID: session.id, role: "user", author: "user", agent: "work",
    time: { created: Date.now() }, model: { providerID: "test", modelID: "original" },
  })
  const owner = SessionPromptState.start(session.id, session.directory)
  if (!owner) throw new Error("Expected the original Prompt owner")
  SessionStatus.beginExecutionOccurrence(session.id, input.id, owner)
  await publishSessionStatus(session, { type: "streaming" }, { inputMessageID: input.id, promptGenerationOwner: owner })
  let finished: Promise<boolean> | undefined
  owner.addEventListener("abort", () => {
    finished = SessionPromptState.finish(session.id, owner, session.directory, owner.reason)
  }, { once: true })
  return { input, owner, finished: () => finished }
}

test("a confirmed file cannot authorize deleting or moving a replacement directory", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const file = path.join(directory, "report")
  await fs.writeFile(file, "original")
  const listing = await retentionRequest(directory, "/file?path=")
  expect(listing.status).toBe(200)
  const entry = (await listing.json()).find((node: { path: string }) => node.path === "report")
  expect(entry.entryKind).toBe("file")
  expect(typeof entry.entryIdentity).toBe("string")
  const source = { path: entry.path, expectedEntryKind: entry.entryKind, expectedEntryIdentity: entry.entryIdentity }
  await fs.rename(file, path.join(directory, "original"))
  await fs.mkdir(file)
  await fs.writeFile(path.join(file, "keep.txt"), "replacement")
  for (const response of [
    await retentionRequest(directory, "/file/item?" + new URLSearchParams(source), "DELETE"),
    await retentionRequest(directory, "/file/item", "PATCH", { ...source, newPath: "renamed" }),
  ]) {
    expect({ status: response.status, body: await response.json() }).toMatchObject({
      status: 409, body: { name: "FileEntryChangedError", data: { path: "report" } },
    })
    expect(await fs.readFile(path.join(file, "keep.txt"), "utf8")).toBe("replacement")
  }
  const stat = await retentionRequest(directory, "/file/stat", "POST", { paths: ["report"] })
  const [replacement] = await stat.json()
  expect(replacement.entryKind).toBe("directory")
  const moved = await retentionRequest(directory, "/file/item", "PATCH", {
    path: "report", expectedEntryIdentity: replacement.entryIdentity, expectedEntryKind: "directory", newPath: "archive",
  })
  expect(await moved.json()).toMatchObject({ node: { path: "archive", entryKind: "directory" } })
  await fs.writeFile(file, "different regular file")
  const changed = await retentionRequest(directory, "/file/item?" + new URLSearchParams(source), "DELETE")
  expect(changed.status).toBe(409)
  expect(await fs.readFile(file, "utf8")).toBe("different regular file")
  const current = await retentionRequest(directory, "/file/stat", "POST", { paths: ["report"] })
  const [selected] = await current.json()
  const removed = await retentionRequest(directory, "/file/item?" + new URLSearchParams({
    path: "report", expectedEntryIdentity: selected.entryIdentity, expectedEntryKind: selected.entryKind,
  }), "DELETE")
  expect({ status: removed.status, body: await removed.json() }).toEqual({ status: 200, body: { path: "report" } })
  expect(await fs.readFile(path.join(directory, "archive", "keep.txt"), "utf8")).toBe("replacement")
}, 60_000)

test("a directory link is removed as a physical symlink while its target is retained", async () => {
  await using project = await memoryDirectory()
  const directory = project.path
  const target = path.join(directory, "target")
  await fs.mkdir(target)
  await fs.writeFile(path.join(target, "keep"), "target contents")
  await fs.symlink(target, path.join(directory, "alias"), process.platform === "win32" ? "junction" : "dir")
  const listing = await retentionRequest(directory, "/file?path=")
  const link = (await listing.json()).find((node: { path: string }) => node.path === "alias")
  expect(link).toMatchObject({ entryKind: "symlink", directoryTarget: true })
  const remove = (kind: string) => retentionRequest(directory, "/file/item?" + new URLSearchParams({
    path: link.path, expectedEntryIdentity: link.entryIdentity, expectedEntryKind: kind,
  }), "DELETE")
  expect(await (await remove("directory")).json()).toMatchObject({ name: "FileEntryChangedError" })
  expect(await (await remove("symlink")).json()).toEqual({ path: "alias" })
  expect(await fs.readFile(path.join(target, "keep"), "utf8")).toBe("target contents")
}, 60_000)

for (const kind of ["chat", "work"] as const) {
  test(`${kind} abort admits only the confirmed foreground input`, async () => {
    await using project = await memoryDirectory()
    const directory = project.path
    const session = await Instance.provideProjectIdentity({ directory, fn: () => createRightSidebarConversationSession(kind) })
    const owned = await Instance.provideProjectIdentity({ directory, fn: () => ownedInput(session) })
    const abort = async (body: object) => {
      const result = await retentionRequest(directory, `/coding/${kind}/session/${session.id}/abort`, "POST", body)
      expect(result.status).toBe(200)
      return result.json()
    }
    try {
      const selection = await retentionRequest(directory,
        `/work-ledger/selection/session/${session.id}?${new URLSearchParams({ directory })}`)
      expect(await selection.json()).toMatchObject({
        kind: "chat", sessionID: session.id, experience: kind, status: "active", inputMessageID: owned.input.id,
      })
      expect(await abort({ stopKind: "background", expectedUpdatedAt: session.time.updated })).toBe(false)
      expect(await abort({ stopKind: "foreground", expectedInputMessageID: Identifier.ascending("message") })).toBe(false)
      const active = await Instance.provideProjectIdentity({ directory, fn: () => SessionStatus.executionOccurrence(session.id) })
      expect(active).toMatchObject({ inputMessageID: owned.input.id, status: { type: "streaming" } })
      expect(await abort({ stopKind: "foreground", expectedInputMessageID: owned.input.id })).toBe(true)
      await owned.finished()
      expect(owned.owner.aborted).toBe(true)
    } finally {
      await Instance.provideProjectIdentity({ directory, fn: () =>
        SessionPromptState.finish(session.id, owned.owner, directory, owned.owner.reason),
      })
    }
  }, 60_000)
}
