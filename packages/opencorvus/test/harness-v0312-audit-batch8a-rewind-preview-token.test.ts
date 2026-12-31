import { expect, spyOn, test } from "bun:test"
import { readFile, writeFile } from "node:fs/promises"
import path from "node:path"
import { FileTime } from "@/file/time"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionRewind } from "@/session/rewind"
import { SessionSummary } from "@/session/summary"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import type { SavedSnapshotFileDiff } from "@/snapshot/types"
import { memoryProject } from "./fixture/memory"

async function checkpointedEdit() {
  const { id: sessionID, time } = await Session.create({ kind: "assistant", title: "Rewind a checkpoint" })
  const targetMessageID = Identifier.ascending("message")
  const messageID = Identifier.ascending("message")
  const model = { providerID: "test", modelID: "rewind" }
  await Session.persistMessage({
    info: {
      id: targetMessageID, sessionID, role: "user", author: "user", agent: "coding", model, time: { created: time.created + 100 },
    },
    parts: [{ id: Identifier.ascending("part"), sessionID, messageID: targetMessageID, type: "text", text: "Revise the note" }],
  })
  await Session.persistMessage({
    info: {
      id: messageID, sessionID, role: "assistant", parentID: targetMessageID, acceptedInputMessageIDs: [targetMessageID],
      author: "coding", agent: "coding", ...model, path: { cwd: Instance.directory, root: Instance.worktree },
      cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: time.created + 200, completed: time.created + 210 }, finish: "stop",
    },
    parts: [{ id: Identifier.ascending("part"), sessionID, messageID, type: "text", text: "Revised the note" }],
  })
  const filePath = path.join(Instance.directory, "note.txt")
  await writeFile(filePath, "version one\n")
  const beforeBytes = await readFile(filePath)
  await writeFile(filePath, "version two\n")
  await FileCheckpoints.record({
    sessionID, messageID, tool: "edit",
    files: [{ filePath, existedBefore: true, beforeBytes, afterBytes: await readFile(filePath) }],
  })
  const target = { sessionID, targetMessageID }
  const post = (options: Omit<Parameters<typeof SessionRewind.rewindAndFork>[0], keyof typeof target>) =>
    Server.App().request(`/session/${sessionID}/rewind`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-opencorvus-directory": Instance.directory },
      body: JSON.stringify({ targetMessageID, ...options }),
    })
  return { target, filePath, post }
}

test("F-30 requires a current preview for file restoration, conversation fork and combined rewind", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { target, filePath, post } = await checkpointedEdit()
    const conflict = {
      name: "RewindPreviewStaleError",
      data: { ...target, message: expect.stringContaining("current preview") },
    }
    for (const mode of [{ applyFiles: true }, { forkConversation: true }, { applyFiles: true, forkConversation: true }]) {
      const response = await post(mode)
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject(conflict)
    }
    await expect(SessionRewind.rewindAndFork({ ...target, applyFiles: true, expectedPreviewToken: "" }))
      .rejects.toMatchObject(conflict)
    expect(await readFile(filePath, "utf8")).toBe("version two\n")
  } })
})

test("F-30 binds approval to disk state and restores the exact checkpoint with an inclusive fork", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { target, filePath, post } = await checkpointedEdit()
    const response = await post({ applyFiles: false, forkConversation: false })
    expect(response.status).toBe(200)
    const preview = SessionRewind.ResultSchema.parse(await response.json())
    expect(preview).toMatchObject({
      ...target, messagesAfterTarget: 1, checkpointCount: 1, patchCount: 0, filesReverted: false,
      affectedFiles: ["note.txt"], affectedFileOperations: [{ path: "note.txt", operation: "restore" }],
    })
    expect(preview.previewToken.length).toBeGreaterThan(0)

    await writeFile(filePath, "external edit\n")
    for (const mode of [{ applyFiles: true }, { forkConversation: true }]) {
      const stale = await post({ ...mode, expectedPreviewToken: preview.previewToken })
      expect(stale.status).toBe(409)
      expect(await stale.json()).toMatchObject({ name: "RewindPreviewStaleError", data: target })
    }
    expect(await readFile(filePath, "utf8")).toBe("external edit\n")
    const comparison: SavedSnapshotFileDiff[] = [{
      file: "note.txt", before: "version one\n", after: "version two\n",
      status: "modified", comparisonKind: "text", additions: 1, deletions: 1,
    }]
    const scope = { sessionID: target.sessionID, messageID: target.targetMessageID }
    expect(await SessionSummary.diff(scope)).toEqual(comparison)

    await writeFile(filePath, "version two\n")
    const current = await SessionRewind.rewindAndFork(target)
    const applied = await post({ applyFiles: true, forkConversation: true, expectedPreviewToken: current.previewToken })
    expect(applied.status).toBe(200)
    const result = SessionRewind.ResultSchema.parse(await applied.json())
    expect(result).toMatchObject({ ...target, filesReverted: true, previewToken: current.previewToken })
    expect(await readFile(filePath, "utf8")).toBe("version one\n")
    expect(await SessionSummary.diff(scope)).toEqual(comparison)
    const history = await Session.messages({ sessionID: result.forkedSession!.id })
    expect(history.map(({ info, parts }) => [info.role, parts.find(part => part.type === "text")?.text]))
      .toEqual([["user", "Revise the note"]])
  } })
})

test("F-30 rechecks the approved plan after acquiring the file locks", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const { target, filePath, post } = await checkpointedEdit()
    const { previewToken } = await SessionRewind.rewindAndFork(target)
    const withLocks = FileTime.withLocks
    // Interleave an external edit after the first plan, inside the real lock acquisition.
    using locks = spyOn(FileTime, "withLocks").mockImplementation((paths, apply, signal) =>
      withLocks(paths, async queued => {
        await writeFile(filePath, "changed while waiting\n")
        return apply(queued)
      }, signal),
    )
    const response = await post({ applyFiles: true, forkConversation: true, expectedPreviewToken: previewToken })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ name: "RewindPreviewStaleError", data: target })
    expect(await readFile(filePath, "utf8")).toBe("changed while waiting\n")
  } })
})
