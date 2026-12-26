import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { prepareBuildEvidence } from "@/build/agent"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { AttachmentStore } from "@/storage/attachment-store"
import { Database } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

function original(file: AttachmentStore.Reference) {
  const { projectID, name } = AttachmentStore.nameFromUrl(file.url)!
  return AttachmentStore.resolveAbsolute(projectID, name)!
}

test("staging verifies the original, preserves distinct same-name inputs and reuses exact concurrent copies", async () => {
  await using project = await memoryProject("verified-stage")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const write = (text: string) => AttachmentStore.write(projectID, Buffer.from(text), "text/plain", "report.txt")
      const a = await write("original report")
      const b = await write("second report")
      const options = { projectID, worktreeDir: project.path, ownsWorktree: false, attachmentRefs: [a.url, a.url, b.url] }
      const pair = await Promise.all([prepareBuildEvidence(options), prepareBuildEvidence(options)])
      for (const result of pair) {
        expect(result.staged.map((item) => item.relPath)).toEqual([
          "references/report.txt", `references/report-${b.sha.slice(0, 8)}.txt`,
        ])
        expect(await Promise.all(result.staged.map((item) => fs.readFile(item.absPath, "utf8"))))
          .toEqual(["original report", "second report"])
      }
      await fs.writeFile(original(a), "incorrect bytes")
      expect((await prepareBuildEvidence(options)).observations).toEqual([
        `- attachment_ref=${a.url}; staging_error=attachment blob digest does not match canonical metadata: ${a.url}`,
      ])
      const session = await Session.create({ kind: "build", title: "Recover the staged brief" })
      const retry = { ...options, ownsWorktree: true, retrySessionID: session.id }
      expect((await prepareBuildEvidence(retry)).repaired).toBe(1)
      expect(await fs.readFile(original(a), "utf8")).toBe("original report")
      expect((await prepareBuildEvidence(retry)).staged).toEqual(pair[0].staged)
      await fs.writeFile(pair[0].staged[1]!.absPath, "worktree edit")
      const collision = await prepareBuildEvidence(options)
      expect(collision.observations).toEqual([
        `- attachment_ref=${b.url}; staging_error=AttachmentStore.stageToWorktree: staged filename collision for references/report-${b.sha.slice(0, 8)}.txt`,
      ])
      expect(await fs.readFile(pair[0].staged[1]!.absPath, "utf8")).toBe("worktree edit")
    },
  })
})

test("a managed retry restores persisted file and tool originals across restart while reporting unresolvable inputs", async () => {
  await using project = await memoryProject("build-history")
  await using other = await memoryProject("foreign-evidence")
  const foreign = await Instance.provide({
    directory: other.path,
    fn: () => AttachmentStore.write(Instance.project.id, Buffer.from("private"), "text/plain", "other.txt"),
  })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const write = (name: string) => AttachmentStore.write(projectID, Buffer.from(name), "text/plain", name)
      const input = await write("brief.txt")
      const tool = await write("result.txt")
      const lost = await write("lost.txt")
      await AttachmentStore.stageToWorktree(projectID, [input], project.path)
      await fs.writeFile(path.join(project.path, "result.txt"), "result.txt")
      await fs.writeFile(path.join(project.path, "wrong.txt"), "wrong data")
      await fs.writeFile(path.join(other.path, "lost.txt"), "lost.txt")
      await fs.symlink(other.path, path.join(project.path, "linked"), "junction")
      const { id: sessionID } = await Session.create({ kind: "build", title: "Retry" })
      const now = Date.now()
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "build",
        time: { created: now }, model: { providerID: "local", modelID: "test" },
      })
      const file = (messageID: string, ref: AttachmentStore.Reference) => ({
        id: Identifier.ascending("part"), messageID, sessionID, type: "file" as const,
        url: ref.url, mime: ref.mime, filename: ref.filename,
      })
      await Session.updatePart(file(user.id, input))
      const assistant = await Session.updateMessage({
        id: Identifier.ascending("message"), sessionID, role: "assistant", author: "build", agent: "build",
        modelID: "test", providerID: "local", parentID: user.id, time: { created: now + 1 },
        path: { cwd: project.path, root: project.path }, cost: 0,
        tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      await Session.updatePart({
        id: Identifier.ascending("part"), sessionID, messageID: assistant.id,
        type: "tool", tool: "read", callID: "call_report",
        state: {
          status: "completed", title: "Report", input: { filePath: "result.txt" },
          metadata: { artifactPaths: ["linked/lost.txt", "wrong.txt", "result.txt"] }, output: "[info] read report",
          attachments: [file(assistant.id, lost), { ...file(assistant.id, tool), filename: "alias.md" }],
          time: { start: now + 2, end: now + 3 },
        },
      })
      if (assistant.role !== "assistant") throw new Error("Expected a persisted assistant reply")
      await Session.updateMessage({ ...assistant, time: { ...assistant.time, completed: now + 4 }, finish: "stop" })
      const history = () => Promise.all([MessageStore.parts(user.id), MessageStore.parts(assistant.id)])
      const before = await history()
      for (const item of [input, lost, tool]) await fs.unlink(original(item))
      Database.close()
      const options = {
        projectID, worktreeDir: project.path, ownsWorktree: true, retrySessionID: sessionID,
        attachmentRefs: [foreign.url],
      }
      const result = await prepareBuildEvidence(options)
      expect(result.repaired).toBe(2)
      expect(result.observations).toEqual([
        expect.stringContaining(`attachment_ref=${foreign.url}; staging_error=AttachmentProjectBoundaryError: attachment belongs to project`),
        expect.stringContaining(`attachment_ref=${lost.url}; retry_attachment_repair_error=`),
      ])
      for (const ref of [input, tool]) {
        expect(await AttachmentStore.readVerifiedReference({ projectID, url: ref.url }))
          .toEqual({ reference: ref, bytes: Buffer.from(ref.filename!) })
      }
      expect(await fs.readFile(original(foreign), "utf8")).toBe("private")
      expect(await history()).toEqual(before)
      await fs.writeFile(path.join(project.path, "references", "lost.txt"), "lost.txt")
      expect((await prepareBuildEvidence(options)).repaired).toBe(1)
      expect(await fs.readFile(original(lost), "utf8")).toBe("lost.txt")
      expect((await prepareBuildEvidence(options)).repaired).toBe(0)
      expect(await history()).toEqual(before)
    },
  })
})
