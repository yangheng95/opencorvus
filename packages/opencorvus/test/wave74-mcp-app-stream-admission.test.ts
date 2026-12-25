import { afterEach, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { Identifier } from "@/id/id"
import { publishInteractiveArtifact, updateMcpAppToolLifecycle } from "@/interactive-artifact/persist"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("the next message-owned app can admit a new session stream after the first retires", async () => {
  await using project = await memoryProject("wave74-mcp-stream")
  await Instance.provide({ directory: project.path, fn: async () => {
    const { id: sessionID } = await Session.create({ kind: "assistant", title: "Lifecycle" })
    const user = await Session.updateMessage({
      id: Identifier.ascending("message"), sessionID, role: "user", author: "user",
      agent: "chat", model: { providerID: "test", modelID: "test" }, time: { created: 1 },
    })
    const publish = async (name: string) => {
      const messageID = Identifier.ascending("message")
      await Session.updateMessage({
        id: messageID, sessionID, role: "assistant", author: "chat", agent: "chat",
        parentID: user.id, acceptedInputMessageIDs: [user.id], providerID: "test", modelID: "test",
        cost: 0, tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        path: { cwd: Instance.directory, root: Instance.worktree }, time: { created: 2 },
      })
      const html = `<p>${name}</p>`
      const artifact = await publishInteractiveArtifact({ sessionID, messageID, payload: {
        schemaVersion: "1", renderer: "mcp-app@1", title: name,
        server: { id: "test", configDigest: createHash("sha256").update("test server").digest("hex"), authority: { kind: "configured" } },
        tool: { name, definition: {}, lifecycle: { status: "running", input: {} } },
        resource: { uri: "ui://review/index", mimeType: "text/html;profile=mcp-app", html,
          sha: createHash("sha256").update(html).digest("hex"), metadata: {} },
      } })
      await Session.updatePart({ id: Identifier.ascending("part"), sessionID, messageID, type: "interactive-artifact", artifactID: artifact.id })
      return { messageID, artifactID: artifact.id }
    }
    const open = async (artifactID: string) => {
      const response = await Server.App().request(`/session/${sessionID}/interactive-artifact/${artifactID}/mcp-app/events`, {
        headers: { "x-opencorvus-directory": project.path },
      })
      expect(response.status).toBe(200)
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
      expect((await reader.read()).value).toContain("mcp-app.connected")
      return reader
    }
    const first = await publish("first")
    const second = await publish("second")
    await (await open(first.artifactID)).cancel()
    await Session.removeMessage({ sessionID, messageID: first.messageID })
    const reader = await open(second.artifactID)
    try {
      updateMcpAppToolLifecycle({ sessionID, artifactID: second.artifactID, projectID: Instance.project.id,
        lifecycle: { status: "completed", input: {}, result: { content: [] } } })
      expect(JSON.parse((await reader.read()).value!.replace(/^data: */, ""))).toEqual({
        type: "mcp-app.lifecycle_changed", artifactID: second.artifactID,
      })
    } finally {
      await reader.cancel()
    }
  } })
}, 30000)
