import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { createHmac } from "node:crypto"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { Bus } from "@/bus"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { McpOAuthCallback } from "@/mcp/oauth-callback"
import { Instance } from "@/project/instance"
import { Pty } from "@/pty"
import { PtyHost } from "@/pty/host"
import { QuickNoteTable } from "@/quicknote/quicknote.sql"
import { createNote, deleteProjectNotes } from "@/quicknote/service"
import { Session } from "@/session"
import { SessionStatus } from "@/session/status"
import { Database, eq } from "@/storage/db"
import { TerminalProfile } from "@/system-terminal/profile"
import { resetDatabase } from "./fixture/db"
import { tmpdir } from "./fixture/fixture"

afterEach(async () => {
  await McpOAuthCallback.stop()
  await Instance.disposeAll()
  await resetDatabase()
})

describe("Round 9 SessionStatus.waitForExecutionSettlement wakeup contract", () => {
  test("wakes immediately when SessionStatus.release deletes an active session", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "release settlement wakeup" })
        const input = await Session.updateMessage({
          id: Identifier.ascending("message"),
          role: "user",
          sessionID: session.id,
          author: "user",
          time: { created: Date.now() },
          agent: "assistant",
          model: { providerID: "test", modelID: "test" },
        })
        const owner = new AbortController()
        SessionStatus.beginExecutionOccurrence(session.id, input.id, owner.signal)
        await SessionStatus.set(session.id, { type: "streaming" }, { inputMessageID: input.id })

        let settled = false
        const waiter = SessionStatus.waitForExecutionSettlement({
          sessionID: session.id,
          inputMessageID: input.id,
          owner: owner.signal,
        }).then(() => {
          settled = true
        })

        await Promise.resolve()
        expect(settled).toBe(false)

        SessionStatus.release(session.id)
        await waiter
        expect(settled).toBe(true)
      },
    })
  })

  test("wakes immediately when beginExecutionOccurrence supersedes an active occurrence", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "supersede settlement wakeup" })
        const firstInput = await Session.updateMessage({
          id: Identifier.ascending("message"),
          role: "user",
          sessionID: session.id,
          author: "user",
          time: { created: Date.now() },
          agent: "assistant",
          model: { providerID: "test", modelID: "test" },
        })
        const secondInput = await Session.updateMessage({
          id: Identifier.ascending("message"),
          role: "user",
          sessionID: session.id,
          author: "user",
          time: { created: Date.now() + 1 },
          agent: "assistant",
          model: { providerID: "test", modelID: "test" },
        })
        const firstOwner = new AbortController()
        const secondOwner = new AbortController()
        SessionStatus.beginExecutionOccurrence(session.id, firstInput.id, firstOwner.signal)
        await SessionStatus.set(session.id, { type: "streaming" }, { inputMessageID: firstInput.id })

        let settled = false
        const waiter = SessionStatus.waitForExecutionSettlement({
          sessionID: session.id,
          inputMessageID: firstInput.id,
          owner: firstOwner.signal,
        }).then(() => {
          settled = true
        })

        await Promise.resolve()
        expect(settled).toBe(false)

        SessionStatus.beginExecutionOccurrence(session.id, secondInput.id, secondOwner.signal)
        await waiter
        expect(settled).toBe(true)
      },
    })
  })
})

describe("Round 9 QuickNote project ownership contract", () => {
  test("binds created notes to the active project so deleteProjectNotes cleans them while preserving sibling projects", async () => {
    await using projectA = await tmpdir({ git: true })
    await using projectB = await tmpdir({ git: true })

    let projectAID = ""
    let projectBID = ""
    let noteAID = ""
    let noteBID = ""

    await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        projectAID = Instance.project.id
        noteAID = createNote({ content: "Project A note content" }).note_id
      },
    })

    await Instance.provide({
      directory: projectB.path,
      fn: async () => {
        projectBID = Instance.project.id
        noteBID = createNote({ content: "Project B note content" }).note_id
      },
    })

    const rowA = Database.use((db) => db.select().from(QuickNoteTable).where(eq(QuickNoteTable.id, noteAID)).get())
    const rowB = Database.use((db) => db.select().from(QuickNoteTable).where(eq(QuickNoteTable.id, noteBID)).get())
    expect(rowA?.project_id).toBe(projectAID)
    expect(rowB?.project_id).toBe(projectBID)

    deleteProjectNotes({ projectID: projectAID })

    const remaining = Database.use((db) => db.select({ id: QuickNoteTable.id, projectID: QuickNoteTable.project_id }).from(QuickNoteTable).all())
    expect(remaining).toEqual([{ id: noteBID, projectID: projectBID }])
  })
})

describe("Round 9 Pty.create rollback contract", () => {
  test("removes a started PtyHost session if Bus.publish(Event.Created) fails", async () => {
    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const fakeID = Identifier.ascending("pty")
        const removedIDs: string[] = []
        const resolveSpy = spyOn(TerminalProfile, "resolve").mockResolvedValue({
          id: "shell",
          label: "Shell",
          command: "sh",
          args: [],
          env: {},
          icon: "terminal",
        })
        const startSpy = spyOn(PtyHost, "startPrepared").mockResolvedValue({
          id: fakeID,
          running: true,
          status: "running",
          cols: 100,
          rows: 30,
          url: undefined,
          directory: Instance.directory,
          title: "Shell",
          command: "sh",
          args: [],
          pid: 12345,
          exitCode: null,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
        const removeSpy = spyOn(PtyHost, "remove").mockImplementation(async ({ id }) => {
          removedIDs.push(id)
          return true
        })
        const unsubscribe = Bus.subscribe(Pty.Event.Created, () => {
          throw new Error("created event persistence failed")
        })

        try {
          await expect(Pty.create({ profileID: "shell" })).rejects.toThrow("created event persistence failed")
          expect(removedIDs).toEqual([fakeID])
        } finally {
          unsubscribe()
          resolveSpy.mockRestore()
          startSpy.mockRestore()
          removeSpy.mockRestore()
        }
      },
    })
  })
})

describe("Round 9 McpOAuthCallback broker proof strictness", () => {
  test("treats a peer returning a 64-hex proof with trailing non-hex garbage as foreign and rotates cleanly", async () => {
    const root = await mkdtemp(path.join(Global.Path.temporary, "mcp-broker-r9-hex-"))
    const secret = "ab".repeat(32)
    const generation = "gen-r9-hex"

    const peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        const challenge = url.searchParams.get("challenge") ?? ""
        const validHex = createHmac("sha256", Buffer.from(secret, "hex"))
          .update(`1:${generation}:${challenge}`)
          .digest("hex")
        return Response.json({
          generation,
          proof: `${validHex}zzzz`,
        })
      },
    })

    try {
      const binding = await Global.provideRoot(root, async () => {
        await mkdir(Global.Path.data, { recursive: true })
        await writeFile(
          path.join(Global.Path.data, "mcp-oauth-callback-broker.json"),
          JSON.stringify({ protocol: 1, port: peer.port, generation, secret }),
        )
        return McpOAuthCallback.ensureRunning()
      })

      const persisted = await Global.provideRoot(root, () => Bun.file(path.join(Global.Path.data, "mcp-oauth-callback-broker.json")).json())
      expect(persisted).toMatchObject({protocol:1, generation:binding.generation, port:Number(new URL(binding.redirectUrl).port)})
      const challenge = "confirm-live-broker"
      const proof = createHmac("sha256", Buffer.from(persisted.secret, "hex")).update("1:" + persisted.generation + ":" + challenge).digest("hex")
      const endpoint = new URL(binding.redirectUrl)
      endpoint.pathname = "/mcp/oauth/broker-proof"
      endpoint.searchParams.set("challenge", challenge)
      expect(await (await fetch(endpoint)).json()).toMatchObject({generation:binding.generation, proof})
    } finally {
      await McpOAuthCallback.stop()
      peer.stop(true)
      await rm(root, { recursive: true, force: true })
    }
  })

  test("treats a peer returning HTTP 500 as foreign and rotates cleanly to a fresh broker", async () => {
    const root = await mkdtemp(path.join(Global.Path.temporary, "mcp-broker-r9-500-"))
    const secret = "cd".repeat(32)
    const generation = "gen-r9-500"

    const peer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response("upstream failure body", { status: 500 })
      },
    })

    try {
      const binding = await Global.provideRoot(root, async () => {
        await mkdir(Global.Path.data, { recursive: true })
        await writeFile(
          path.join(Global.Path.data, "mcp-oauth-callback-broker.json"),
          JSON.stringify({ protocol: 1, port: peer.port, generation, secret }),
        )
        return McpOAuthCallback.ensureRunning()
      })

      const persisted = await Global.provideRoot(root, () => Bun.file(path.join(Global.Path.data, "mcp-oauth-callback-broker.json")).json())
      expect(persisted).toMatchObject({protocol:1, generation:binding.generation, port:Number(new URL(binding.redirectUrl).port)})
      const challenge = "confirm-live-broker"
      const proof = createHmac("sha256", Buffer.from(persisted.secret, "hex")).update("1:" + persisted.generation + ":" + challenge).digest("hex")
      const endpoint = new URL(binding.redirectUrl)
      endpoint.pathname = "/mcp/oauth/broker-proof"
      endpoint.searchParams.set("challenge", challenge)
      expect(await (await fetch(endpoint)).json()).toMatchObject({generation:binding.generation, proof})
    } finally {
      await McpOAuthCallback.stop()
      peer.stop(true)
      await rm(root, { recursive: true, force: true })
    }
  })
})
