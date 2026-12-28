import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { createServer } from "node:http"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { Global } from "@/global"
import { McpAuth } from "@/mcp/auth"
import { McpDiscovery } from "@/mcp/discovery"
import { Instance } from "@/project/instance"
import { Server } from "@/server/server"
import { tmpdir } from "../fixture/fixture"

const statePath = path.join(Global.Path.data, "external-asset-discovery-state.json")

async function resetGlobalMcp() {
  await updateGlobalConfigPatchAtomic(() => ({
    mcp: { global_docs: null },
  }))
  Config.global.reset()
  await Config.state.resetAll()
}

beforeEach(async () => {
  await rm(statePath, { force: true })
  await resetGlobalMcp()
})

afterEach(async () => {
  await rm(statePath, { force: true })
  await resetGlobalMcp()
})

describe.serial("External cross-ecosystem MCP static discovery and controlled import", () => {
  test(
    "statically scans Claude, Codex TOML, DSH Cordis YAML, and Cursor MCP definitions with secret redaction and native equivalence detection",
    async () => {
    await using mockHome = await tmpdir()
    await using project = await tmpdir({ git: true })

    const codexHomeDir = path.join(mockHome.path, ".codex")
    const dshHomeDir = path.join(mockHome.path, ".dsh")
    const cursorDir = path.join(project.path, ".cursor")

    await mkdir(codexHomeDir, { recursive: true })
    await mkdir(path.join(dshHomeDir, "profiles", "default"), { recursive: true })
    await mkdir(cursorDir, { recursive: true })

    // 1. Claude ~/.claude.json with inline token query & env var
    await writeFile(
      path.join(mockHome.path, ".claude.json"),
      JSON.stringify({
        mcpServers: {
          context7: {
            type: "http",
            url: "https://mcp.context7.example/mcp?apiKey=sk-live-super-secret-query-123456",
            headers: {
              Authorization: "Bearer sk-live-header-secret-987654321",
            },
          },
        },
      }),
      "utf8",
    )

    // 2. Codex config.toml with stdio + streamable-http bearer_token_env_var
    await writeFile(
      path.join(codexHomeDir, "config.toml"),
      [
        "[mcp_servers.codex_sqlite]",
        'command = "npx"',
        'args = ["-y", "@modelcontextprotocol/server-sqlite", "--token=sk-inline-arg-secret-123456789"]',
        "",
        "[mcp_servers.codex_sqlite.env]",
        'SQLITE_TOKEN = "sk-env-sqlite-secret-123456789"',
        "",
        "[mcp_servers.linear_remote]",
        'url = "https://mcp.linear.example/mcp"',
        'bearer_token_env_var = "LINEAR_API_TOKEN"',
      ].join("\n"),
      "utf8",
    )

    // 3. DSH cordis.patch.yml with !!js process.env.GITHUB_TOKEN and native-equivalent plugins
    await writeFile(
      path.join(dshHomeDir, "profiles", "default", "cordis.patch.yml"),
      [
        "plugins:",
        "  - id: mcp-github",
        "    name: '@deepseek-ai/dsh-mcp-client'",
        "    config:",
        "      serverName: dsh-github",
        "      transport: stdio",
        "      command: npx",
        "      args:",
        "        - -y",
        "        - '@modelcontextprotocol/server-github'",
        "      env:",
        "        GITHUB_TOKEN: !js process.env.GITHUB_TOKEN",
        "  - id: vision-builtin",
        "    name: '@anionex/dsh-vision-toolkit'",
        "    config: {}",
        "  - id: browser-builtin",
        "    name: '@playwright/mcp'",
        "    config: {}",
      ].join("\n"),
      "utf8",
    )

    // 4. Cursor project mcp.json with ${workspaceFolder} and ${env:CURSOR_DB_URL}
    await writeFile(
      path.join(cursorDir, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "cursor-fs": {
            command: "npx",
            args: ["-y", "@modelcontextprotocol/server-filesystem", "${workspaceFolder}"],
            env: {
              CURSOR_DB_URL: "${env:CURSOR_DB_URL}",
            },
          },
        },
      }),
      "utf8",
    )

    const probeEnv: NodeJS.ProcessEnv = {
      CODEX_HOME: codexHomeDir,
      DSH_HOME: dshHomeDir,
      LINEAR_API_TOKEN: "lin_api_test_present",
      CURSOR_DB_URL: "postgres://localhost:5432/app",
    }

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const report = await McpDiscovery.scan({
          scope: "project",
          probe: {
            home: mockHome.path,
            env: probeEnv,
            projectDir: project.path,
          },
        })

        const byName = new Map(report.items.map((item) => [item.name, item]))

        expect(byName.get("context7")).toMatchObject({
          name: "context7",
          ecosystem: "claude",
          transport: "streamable-http",
          summary: "https://mcp.context7.example/mcp",
          status: "unsupported",
          reason: "Global MCP imports cannot store static credentials. Use project scope or an environment reference.",
        })

        expect(byName.get("codex_sqlite")).toMatchObject({
          name: "codex_sqlite",
          ecosystem: "codex",
          transport: "stdio",
          summary: "npx -y @modelcontextprotocol/server-sqlite --token=<redacted>",
          envVarNames: ["SQLITE_TOKEN"],
          status: "unsupported",
          reason: "Static command or environment credentials require environment references.",
        })

        expect(byName.get("linear_remote")).toMatchObject({
          name: "linear_remote",
          ecosystem: "codex",
          transport: "streamable-http",
          summary: "https://mcp.linear.example/mcp",
          envVarNames: ["LINEAR_API_TOKEN"],
          missingEnvVars: [],
          status: "importable",
        })

        expect(byName.get("dsh-github")).toMatchObject({
          name: "dsh-github",
          ecosystem: "dsh",
          transport: "stdio",
          summary: "npx -y @modelcontextprotocol/server-github",
          envVarNames: ["GITHUB_TOKEN"],
          missingEnvVars: ["GITHUB_TOKEN"],
          status: "importable",
        })

        expect(byName.get("@anionex/dsh-vision-toolkit")).toMatchObject({
          name: "@anionex/dsh-vision-toolkit",
          ecosystem: "dsh",
          status: "native_equivalent",
          nativeEquivalent: {
            kind: "tool",
            id: "vision_inspect",
          },
        })

        expect(byName.get("@playwright/mcp")).toMatchObject({
          name: "@playwright/mcp",
          ecosystem: "dsh",
          status: "native_equivalent",
          nativeEquivalent: {
            kind: "tool",
            id: "browser",
          },
        })

        expect(byName.get("cursor-fs")).toMatchObject({
          name: "cursor-fs",
          ecosystem: "cursor",
          sourceScope: "project",
          envVarNames: ["CURSOR_DB_URL"],
          recommendedTargetScope: "project",
          status: "importable",
        })
      },
    })
  },
    20_000,
  )

  test(
    "handles name conflicts, persists dismissed fingerprints, imports into project and global configs safely, and serves HTTP discovery endpoints",
    async () => {
      const globalCodexConfig = path.join(Global.Path.home, ".codex", "config.toml")
      const localVaultServer = createServer((_req, res) => {
        res.writeHead(404, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: "mock endpoint" }))
      })
      await new Promise<void>((resolve) => localVaultServer.listen(0, "127.0.0.1", resolve))
      const addr = localVaultServer.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      const vaultUrl = `http://127.0.0.1:${port}/sse`

      await using project = await tmpdir({
        git: true,
        config: {
          mcp: {
            shared_db: {
              type: "local",
              command: [process.execPath, "-e", "process.exit(0)"],
              enabled: false,
            },
          },
        },
      })

      try {
        await mkdir(path.join(project.path, ".codex"), { recursive: true })
        await mkdir(path.join(Global.Path.home, ".codex"), { recursive: true })
        await writeFile(
          path.join(project.path, ".mcp.json"),
          JSON.stringify({
            mcpServers: {
              shared_db: {
                command: process.execPath,
                args: ["-e", "process.exit(1)"],
              },
              remote_vault: {
                type: "sse",
                url: vaultUrl,
                headers: {
                  Authorization: "Bearer sk-vault-static-project-secret-123456",
                },
              },
            },
          }),
          "utf8",
        )

        await writeFile(
          globalCodexConfig,
          [
            "[mcp_servers.global_docs]",
            `command = ${JSON.stringify(process.execPath)}`,
            'args = ["-e", "process.exit(2)"]',
          ].join("\n"),
          "utf8",
        )

        await Instance.provide({
          directory: project.path,
          fn: async () => {
            const initial = await McpDiscovery.scan({
              scope: "project",
              probe: { home: Global.Path.home, env: {}, projectDir: project.path },
            })
            const byName = new Map(initial.items.map((item) => [item.name, item]))

            const conflictItem = byName.get("shared_db")!
            expect(conflictItem.status).toBe("name_conflict")
            expect(conflictItem.suggestedTargetName).toBe("claude-shared_db")

            const vaultItem = byName.get("remote_vault")!
            expect(vaultItem.status).toBe("importable")
            expect(vaultItem.transport).toBe("sse")

            const globalDocsItem = byName.get("global_docs")!
            expect(globalDocsItem.status).toBe("importable")

            // Dismiss and verify persisted dismissed state, then restore
            const dismissRes = await McpDiscovery.dismiss({
              fingerprints: [globalDocsItem.fingerprint],
            })
            expect(dismissRes.ok).toBe(true)

            const afterDismiss = await McpDiscovery.scan({
              scope: "project",
              probe: { home: Global.Path.home, env: {}, projectDir: project.path },
            })
            expect(afterDismiss.items.find((i) => i.id === globalDocsItem.id)?.dismissed).toBe(true)

            await McpDiscovery.dismiss({
              fingerprints: [globalDocsItem.fingerprint],
              restore: true,
            })

            // Import conflict item + static-secret SSE item into project scope, and global_docs into global scope
            const projectImport = await McpDiscovery.importItems({
              scope: "project",
              probe: { home: Global.Path.home, env: {}, projectDir: project.path },
              request: {
                targetScope: "project",
                items: [{ targetID: conflictItem.id }, { targetID: vaultItem.id }],
              },
            })
            expect(projectImport.imported).toEqual([
              { targetID: conflictItem.id, name: "claude-shared_db", targetScope: "project" },
              { targetID: vaultItem.id, name: "remote_vault", targetScope: "project" },
            ])

            // Verify project opencorvus.jsonc stores credential reference instead of plaintext secret, while McpAuth holds the secret
            const projectConfigRaw = await readFile(path.join(project.path, ".opencorvus", "opencorvus.jsonc"), "utf8")
            const projectConfigJson = JSON.parse(projectConfigRaw) as { mcp: Record<string, unknown> }
            expect(projectConfigJson.mcp["claude-shared_db"]).toMatchObject({
              type: "local",
              command: [process.execPath, "-e", "process.exit(1)"],
              enabled: true,
            })
            expect(projectConfigJson.mcp["remote_vault"]).toMatchObject({
              type: "remote",
              url: vaultUrl,
              transport: "sse",
              oauth: false,
              credential: { type: "bearer" },
            })
            const storedEntry = await McpAuth.get(
              McpAuth.scopedKey({ projectID: Instance.project.id, mcpName: "remote_vault" }),
            )
            expect(storedEntry?.staticCredential?.secret).toBe("sk-vault-static-project-secret-123456")

            // Re-scan should now classify both imported items as already_configured
            const afterImport = await McpDiscovery.scan({
              scope: "project",
              probe: { home: Global.Path.home, env: {}, projectDir: project.path },
            })
            const postMap = new Map(afterImport.items.map((i) => [i.name, i]))
            expect(postMap.get("shared_db")?.status).toBe("already_configured")
            expect(postMap.get("remote_vault")?.status).toBe("already_configured")

            // Verify HTTP routes (/mcp/discovery and /global/mcp/discovery/import)
            const app = Server.App()
            const getProjectRes = await app.fetch(
              new Request(`http://opencorvus.local/mcp/discovery?directory=${encodeURIComponent(project.path)}`),
            )
            expect(getProjectRes.status).toBe(200)
            const getProjectBody = (await getProjectRes.json()) as McpDiscovery.Report
            expect(getProjectBody.scope).toBe("project")
            expect(getProjectBody.items.some((i) => i.name === "global_docs")).toBe(true)

            const globalImportRes = await app.fetch(
              new Request("http://opencorvus.local/global/mcp/discovery/import", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  items: [{ targetID: globalDocsItem.id }],
                }),
              }),
            )
            expect(globalImportRes.status).toBe(200)
            const globalImportBody = (await globalImportRes.json()) as McpDiscovery.ImportResult
            expect(globalImportBody.imported).toEqual([
              { targetID: globalDocsItem.id, name: "global_docs", targetScope: "global" },
            ])
          },
        })
      } finally {
        await new Promise<void>((resolve) => localVaultServer.close(() => resolve()))
        await rm(globalCodexConfig, { force: true })
      }
    },
    25_000,
  )
})

test("import reserves configured and batch names and diagnoses a repeated source", async () => {
  await using project = await tmpdir({ git: true, config: {
    mcp: { occupied: { type: "local", command: ["existing"], enabled: false } },
  } })
  await writeFile(path.join(project.path, ".mcp.json"), JSON.stringify({
    mcpServers: { one: { command: "first" }, two: { command: "second" } },
  }))
  await Instance.provide({ directory: project.path, fn: async () => {
    const scope = "project" as const
    const probe = { home: project.path, env: {}, projectDir: project.path }
    const scanned = await McpDiscovery.scan({ scope, probe })
    const id = (name: string) => scanned.items.find((item) => item.name === name)!.id
    const result = await McpDiscovery.importItems({ scope, probe, request: {
      targetScope: scope, items: [
        { targetID: id("two"), targetName: "occupied" },
        { targetID: id("one"), targetName: "free" },
        { targetID: id("two"), targetName: "free" },
      ],
    } })
    expect(result.skipped).toEqual(["occupied", "free"].map((name) => ({
      targetID: id("two"), reason: `name_conflict: project MCP server '${name}' is already reserved`,
    })))
    expect(result.imported).toEqual([{ targetID: id("one"), targetScope: scope, name: "free" }])
    expect((await Config.get()).mcp).toMatchObject({ occupied: { command: ["existing"] }, free: { command: ["first"] } })
    const repeat = await McpDiscovery.importItems({ scope, probe, request: {
      items: [{ targetID: id("one"), targetName: "renamed" }],
    } })
    expect(repeat.skipped).toEqual([{ targetID: id("one"), reason: "already_configured" }])
  } })
})
