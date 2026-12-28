import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir, runFixtureGit } from "./fixture/fixture"
import { Instance } from "../src/project/instance"
import { EffectiveConfig } from "../src/config/effective"
import { MCP } from "../src/mcp"
import { HostSessionMcpRuntime } from "../src/mcp/host-session-runtime"
import { Session } from "../src/session"
import { Message } from "../src/session/message"
import { Identifier } from "../src/id/id"
import { prepareInteractiveArtifact, insertInteractiveArtifactInTransaction } from "../src/interactive-artifact/persist"
import { copiedInteractiveArtifactToolResult } from "../src/interactive-artifact/copy"
import { Database, eq } from "../src/storage/db"
import { InteractiveArtifactTable } from "../src/session/session.sql"
import { Vcs } from "../src/project/vcs"
import { Bus } from "../src/bus"
import { FileWatcher } from "../src/file/watcher"

const STDIO_MCP_SERVER_SCRIPT = `
import readline from "node:readline"
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\\n")
}
rl.on("line", (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let req
  try { req = JSON.parse(trimmed) } catch { return }
  if (req.id === undefined) return
  if (req.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "br-local", version: "1.0.0" },
      },
    })
    return
  }
  if (req.method === "tools/list") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        tools: [
          {
            name: "br_echo",
            description: JSON.stringify({ cwd: process.cwd() }),
            inputSchema: { type: "object", properties: { note: { type: "string" } } },
          },
        ],
      },
    })
    return
  }
  if (req.method === "tools/call") {
    send({
      jsonrpc: "2.0",
      id: req.id,
      result: {
        content: [{ type: "text", text: JSON.stringify({ cwd: process.cwd(), note: req.params?.arguments?.note ?? "" }) }],
      },
    })
    return
  }
  send({ jsonrpc: "2.0", id: req.id, result: {} })
})
`

describe("Round 17 Slices BQ-BR Remediation", () => {
  test("BR-01: managed worktree binds owning project MCP state while keeping MCP tool cwd scoped to the worktree", async () => {
    await using primary = await tmpdir({ git: true })
    await using sibling = await tmpdir({ git: true })
    const scriptPath = path.join(primary.path, "..", `r17-mcp-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`)
    const worktreePath = path.join(primary.path, "..", `r17-wt-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    await Bun.write(scriptPath, STDIO_MCP_SERVER_SCRIPT)
    await Bun.write(path.join(primary.path, "README.md"), "# Primary\n")
    await runFixtureGit(primary.path, ["add", "README.md"])
    await runFixtureGit(primary.path, ["commit", "-m", "initial readme"])
    await runFixtureGit(primary.path, ["worktree", "add", "-b", "r17-wt-branch", worktreePath])

    try {
      await Instance.provide({
        directory: primary.path,
        fn: async () => {
          await MCP.configure("br-local", {
            type: "local",
            command: [process.execPath, scriptPath],
            timeout: 15_000,
          })
          const primaryStatus = await MCP.projectStatus()
          expect(primaryStatus["br-local"]?.status).toBe("connected")
        },
      })

      const worktreeRealPath = await fs.realpath(worktreePath)
      const sessionID = await Instance.provide({
        directory: worktreeRealPath,
        fn: async () => {
          const wtStatus = await MCP.projectStatus()
          expect(wtStatus["br-local"]?.status).toBe("connected")

          const session = await Session.create({
            kind: "assistant",
            title: "BR-01 Worktree MCP Session",
          })
          const effective = await EffectiveConfig.effective({ sessionID: session.id })
          const ownerDirectory = await EffectiveConfig.capabilityProjectDirectory({ sessionID: session.id })

          await HostSessionMcpRuntime.prepareCatalog(effective, session.id, ["br-local"], ownerDirectory)
          // Retry prepareCatalog on the same worktree session to verify idempotent binding reuse.
          await HostSessionMcpRuntime.prepareCatalog(effective, session.id, ["br-local"], ownerDirectory)
          const snapshots = HostSessionMcpRuntime.catalogSnapshots(session.id)
          const toolIDs = snapshots.flatMap((snapshot) => snapshot.tool_ids)
          expect(toolIDs).toContain("br-local_br_echo")

          const toolDef = snapshots
            .flatMap((snapshot) => snapshot.owner.entries)
            .flatMap((entry) => entry.inventory.tool_definitions)
            .find((def) => def.name === "br_echo")
          expect(toolDef).toBeDefined()
          const spawned = JSON.parse(toolDef!.description ?? "{}") as { cwd?: string }
          expect(spawned.cwd).toBeTruthy()
          expect(await fs.realpath(spawned.cwd!)).toBe(worktreeRealPath)

          const tool = await HostSessionMcpRuntime.exactTool(effective, session.id, "br-local_br_echo")
          expect(typeof tool.execute).toBe("function")
          return session.id
        },
      })

      // Sibling project remains isolated and reports no br-local MCP definition.
      await Instance.provide({
        directory: sibling.path,
        fn: async () => {
          const siblingStatus = await MCP.projectStatus()
          expect(Object.keys(siblingStatus)).toEqual([])
        },
      })

      // Removing br-local in owning project closes the worktree host-session connection.
      await Instance.provide({
        directory: primary.path,
        fn: async () => {
          await MCP.removeConfigured({ names: ["br-local"] })
        },
      })

      await Instance.provide({
        directory: worktreeRealPath,
        fn: async () => {
          const snapshotsAfterRemoval = HostSessionMcpRuntime.catalogSnapshots(sessionID)
          expect(snapshotsAfterRemoval).toEqual([])
        },
      })
    } finally {
      await Instance.disposeAll()
      await runFixtureGit(primary.path, ["worktree", "remove", "--force", worktreePath]).catch(() => undefined)
      await fs.rm(worktreePath, { recursive: true, force: true }).catch(() => undefined)
      await fs.rm(scriptPath, { force: true }).catch(() => undefined)
    }
  }, 60_000)

  test("BQ-B: session fork and interactive artifact helper rebind publisher tool result metadata and JSON output artifactID", async () => {
    const map = new Map([["art_src_1", "art_copy_1"]])
    const deliverRebound = copiedInteractiveArtifactToolResult(
      "work_artifact_deliver",
      {
        metadata: { artifactID: "art_src_1", renderer: "presentation@1", slideCount: 3 },
        output: JSON.stringify({ artifactID: "art_src_1", fidelity: "verified" }),
      },
      map,
    )
    expect(deliverRebound.metadata?.artifactID).toBe("art_copy_1")
    expect(deliverRebound.metadata?.slideCount).toBe(3)
    expect(JSON.parse(deliverRebound.output!).artifactID).toBe("art_copy_1")
    expect(JSON.parse(deliverRebound.output!).fidelity).toBe("verified")

    await using project = await tmpdir({ git: true })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const source = await Session.create({
          kind: "assistant",
          title: "BQ-B Source Session",
        })
        const userMessageID = Identifier.ascending("message")
        const assistantMessageID = Identifier.ascending("message")
        const toolPartID = Identifier.ascending("part")
        const artifactPartID = Identifier.ascending("part")
        const now = Date.now()

        const userInfo: Message.User = {
          id: userMessageID,
          sessionID: source.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "build",
          model: { providerID: "mock", modelID: "audit" },
        }
        const assistantInfo: Message.Assistant = {
          id: assistantMessageID,
          sessionID: source.id,
          role: "assistant",
          author: "assistant",
          time: { created: now + 1 },
          parentID: userMessageID,
          modelID: "audit",
          providerID: "mock",
          agent: "build",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
        }

        await Session.updateMessage(userInfo)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: source.id,
          messageID: userMessageID,
          type: "text",
          text: "Publish a document artifact",
        })
        await Session.updateMessage(assistantInfo)
        const preparedArtifact = await prepareInteractiveArtifact({
          sessionID: source.id,
          messageID: assistantMessageID,
          requestPartID: toolPartID,
          ordinal: 0,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: "BQ-B Forked Artifact",
            markdown: "# Summary\nFork parity check.",
          },
        })
        Database.immediateTransaction((db) => {
          insertInteractiveArtifactInTransaction(db, preparedArtifact)
        })
        await Session.updatePart({
          id: toolPartID,
          sessionID: source.id,
          messageID: assistantMessageID,
          type: "tool",
          callID: "call_publish_1",
          tool: "publish_interactive_artifact",
          state: {
            status: "completed",
            input: { artifact: { renderer: "document@1" } },
            output: JSON.stringify({ artifactID: preparedArtifact.id, renderer: "document@1" }),
            title: "BQ-B Forked Artifact",
            metadata: { artifactID: preparedArtifact.id, renderer: "document@1" },
            time: { start: now + 1, end: now + 2 },
          },
        })
        await Session.updatePart({
          id: artifactPartID,
          sessionID: source.id,
          messageID: assistantMessageID,
          type: "interactive-artifact",
          artifactID: preparedArtifact.id,
          toolPartID,
        })
        await Session.updateMessage({ ...assistantInfo, time: { created: now + 1, completed: now + 2 } })

        const forked = await Session.fork({ sessionID: source.id })
        const forkedMessages = await Session.messages({ sessionID: forked.id })
        const forkedAssistant = forkedMessages.find((entry) => entry.info.role === "assistant")
        expect(forkedAssistant).toBeDefined()

        const forkedArtifactPart = forkedAssistant!.parts.find((part) => part.type === "interactive-artifact")
        const forkedToolPart = forkedAssistant!.parts.find(
          (part) => part.type === "tool" && part.tool === "publish_interactive_artifact",
        )
        expect(forkedArtifactPart?.type).toBe("interactive-artifact")
        expect(forkedToolPart?.type).toBe("tool")

        if (forkedArtifactPart?.type !== "interactive-artifact") throw new Error("Expected forked artifact")
        const copiedArtifactID = forkedArtifactPart.artifactID
        const owner = (id: string) => Database.use((db) =>
          db.select({ message_id: InteractiveArtifactTable.message_id })
            .from(InteractiveArtifactTable)
            .where(eq(InteractiveArtifactTable.id, id))
            .get(),
        )
        expect(owner(preparedArtifact.id)).toEqual({ message_id: assistantMessageID })
        expect(owner(copiedArtifactID)).toEqual({ message_id: forkedAssistant!.info.id })

        if (forkedToolPart?.type === "tool" && forkedToolPart.state.status === "completed") {
          expect(forkedToolPart.state.metadata.artifactID).toBe(copiedArtifactID)
          expect(JSON.parse(forkedToolPart.state.output).artifactID).toBe(copiedArtifactID)
        } else {
          throw new Error("Expected completed publish_interactive_artifact tool part in forked session")
        }
      },
    })
  }, 60_000)

  test("BR-02: stashApply(pop: true) conflict throws local_changes_conflict with blockingPaths, keeps stash, and publishes watcher updates", async () => {
    await using project = await tmpdir({ git: true })
    await Bun.write(path.join(project.path, "conflict.txt"), "resolved\n")
    await Bun.write(path.join(project.path, "base.txt"), "base\n")
    await runFixtureGit(project.path, ["add", "conflict.txt", "base.txt"])
    await runFixtureGit(project.path, ["commit", "-m", "initial files"])

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Bun.write(path.join(project.path, "conflict.txt"), "replay stash\n")
        await Bun.write(path.join(project.path, "base.txt"), "applied line\n")
        await Vcs.stashPush({ message: "replay conflict", includeUntracked: false })
        const stashes = await Vcs.stashes()
        expect(stashes.length).toBe(1)
        const targetStash = stashes[0]!

        await Bun.write(path.join(project.path, "conflict.txt"), "new main\n")
        await runFixtureGit(project.path, ["add", "conflict.txt"])
        await runFixtureGit(project.path, ["commit", "-m", "changed on main"])

        const updatedPaths: string[] = []
        const unsubscribe = Bus.subscribe(FileWatcher.Event.Updated, (event) => {
          updatedPaths.push(path.relative(project.path, event.properties.file).replace(/\\/g, "/"))
        })

        let caught: unknown
        try {
          await Vcs.stashApply({ ref: targetStash.ref, expectedOid: targetStash.oid, pop: true })
        } catch (error) {
          caught = error
        } finally {
          unsubscribe()
        }

        expect(Vcs.PrerequisiteError.isInstance(caught)).toBe(true)
        const err = caught as InstanceType<typeof Vcs.PrerequisiteError>
        expect(err.data.reason).toBe("local_changes_conflict")
        expect(err.data.blockingPaths).toContain("conflict.txt")
        expect(err.data.message.length).toBeGreaterThan(0)

        const remainingStashes = await Vcs.stashes()
        expect(remainingStashes.length).toBe(1)
        expect(remainingStashes[0]!.oid).toBe(targetStash.oid)

        expect(updatedPaths).toContain("conflict.txt")
        expect(updatedPaths).toContain("base.txt")
      },
    })
  }, 60_000)
})
