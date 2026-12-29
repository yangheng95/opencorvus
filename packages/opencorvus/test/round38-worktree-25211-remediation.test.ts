import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { parseAcpMcpServersRecord, validateRawAcpMcpServers } from "@/acp/mcp-servers"
import { Config } from "@/config/config"
import { EngineTaskTable } from "@/engine/engine.sql"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { removalPatch } from "@/provider/removal"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database } from "@/storage/db"
import { nonBlankUnicodeString } from "@/util/unicode-schema"
import { create as createAutomation, update as updateAutomation } from "@/scheduler/automation/commands"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { SkillManager } from "@/skill/manager"

const cleanupDirs: string[] = []

async function makeTempGitDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "pipe" })
  await fs.writeFile(path.join(dir, "seed.txt"), "seed\n", "utf8")
  execFileSync("git", ["add", "seed.txt"], { cwd: dir, stdio: "pipe" })
  execFileSync("git", ["commit", "-q", "-m", "init"], {
    cwd: dir,
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "R38 Test",
      GIT_AUTHOR_EMAIL: "r38@example.com",
      GIT_COMMITTER_NAME: "R38 Test",
      GIT_COMMITTER_EMAIL: "r38@example.com",
    },
  })
  return dir
}

async function readSSEChunkUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  predicate: (accumulated: string) => boolean,
  timeoutMs = 5000,
): Promise<{ text: string; done: boolean }> {
  const decoder = new TextDecoder()
  let accumulated = ""
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const remaining = Math.max(10, deadline - Date.now())
    const next = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("SSE read timeout")), remaining)),
    ])
    if (next.done) return { text: accumulated, done: true }
    accumulated += decoder.decode(next.value, { stream: true })
    if (predicate(accumulated)) return { text: accumulated, done: false }
  }
  throw new Error(`SSE predicate timed out. Accumulated:\n${accumulated}`)
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("Round 38 Worktree Remediation Positive Contracts (EQ-01, ER-01, ER-03..ER-07)", () => {
  test("EQ-01: established GET /task/:taskID/events SSE stream terminates immediately when its owning project is deleted", async () => {
    const dir = await makeTempGitDir("oc-r38-eq01-")
    const app = Server.App()

    const { taskID } = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "root", title: "EQ01 Task Session" })
        const id = Identifier.ascending("task")
        const now = Date.now()
        Database.use((db) => {
          db.insert(EngineTaskTable)
            .values({
              id,
              project_id: Instance.project.id,
              session_id: session.id,
              product_pillar: "code",
              title: "EQ01 Task",
              request: "Verify SSE closure on project delete",
              time_created: now,
              time_updated: now,
            })
            .run()
        })
        return { taskID: id }
      },
    })

    const sseResp = await app.request(`/task/${taskID}/events?directory=${encodeURIComponent(dir)}`)
    expect(sseResp.status).toBe(200)
    const reader = sseResp.body!.getReader()

    const connected = await readSSEChunkUntil(reader, (text) => text.includes('"type":"task.connected"'))
    expect(connected.done).toBe(false)
    expect(connected.text).toContain(`"task_id":"${taskID}"`)

    const delResp = await app.request(`/project/current?directory=${encodeURIComponent(dir)}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ surface: "api", reason: "EQ01 stream closure test" }),
    })
    expect(delResp.status).toBe(200)
    const delBody = (await delResp.json()) as { ok: boolean; status: string }
    expect(delBody.ok).toBe(true)
    expect(delBody.status).toBe("committed")

    const tail = await readSSEChunkUntil(reader, () => false, 4000)
    expect(tail.done).toBe(true)
    expect(tail.text.includes('"type":"task.heartbeat"')).toBe(false)
  }, 30_000)

  test("ER-01 & ER-07: removalPatch clears historical small_model reference and global provider deletion blocks active inherited project automation", async () => {
    const patched = removalPatch(
      {
        provider: {
          "r38-er": {
            name: "R38 ER",
            npm: "@ai-sdk/openai-compatible",
            models: { mock: { name: "Mock" } },
            options: { baseURL: "http://127.0.0.1:25222/v1", apiKey: "test-key" },
          },
        },
        model: "r38-er/mock",
        small_model: "r38-er/mock",
      } as Config.Source,
      "r38-er",
    )
    expect(patched.patch.model).toBeNull()
    expect(patched.patch.small_model).toBeNull()
    expect(patched.dependencies).toContainEqual(["model"])
    expect(patched.dependencies).toContainEqual(["small_model"])

    const dir = await makeTempGitDir("oc-r38-er01-")
    const app = Server.App()
    const providerID = `r38er_${Date.now().toString(36)}`
    const previousGlobal = await Config.getGlobal()

    const putGlobal = await app.request("/global/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider: {
          [providerID]: {
            name: "R38 ER Global",
            npm: "@ai-sdk/openai-compatible",
            models: { mock: { name: "Mock" } },
            options: { baseURL: "http://127.0.0.1:25222/v1", apiKey: "test-key" },
          },
        },
        model: `${providerID}/mock`,
        small_model: `${providerID}/mock`,
      }),
    })
    expect(putGlobal.status).toBe(200)

    let automationID = ""
    let revisionID = ""
    try {
      const projectID = await Instance.provide({
        directory: dir,
        fn: async () => {
          await Instance.ensureRegistered()
          return Instance.project.id
        },
      })
      const created = await createAutomation({
        name: "R38 Inherited Global Provider Automation",
        target: { scope: "project", projectIds: [projectID] },
        recurrence: "DTSTART:20300101T070000Z\nRRULE:FREQ=DAILY;COUNT=2",
        model: { providerID, modelID: "mock" },
        prompt: "ping",
        requestID: `r38-er01-${Date.now()}`,
      })
      automationID = created.id
      revisionID = created.revisionId

      const blocked = await app.request(`/global/providers/${providerID}`, { method: "DELETE" })
      expect(blocked.status).toBe(409)
      const blockedBody = (await blocked.json()) as {
        name: string
        data: { providerID: string; scope: string; automationIDs: string[] }
      }
      expect(blockedBody.name).toBe("ProviderInUseByAutomationError")
      expect(blockedBody.data.providerID).toBe(providerID)
      expect(blockedBody.data.scope).toBe("global")
      expect(blockedBody.data.automationIDs).toContain(automationID)

      const paused = await updateAutomation({
        id: automationID,
        status: "paused",
        expectedRevisionId: revisionID,
        requestID: `r38-er01-pause-${Date.now()}`,
      })
      revisionID = paused.revisionId

      const removed = await app.request(`/global/providers/${providerID}`, { method: "DELETE" })
      expect(removed.status).toBe(200)
      const receipt = (await removed.json()) as { status: string; removedReferences: string[][] }
      expect(receipt.status).toBe("committed")
      expect(receipt.removedReferences).toContainEqual(["small_model"])

      const afterGlobal = await Config.getGlobal()
      expect(afterGlobal.small_model).toBeUndefined()
    } finally {
      if (automationID && revisionID) {
        await app.request(`/global/automations/${automationID}?expectedRevisionId=${encodeURIComponent(revisionID)}`, {
          method: "DELETE",
        }).catch(() => undefined)
      }
      await app.request(`/global/providers/${providerID}`, { method: "DELETE" }).catch(() => undefined)
      await app.request("/global/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: previousGlobal.model ?? null,
          small_model: previousGlobal.small_model ?? null,
        }),
      }).catch(() => undefined)
    }
  }, 30_000)

  test("ER-03: nonBlankUnicodeString and POST /session reject embedded NUL bytes while keeping valid titles searchable", async () => {
    const schema = nonBlankUnicodeString()
    const bad = schema.safeParse("ERkey\u0000suffix42")
    expect(bad.success).toBe(false)
    if (!bad.success) {
      expect(bad.error.issues[0]?.message).toBe("Must not contain NUL bytes")
    }

    const dir = await makeTempGitDir("oc-r38-er03-")
    const app = Server.App()

    const rejected = await app.request(`/session?directory=${encodeURIComponent(dir)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "root", title: "ERkey\u0000suffix42" }),
    })
    expect(rejected.status).toBe(400)

    const accepted = await app.request(`/session?directory=${encodeURIComponent(dir)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "root", title: "ERkey.suffix42" }),
    })
    expect(accepted.status).toBe(200)
    const created = (await accepted.json()) as { id: string; title: string }
    expect(created.title).toBe("ERkey.suffix42")

    const search = await app.request(`/session?directory=${encodeURIComponent(dir)}&search=suffix42`)
    expect(search.status).toBe(200)
    const found = (await search.json()) as Array<{ id: string }>
    expect(found.map((row) => row.id)).toContain(created.id)
  }, 30_000)

  test("ER-04: OpenAPI find.files 503 schema declares ProjectIndexUnavailableError matching live 503 response", async () => {
    const spec = (await Server.openapi()) as {
      paths?: Record<string, { get?: { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> } }>
      components?: { schemas?: Record<string, unknown> }
    }
    const schema503 = spec.paths?.["/find/file"]?.get?.responses?.["503"]?.content?.["application/json"]?.schema
    expect(JSON.stringify(schema503)).toContain("#/components/schemas/ProjectIndexUnavailableError")
    expect(spec.components?.schemas?.ProjectIndexUnavailableError).toBeDefined()

    const dir = await makeTempGitDir("oc-r38-er04-")
    const prevIndex = process.env.OPENCORVUS_PROJECT_INDEX
    process.env.OPENCORVUS_PROJECT_INDEX = path.join(dir, "missing-project-index.exe")
    try {
      const app = Server.App()
      const res = await app.request(`/find/file?directory=${encodeURIComponent(dir)}&query=seed`)
      expect(res.status).toBe(503)
      const body = (await res.json()) as { name: string; data: { message: string; path: string } }
      expect(body.name).toBe("ProjectIndexUnavailableError")
      expect(body.data.path).toContain("missing-project-index.exe")
    } finally {
      if (prevIndex === undefined) delete process.env.OPENCORVUS_PROJECT_INDEX
      else process.env.OPENCORVUS_PROJECT_INDEX = prevIndex
    }
  }, 30_000)

  test("ER-05: ACP MCP server validation rejects invalid and case-insensitive duplicate HTTP headers with -32602 Invalid params", () => {
    const invalidName = validateRawAcpMcpServers([
      {
        name: "attached-http",
        type: "http",
        url: "http://127.0.0.1:53262/mcp",
        headers: [{ name: "Bad Header", value: "x" }],
      },
    ])
    expect(invalidName?.path).toBe("mcpServers[0].headers[0].name")

    const duplicateCase = validateRawAcpMcpServers([
      {
        name: "attached-http",
        type: "http",
        url: "http://127.0.0.1:53262/mcp",
        headers: [
          { name: "X-Token", value: "a" },
          { name: "x-token", value: "b" },
        ],
      },
    ])
    expect(duplicateCase?.path).toBe("mcpServers[0].headers[1].name")
    expect(duplicateCase?.indices).toEqual([0, 1])

    const invalidValue = validateRawAcpMcpServers([
      {
        name: "attached-http",
        type: "http",
        url: "http://127.0.0.1:53262/mcp",
        headers: [{ name: "X-Token", value: "line1\r\nInjected: 1" }],
      },
    ])
    expect(invalidValue?.path).toBe("mcpServers[0].headers[0].value")

    let thrownCode: number | undefined
    try {
      parseAcpMcpServersRecord([
        {
          name: "attached-http",
          type: "http",
          url: "http://127.0.0.1:53262/mcp",
          headers: [{ name: "Bad Header", value: "x" }],
        },
      ])
    } catch (error) {
      thrownCode = (error as { code?: number }).code
    }
    expect(thrownCode).toBe(-32602)

    const valid = parseAcpMcpServersRecord([
      {
        name: "attached-http",
        type: "http",
        url: "http://127.0.0.1:53262/mcp",
        headers: [{ name: "X-Api-Key", value: "secret-value" }],
      },
    ])
    expect(valid["attached-http"]).toEqual({
      type: "remote",
      transport: "streamable-http",
      url: "http://127.0.0.1:53262/mcp",
      headers: { "X-Api-Key": "secret-value" },
    })
  })

  test("ER-06: POST /expert-squad/update and POST /skill/update both surface PackageUpdateServerNotConfiguredError with HTTP 400", async () => {
    const dir = await makeTempGitDir("oc-r38-er06-")
    const app = Server.App()
    const previousGlobal = await Config.getGlobal()

    await app.request("/global/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ package_updates: null }),
    })

    const skillDir = path.join(dir, ".opencorvus", "skill", "r38-er06-skill")
    await fs.mkdir(skillDir, { recursive: true })
    await fs.writeFile(
      path.join(skillDir, "SKILL.md"),
      "---\nname: r38-er06-skill\ndescription: ER06 test skill\n---\nBody\n",
      "utf8",
    )

    let installedSquadID = ""
    let installedSquadDigest = ""
    try {
      const imported = await Instance.provide({
        directory: dir,
        fn: () =>
          ExpertSquadPackageManager.installPayloadPackage({
            id: "academic-paper-review",
            installationScope: "project",
            projectDirectory: Instance.project.worktree,
          }),
      })
      installedSquadID = imported.after.id
      installedSquadDigest = imported.after.packageDigest

      const skillRes = await app.request(`/skill/update?directory=${encodeURIComponent(dir)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "r38-er06-skill", source: "server" }),
      })
      expect(skillRes.status).toBe(400)
      const skillErr = (await skillRes.json()) as { name: string }
      expect(skillErr.name).toBe("PackageUpdateServerNotConfiguredError")

      const squadRes = await app.request(`/expert-squad/update?directory=${encodeURIComponent(dir)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: installedSquadID,
          installationScope: "project",
          source: "server",
          expectedCurrentPackageDigest: installedSquadDigest,
        }),
      })
      expect(squadRes.status).toBe(400)
      const squadErr = (await squadRes.json()) as { name: string; data: { message: string } }
      expect(squadErr.name).toBe("PackageUpdateServerNotConfiguredError")
      expect(squadErr.data.message).toContain("package_updates.server_url")
    } finally {
      if (installedSquadID) {
        await Instance.provide({
          directory: dir,
          fn: () =>
            ExpertSquadPackageManager.uninstallPackage({
              id: installedSquadID,
              installationScope: "project",
              projectDirectory: Instance.project.worktree,
            }),
        }).catch(() => undefined)
      }
      await Instance.provide({
        directory: dir,
        fn: () => SkillManager.remove({ name: "r38-er06-skill" }),
      }).catch(() => undefined)
      if (previousGlobal.package_updates !== undefined) {
        await app.request("/global/config", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ package_updates: previousGlobal.package_updates }),
        }).catch(() => undefined)
      }
    }
  }, 30_000)
})
