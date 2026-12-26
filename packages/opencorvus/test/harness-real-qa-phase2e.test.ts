import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { MCP } from "@/mcp"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"
import { Instance } from "@/project/instance"
import { AutomationService } from "@/scheduler/automation-service"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { Worktree } from "@/worktree"
import { WorktreeDirtyError } from "@/worktree/contracts"
import { hostGit } from "@/util/git"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const MCP_FIXTURE = path.resolve(import.meta.dir, "fixture/search-native-mcp-server.mjs")

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function commitTrackedFiles(directory: string, files: Record<string, string>) {
  const run = async (args: string[]) => {
    const result = await hostGit(args, { cwd: directory, timeoutProfile: "fast" })
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${new TextDecoder().decode(result.stderr)}`)
    }
  }
  for (const [relative, content] of Object.entries(files)) {
    const full = path.join(directory, relative)
    await fs.mkdir(path.dirname(full), { recursive: true })
    await fs.writeFile(full, content, "utf8")
  }
  await run(["add", ...Object.keys(files)])
  await run(["commit", "-m", "add tracked fixtures"])
}

describe("Phase 2E real-machine QA root-cause contracts", () => {
  test("R2-03: manual MCP disconnect closes session stdio servers and blocks catalog respawn until reconnect", async () => {
    await using project = await memoryProject("qa-r2-03-mcp-disconnect")
    const statePath = path.join(project.path, "mcp-state.json")
    const logPath = path.join(project.path, "mcp-calls.jsonl")
    await fs.writeFile(
      statePath,
      JSON.stringify({
        tools: [{ name: "echo", description: "Echo input", inputSchema: { type: "object", properties: {} } }],
      }),
      "utf8",
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          mcp: {
            searchnative: {
              type: "local",
              command: [process.execPath, MCP_FIXTURE, statePath, logPath],
              timeout: 10_000,
            },
          },
        })
        const cfg = await Config.get()
        const session = await Session.create({ kind: "assistant", title: "MCP disconnect session" })
        await HostSessionMcpRuntime.prepareCatalog(cfg, session.id, ["searchnative"])
        expect(HostSessionMcpRuntime.catalogSnapshots(session.id).flatMap((s) => s.tool_ids)).toEqual([
          "searchnative_echo",
        ])
        expect((await MCP.connectionStats()).localStdioTransports).toBeGreaterThanOrEqual(1)

        await MCP.disconnect("searchnative")
        expect((await MCP.status()).searchnative).toEqual({ status: "disabled", reason: "manual_disconnect" })
        expect(HostSessionMcpRuntime.catalogSnapshots(session.id)).toEqual([])
        expect((await MCP.connectionStats()).localStdioTransports).toBe(0)

        await HostSessionMcpRuntime.prepareCatalog(cfg, session.id, ["searchnative"])
        expect(HostSessionMcpRuntime.catalogSnapshots(session.id)).toEqual([])
        expect((await MCP.connectionStats()).localStdioTransports).toBe(0)

        await MCP.connect("searchnative")
        expect((await MCP.status()).searchnative).toEqual({ status: "connected" })
        await HostSessionMcpRuntime.prepareCatalog(cfg, session.id, ["searchnative"])
        expect(HostSessionMcpRuntime.catalogSnapshots(session.id).flatMap((s) => s.tool_ids)).toEqual([
          "searchnative_echo",
        ])
      },
    })
  }, 30_000)

  test("R2-15: DELETE /mcp immediately terminates session-scoped local stdio transports", async () => {
    await using project = await memoryProject("qa-r2-15-mcp-delete")
    const statePath = path.join(project.path, "mcp-state.json")
    const logPath = path.join(project.path, "mcp-calls.jsonl")
    await fs.writeFile(
      statePath,
      JSON.stringify({
        tools: [{ name: "echo", description: "Echo input", inputSchema: { type: "object", properties: {} } }],
      }),
      "utf8",
    )

    const app = Server.App()
    const headers = { "x-opencorvus-directory": project.path, "Content-Type": "application/json" }
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          mcp: {
            searchnative: {
              type: "local",
              command: [process.execPath, MCP_FIXTURE, statePath, logPath],
              timeout: 10_000,
            },
          },
        })
        const cfg = await Config.get()
        const session = await Session.create({ kind: "assistant", title: "MCP delete session" })
        await HostSessionMcpRuntime.prepareCatalog(cfg, session.id, ["searchnative"])
        expect(HostSessionMcpRuntime.catalogSnapshots(session.id).flatMap((s) => s.tool_ids)).toEqual([
          "searchnative_echo",
        ])
        expect((await MCP.connectionStats()).localStdioTransports).toBeGreaterThanOrEqual(1)

        const deleted = await app.request("/mcp", {
          method: "DELETE",
          headers,
          body: JSON.stringify({ names: ["searchnative"] }),
        })
        expect(deleted.status).toBe(200)
        expect(HostSessionMcpRuntime.catalogSnapshots(session.id)).toEqual([])
        expect((await MCP.connectionStats()).localStdioTransports).toBe(0)
      },
    })
  }, 30_000)

  test("R2-01: WorktreeDirtyError reports verbatim modified tracked paths without trimming leading status whitespace", async () => {
    await using project = await memoryProject("qa-r2-01-dirty-paths")
    await commitTrackedFiles(project.path, { "A.txt": "original\n", "B.txt": "beta\n" })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const created = await Worktree.create({ name: "dirty-path-check" })
        await fs.writeFile(path.join(created.directory, "A.txt"), "modified\n", "utf8")
        await fs.writeFile(path.join(created.directory, "U.txt"), "untracked\n", "utf8")

        let caught: unknown
        try {
          await Worktree.remove({ directory: created.directory, occurrenceID: created.occurrenceID })
        } catch (error) {
          caught = error
        }
        expect(WorktreeDirtyError.isInstance(caught)).toBe(true)
        const data = (caught as InstanceType<typeof WorktreeDirtyError>).data
        expect(data.dirtyPaths).toEqual(["A.txt", "U.txt"])
        expect(data.dirtyDigest).toMatch(/^[a-f0-9]{64}$/)

        await expect(
          Worktree.remove({
            directory: created.directory,
            occurrenceID: created.occurrenceID,
            forceDirtyDigest: data.dirtyDigest,
          }),
        ).resolves.toBe(true)
      },
    })
  }, 30_000)

  test("F-05: GET /config/providers selects eligible chat defaults and omits non-chat-only providers", async () => {
    await using project = await memoryProject("qa-f05-config-providers")
    const app = Server.App()
    const headers = { "x-opencorvus-directory": project.path }

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          provider: {
            "qa-mixed": {
              name: "QA Mixed",
              api: "http://127.0.0.1:19991/v1",
              options: { apiKey: "test-key" },
              models: {
                "aaa-image-gen": {
                  name: "AAA Image Gen",
                  modalities: { input: ["text"], output: ["text", "image"] },
                },
                "zzz-chat": {
                  name: "ZZZ Chat",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                },
              },
            },
            "qa-embed-only": {
              name: "QA Embed Only",
              api: "http://127.0.0.1:19992/v1",
              options: { apiKey: "test-key" },
              models: {
                "text-embedding-3-large": {
                  name: "Embedding",
                  modalities: { input: ["text"], output: ["text"] },
                },
              },
            },
          },
        })
      },
    })

    const res = await app.request("/config/providers", { headers })
    expect(res.status).toBe(200)
    const body = (await res.json()) as { default: Record<string, string> }
    expect(body.default["qa-mixed"]).toBe("zzz-chat")
    expect(body.default["qa-embed-only"]).toBeUndefined()
  }, 30_000)

  test("F-22: recurring automation clears nextRun when its bound session is physically deleted", async () => {
    await using project = await memoryProject("qa-f22-deleted-target")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Ephemeral automation target" })
        const created = await AutomationService.create({
          name: "Session bound automation",
          target: { scope: "session", sessionId: session.id },
          recurrence: "DTSTART:20990101T000000Z\nRRULE:FREQ=DAILY",
          prompt: "Check status",
        })
        const before = AutomationService.list().find((item) => item.id === created.id)
        expect(before?.targetSession).toMatchObject({ id: session.id })
        expect(typeof before?.nextRun).toBe("number")

        Database.immediateTransaction((db) =>
          Session.deleteExactTreeInProject(db, {
            sessionID: session.id,
            projectID: Instance.project.id,
            expectedSessionIDs: [session.id],
          }),
        )

        const after = AutomationService.list().find((item) => item.id === created.id)
        expect(after?.targetSession).toBeNull()
        expect(after?.nextRun).toBeNull()
      },
    })
  }, 30_000)
})
