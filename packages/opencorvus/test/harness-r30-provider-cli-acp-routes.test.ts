import { afterEach, describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ACP } from "@/acp/agent"
import { effectiveAcpSelection } from "@/acp/agent-options"
import { Auth } from "@/auth"
import { bootstrap } from "@/cli/bootstrap"
import { commands } from "@/cli/command-info"
import { ConfigCommand } from "@/cli/cmd/config"
import { loadMcpListView } from "@/cli/cmd/mcp"
import { ModelsCommand } from "@/cli/cmd/models"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import { registeredDirectories } from "@/project/project-registry"
import { removalPatch, removeProvider } from "@/provider/removal"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { createOpenCorvusClient } from "@opencorvus-ai/sdk"
import { createInProcessFetch } from "@/server/in-process-client"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function runCliConfig(argv: string[]) {
  const chunks: string[] = []
  const errs: string[] = []
  const origWrite = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  const prevExitCode = process.exitCode
  process.exitCode = 0
  process.stdout.write = ((chunk: string | Uint8Array) => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stdout.write
  process.stderr.write = ((chunk: string | Uint8Array) => {
    errs.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"))
    return true
  }) as typeof process.stderr.write
  try {
    const yargs = (await import("yargs")).default
    let invoked = false
    const parser = yargs(["config", ...argv])
      .scriptName("opencorvus")
      .exitProcess(false)
      .command({
        ...ConfigCommand,
        handler: async (args) => {
          invoked = true
          await ConfigCommand.handler(args as never)
        },
      })
      .fail((msg, err) => {
        throw err ?? new Error(msg)
      })
    await parser.parseAsync()
    if (!invoked) throw new Error("ConfigCommand handler did not run")
    return {
      exitCode: process.exitCode ?? 0,
      stdout: chunks.join(""),
      stderr: errs.join(""),
    }
  } finally {
    process.stdout.write = origWrite
    process.stderr.write = origErr
    process.exitCode = prevExitCode ?? 0
  }
}

describe("R30 harness positive contract tests", () => {
  test("R30-01: removalPatch emits empty patch for unreferenced provider, preserves clean repo, and reports honest unresolved credential receipts", async () => {
    expect(removalPatch({}, "ghost-r30")).toEqual({ patch: {}, dependencies: [] })
    expect(removalPatch({ enabled_providers: ["a", "b"] }, "ghost-r30")).toEqual({
      patch: { enabled_providers: ["a", "b"] },
      dependencies: [],
    })

    await using project = await memoryProject("r30-provider-clean")
    const beforeEntries = (await fs.readdir(project.path)).sort()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const cleanReceipt = await removeProvider({ providerID: "ghost-r30", scope: "project" })
        expect(cleanReceipt).toEqual({
          providerID: "ghost-r30",
          scope: "project",
          status: "committed",
          config: "committed",
          removedReferences: [],
          credential: "absent",
          residue: [],
        })
        expect((await fs.readdir(project.path)).sort()).toEqual(beforeEntries)

        // When dependency inspection fails and no stored credential exists, the receipt reports committed + absent.
        using failedSnapshot = spyOn(Config, "getGlobal").mockRejectedValue(new Error("Global snapshot unreadable"))
        const absentUnresolved = await removeProvider({ providerID: "ghost-r30", scope: "project" })
        expect(absentUnresolved).toEqual({
          providerID: "ghost-r30",
          scope: "project",
          status: "committed",
          config: "committed",
          removedReferences: [],
          credential: "absent",
          residue: [],
        })

        // When a stored credential actually exists and dependency inspection fails, the receipt reports residue.
        await Auth.set("ghost-r30-stored", { type: "api", key: "secret-r30" })
        try {
          const retainedUnresolved = await removeProvider({ providerID: "ghost-r30-stored", scope: "project" })
          expect(retainedUnresolved).toEqual({
            providerID: "ghost-r30-stored",
            scope: "project",
            status: "committed_with_residue",
            config: "committed",
            removedReferences: [],
            credential: "residue",
            residue: [
              {
                owner: "credential",
                message: "Credential retained because dependency inspection could not be completed",
              },
            ],
          })
        } finally {
          failedSnapshot.mockRestore()
          await Auth.remove("ghost-r30-stored")
        }
      },
    })
  }, 60_000)

  test("R30-02: read-only CLI inspection paths execute without persisting ghost project rows", async () => {
    await using fresh = await memoryDirectory("r30-readonly-cli")
    const beforeRegistered = [...registeredDirectories()].sort()

    // Direct bootstrap with persistRegistration: false
    const identityResult = await bootstrap(
      fresh.path,
      async () => ({ dir: Instance.directory, hasProjectId: Boolean(Instance.project.id) }),
      "identity",
      { persistRegistration: false },
    )
    expect(identityResult.hasProjectId).toBe(true)
    expect([...registeredDirectories()].sort()).toEqual(beforeRegistered)

    // opencorvus config get model --dir <fresh>
    const configResult = await runCliConfig(["get", "model", "--dir", fresh.path, "--json"])
    expect(configResult.exitCode).toBe(0)
    expect([...registeredDirectories()].sort()).toEqual(beforeRegistered)

    // opencorvus mcp list --dir <fresh>
    const mcpView = await loadMcpListView({ dir: fresh.path })
    expect(mcpView.scope).toBe("local_config")
    expect([...registeredDirectories()].sort()).toEqual(beforeRegistered)

    // opencorvus models --dir <fresh>
    const origWrite = process.stdout.write.bind(process.stdout)
    process.stdout.write = (() => true) as typeof process.stdout.write
    try {
      await ModelsCommand.handler({
        _: ["models"],
        $0: "opencorvus",
        dir: fresh.path,
      } as never)
    } finally {
      process.stdout.write = origWrite
    }
    expect([...registeredDirectories()].sort()).toEqual(beforeRegistered)
  }, 60_000)

  test("R30-03: config set <absent> null is a zero-disk-write no-op and --global runs independently of project directory and rejects --dir", async () => {
    await using project = await memoryProject("r30-config-set-null")
    const beforeEntries = (await fs.readdir(project.path)).sort()

    // Setting an absent nested provider key to null must leave the clean repo untouched.
    const setNullResult = await runCliConfig(["set", "provider.ghost.models", "null", "--dir", project.path, "--json"])
    expect(setNullResult.exitCode).toBe(0)
    expect(JSON.parse(setNullResult.stdout)).toMatchObject({
      key: "provider.ghost.models",
      action: "set",
    })
    expect((await fs.readdir(project.path)).sort()).toEqual(beforeEntries)

    // Mutually exclusive --global + --dir must fail with explicit validation message.
    await expect(runCliConfig(["path", "--global", "--dir", project.path])).rejects.toThrow(
      /global.*dir|dir.*global/i,
    )

    // Global config path and validate succeed without entering any project directory identity.
    const globalPathResult = await runCliConfig(["path", "--global", "--json"])
    expect(globalPathResult.exitCode).toBe(0)
    expect(JSON.parse(globalPathResult.stdout)).toBe(Config.globalConfigFile())

    const globalValidateResult = await runCliConfig(["validate", "--global", "--json"])
    expect(globalValidateResult.exitCode).toBe(0)
    expect(JSON.parse(globalValidateResult.stdout)).toEqual({
      valid: true,
      scope: "global",
      path: Config.globalConfigFile(),
    })
  }, 60_000)

  test("R30-04: ACP explicit base-model selection stores null variant and clears inherited default variant", async () => {
    await using project = await memoryProject("r30-acp-variant")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: "local/role",
          small_model: "local/role",
          enabled_providers: ["local"],
          agent: { coding: { model: "local/role", variant: "deep" } },
          provider: {
            local: {
              name: "Local",
              npm: "@ai-sdk/openai-compatible",
              api: "http://127.0.0.1:1/v1",
              models: {
                role: {
                  name: "Role",
                  reasoning: true,
                  variants: {
                    deep: { reasoningEffort: "high" },
                    brief: { reasoningEffort: "low" },
                  },
                  limit: { context: 100_000, output: 1000 },
                },
              },
            },
          },
        })
        const { id } = await Session.create({ kind: "assistant", title: "ACP Variant Contract" })

        // Inherited default when variant is undefined
        expect(await effectiveAcpSelection({ id, cwd: project.path, modeId: "coding" })).toEqual({
          model: { providerID: "local", modelID: "role" },
          variant: "deep",
        })
        // Explicit base model when variant is null clears inherited default
        expect(
          await effectiveAcpSelection({
            id,
            cwd: project.path,
            modeId: "coding",
            model: { providerID: "local", modelID: "role" },
            variant: null,
          }),
        ).toEqual({
          model: { providerID: "local", modelID: "role" },
          variant: undefined,
        })
      },
    })

    // Exercise live ACP.Agent.setSessionConfigOption end-to-end against in-process SDK
    const sdk = createOpenCorvusClient({
      baseUrl: "http://opencorvus.internal",
      fetch: createInProcessFetch(),
      directory: project.path,
    })
    const connectionAbort = new AbortController()
    const connection = {
      signal: connectionAbort.signal,
      sessionUpdate: async () => undefined,
      requestPermission: async () => ({ outcome: { outcome: "cancelled" as const } }),
    }
    const agent = new ACP.Agent(connection as never, { sdk })
    try {
      const created = await agent.newSession({ cwd: project.path, mcpServers: [] })
      const initialModel = created.configOptions?.find((o) => o.id === "model")
      expect(initialModel).toMatchObject({ currentValue: "local/role/deep" })

      const cleared = await agent.setSessionConfigOption({
        sessionId: created.sessionId,
        configId: "model",
        value: "local/role",
      })
      const clearedModel = cleared.configOptions?.find((o) => o.id === "model")
      expect(clearedModel).toMatchObject({ currentValue: "local/role" })
      expect(cleared._meta).toMatchObject({
        opencorvus: {
          modelId: "local/role",
          variant: null,
        },
      })

      const selectedBrief = await agent.setSessionConfigOption({
        sessionId: created.sessionId,
        configId: "model",
        value: "local/role/brief",
      })
      expect(selectedBrief.configOptions?.find((o) => o.id === "model")).toMatchObject({
        currentValue: "local/role/brief",
      })
      expect(selectedBrief._meta).toMatchObject({
        opencorvus: {
          modelId: "local/role",
          variant: "brief",
        },
      })
    } finally {
      connectionAbort.abort()
      await agent.close()
    }
  }, 60_000)

  test("R30-05: clean HTTP routes enforce strict query validation and empty-body validation with 400", async () => {
    await using project = await memoryProject("r30-strict-routes")
    const dir = encodeURIComponent(project.path)
    const app = Server.App()
    const request = (url: string, init?: RequestInit) => app.request(`http://127.0.0.1${url}`, init)

    const cases: Array<[string, RequestInit?]> = [
      [`/log?directory=${dir}&bogus=1`],
      [`/log/tail?directory=${dir}&bogus=1`],
      [`/provider/discovery?directory=${dir}&bogus=1`],
      [`/provider/ghost-r30?directory=${dir}&bogus=1`, { method: "DELETE" }],
      [`/provider/refresh?directory=${dir}&bogus=1`, { method: "POST" }],
      [`/provider/models/refresh?directory=${dir}&bogus=1`, { method: "POST" }],
      [`/global/providers/discovery?bogus=1`],
      [`/global/mcp/discovery?bogus=1`],
      [`/global/providers/refresh?bogus=1`, { method: "POST" }],
      [`/global/providers/models/refresh?bogus=1`, { method: "POST" }],
      [`/global/providers/ghost-r30?bogus=1`, { method: "DELETE" }],
      [`/global/projects/discover?bogus=1`],
      [`/global/projects/check-directory?path=${dir}&bogus=1`],
      [`/global/web-embed-probe?url=${encodeURIComponent("https://example.com")}&bogus=1`],
      [`/global/welcome-suggestions/refresh?bogus=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }],
      [`/session/status?directory=${dir}&bogus=1`],
      [`/coding/cli/profiles?directory=${dir}&bogus=1`],
      [`/computer/health?directory=${dir}&bogus=1`],
      [`/mailbox/read-all?bogus=1`, { method: "PATCH" }],
      [
        `/mailbox/msg_nonexistent`,
        { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ extra: true }) },
      ],
      [`/global/tasks?bogus=1`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }],
    ]

    for (const [url, init] of cases) {
      const response = await request(url, init)
      expect(response.status, `${init?.method ?? "GET"} ${url}`).toBe(400)
    }

    // Valid requests without unknown params succeed cleanly on representative routes
    const validStatus = await request(`/session/status?directory=${dir}`)
    expect(validStatus.status).toBe(200)
    const validDiscover = await request(`/global/projects/discover`)
    expect(validDiscover.status).toBe(200)
    const validCheckDir = await request(`/global/projects/check-directory?path=${dir}`)
    expect(validCheckDir.status).toBe(200)
    expect(await validCheckDir.json()).toEqual({ directory: path.resolve(project.path) })
  }, 60_000)

  test("R30-06: CLI export command description documents all supported formats", () => {
    expect(commands.export.describe).toBe("export session data as JSON, Markdown, or text")
  })
})
