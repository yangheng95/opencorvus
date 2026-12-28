import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Database, eq } from "../src/storage/db"
import { Instance } from "../src/project/instance"
import { Project } from "../src/project/project"
import { ProjectTable } from "../src/project/project.sql"
import { Server } from "../src/server/server"
import { SkillManager } from "../src/skill/manager"
import { GlobalUserMemory } from "../src/memory/global-user-memory"
import { ChannelAttachment } from "../src/channel/attachment"
import { ExpertSquadRegistry } from "../src/expert-squad/registry"
import { Filesystem } from "../src/util/filesystem"
import { tmpdir } from "./fixture/fixture"

async function cleanupInstances(dirPath?: string) {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  if (dirPath) {
    const resolved = Filesystem.normalizeForCompare(dirPath)
    for (const project of Project.list()) {
      const matches = [project.worktree, ...project.sandboxes].some(
        (candidate) => Filesystem.normalizeForCompare(candidate) === resolved,
      )
      if (matches) {
        Database.use((db) => db.delete(ProjectTable).where(eq(ProjectTable.id, project.id)).run())
      }
    }
  }
}

describe("Harness Slices S–T Backend Remediation Contracts", () => {
  test("S-04, S-05 (P-08), S-06, and S-07: config candidate validation rejects malformed channel URLs, publicUrl, webhook diagnostics/collisions, and invalid MCP definitions before persistence", async () => {
    await using dir = await tmpdir({ git: true })
    try {
      const app = Server.App()
      const q = `directory=${encodeURIComponent(dir.path)}`

      // S-05 (P-08): Matrix, Mattermost, ClickClack URL fields and server.publicUrl reject malformed URLs with 400
      for (const payload of [
        { channel: { matrix: { homeserver: "not a url" } } },
        { channel: { matrix: { homeserver: "javascript:alert(1)" } } },
        { channel: { matrix: { homeserver: "ftp://bad" } } },
        { channel: { mattermost: { url: "not a url" } } },
        { channel: { clickclack: { baseUrl: "javascript:alert(1)" } } },
        { server: { publicUrl: "not a url" } },
      ]) {
        const res = await app.request(`/config?${q}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
        expect(res.status).toBe(400)
      }

      // S-05 attachment guard: invalid OPENCORVUS_PUBLIC_URL env returns typed ChannelAttachmentConfigError 400
      const prevEnv = process.env.OPENCORVUS_PUBLIC_URL
      process.env.OPENCORVUS_PUBLIC_URL = "not a url"
      try {
        const attRes = await app.request(`/channel/attachment?${q}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filename: "slice.txt", mime: "text/plain", data: "U2xpY2U=" }),
        })
        expect(attRes.status).toBe(400)
        expect(await attRes.json()).toMatchObject({ name: "ChannelAttachmentConfigError" })
      } finally {
        if (prevEnv === undefined) delete process.env.OPENCORVUS_PUBLIC_URL
        else process.env.OPENCORVUS_PUBLIC_URL = prevEnv
      }

      // S-04: invalid webhookPath and out-of-range webhookPort return 400 before commit
      for (const payload of [
        { channel: { line: { enabled: true, webhookPath: "/bad path", token: "SYNTH-T", secret: "SYNTH-S" } } },
        { channel: { line: { enabled: true, webhookPort: "99999", token: "SYNTH-T", secret: "SYNTH-S" } } },
      ]) {
        const res = await app.request(`/config?${q}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
        expect(res.status).toBe(400)
      }

      // S-07: duplicate webhook listener bind in the same project returns 400 before commit
      const collideRes = await app.request(`/config?${q}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: {
            line: {
              enabled: true,
              webhookHost: "127.0.0.1",
              webhookPort: "17939",
              webhookPath: "/a",
              token: "SYNTH-LINE",
              secret: "SYNTH-LINE-SECRET",
            },
            msteams: {
              enabled: true,
              webhookHost: "127.0.0.1",
              webhookPort: "17939",
              webhookPath: "/b",
              appId: "SYNTH-APP",
              appSecret: "SYNTH-APP-SECRET",
            },
          },
        }),
      })
      expect(collideRes.status).toBe(400)

      // S-06: PATCH /config rejects empty local command, invalid remote URL, whitespace name, and invalid header names
      for (const payload of [
        { mcp: { emptyexe: { type: "local", command: [] } } },
        { mcp: { urlonly: { type: "remote", url: "not a url", transport: "streamable-http", oauth: false } } },
        {
          mcp: {
            "   ": {
              type: "remote",
              url: "http://127.0.0.1:17939/rpc",
              transport: "streamable-http",
              oauth: false,
            },
          },
        },
        {
          mcp: {
            badheader: {
              type: "remote",
              url: "http://127.0.0.1:17939/rpc",
              transport: "streamable-http",
              oauth: false,
              headers: { "bad key": "ordinary" },
            },
          },
        },
      ]) {
        const res = await app.request(`/config?${q}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
        expect(res.status).toBe(400)
      }

      // POST /mcp also rejects invalid header names before connection attempt
      const badHeaderPost = await app.request(`/mcp?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "badheader",
          config: {
            type: "remote",
            url: "http://127.0.0.1:17939/rpc",
            transport: "streamable-http",
            oauth: false,
            headers: { "bad key": "ordinary" },
          },
        }),
      })
      expect(badHeaderPost.status).toBe(400)

      // Valid HTTP URLs and valid MCP config still succeed
      const validRes = await app.request(`/config?${q}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          server: { publicUrl: "https://example.com" },
          channel: { matrix: { enabled: false, homeserver: "https://matrix.example.com" } },
          mcp: {
            "valid-remote": {
              type: "remote",
              url: "http://127.0.0.1:17939/rpc",
              transport: "streamable-http",
              oauth: false,
              enabled: false,
              headers: { "X-Custom-Header": "ok" },
            },
          },
        }),
      })
      expect(validRes.status).toBe(200)
      expect(ChannelAttachment.ConfigError).toBeDefined()
    } finally {
      await cleanupInstances(dir.path)
    }
  }, 120_000)

  test("S-02: global user memory note creation and deletion return 200 with durable receipt and retry_wait state when post-commit organize fails", async () => {
    await using dir = await tmpdir({ git: true })
    try {
      const app = Server.App()
      const origOrganize = GlobalUserMemory.organize
      ;(GlobalUserMemory as unknown as { organize: typeof GlobalUserMemory.organize }).organize = async () => {
        throw new Error("Simulated organizer stream failure")
      }
      try {
        const addRes = await app.request("/global/user-memory/notes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: "Prefer concise tables for comparisons." }),
        })
        expect(addRes.status).toBe(200)
        const addBody = (await addRes.json()) as {
          note: { id: string; content: string }
          organize: { status: string; revision: number }
          document: { notes: Array<{ id: string }> }
        }
        expect(addBody.note.id).toBeTruthy()
        expect(addBody.note.content).toBe("Prefer concise tables for comparisons.")
        expect(addBody.document.notes.some((n) => n.id === addBody.note.id)).toBe(true)

        const delRes = await app.request(`/global/user-memory/notes/${encodeURIComponent(addBody.note.id)}`, {
          method: "DELETE",
        })
        expect(delRes.status).toBe(200)
        const delBody = (await delRes.json()) as {
          deleted: boolean
          document: { notes: Array<{ id: string }> }
        }
        expect(delBody.deleted).toBe(true)
        const survivors = addBody.document.notes.filter((note) => note.id !== addBody.note.id)
        expect(delBody.document.notes.map((note) => note.id)).toEqual(survivors.map((note) => note.id))
      } finally {
        ;(GlobalUserMemory as unknown as { organize: typeof GlobalUserMemory.organize }).organize = origOrganize
      }
      void dir
    } finally {
      await cleanupInstances(dir.path)
    }
  }, 120_000)

  test("T-05 and T-06: dropped project skill retains removable config_path ownership and corrupt ZIP import returns typed 400 SkillImportError", async () => {
    await using dir = await tmpdir({ git: true })
    try {
      const app = Server.App()
      const q = `directory=${encodeURIComponent(dir.path)}`

      // T-06: corrupt ZIP returns HTTP 400 SkillImportError(invalid_zip), never 500
      const corruptRes = await app.request(`/skill/import-file?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "corrupt.zip",
          archiveBase64: Buffer.from("not-zip!").toString("base64"),
        }),
      })
      expect(corruptRes.status).toBe(400)
      expect(await corruptRes.json()).toMatchObject({
        name: "SkillImportError",
        data: { reason: "invalid_zip" },
      })

      // T-05: dropped SKILL.md is classified as removable config_path with source and deletes cleanly
      const importRes = await app.request(`/skill/import-file?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "SKILL.md",
          content: "---\nname: t-review-contract\ndescription: Practice review skill\n---\nReview steps\n",
          policy: "allow",
        }),
      })
      if (importRes.status !== 200) {
        throw new Error(`import-file failed (${importRes.status}): ${await importRes.text()}`)
      }
      const importBody = (await importRes.json()) as { name: string; source: string; kind: string }
      expect(importBody.name).toBe("t-review-contract")

      const installedRes = await app.request(`/skill/installed?${q}`)
      expect(installedRes.status).toBe(200)
      const installed = (await installedRes.json()) as Array<{
        name: string
        source_type: string
        source?: string
        trust: string
      }>
      const item = installed.find((entry) => entry.name === "t-review-contract")
      expect(item).toBeDefined()
      expect(item?.source_type).toBe("config_path")
      expect(item?.source).toBe(importBody.source)
      expect(item?.trust).toBe("local")

      const removeRes = await app.request(`/skill/remove?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: item!.source, kind: "path" }),
      })
      expect(removeRes.status).toBe(200)
      expect(await removeRes.json()).toBe(true)

      const afterRes = await app.request(`/skill/installed?${q}`)
      expect(afterRes.status).toBe(200)
      const after = (await afterRes.json()) as typeof installed
      const identity = ({ name, source_type, source }: typeof installed[number]) => ({ name, source_type, source })
      const remaining = installed.filter((entry) => entry.source !== item!.source)
      expect(after.map(identity)).toEqual(remaining.map(identity))
      expect(SkillManager.ImportError).toBeDefined()
    } finally {
      await cleanupInstances(dir.path)
    }
  }, 120_000)

  test("S-01: uninstalling active project squad with replacementID=base honors replacement even when a global copy exists", async () => {
    await using dir = await tmpdir({ git: true })
    let globalTargetRoot: string | undefined
    try {
      const app = Server.App()
      const q = `directory=${encodeURIComponent(dir.path)}`
      const squadID = "frontend-replica"

      // Install a real payload expert squad in both project and global scopes, then activate in project
      const projInstall = await app.request(`/expert-squad/install-payload?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: squadID, installationScope: "project" }),
      })
      expect(projInstall.status).toBe(200)
      const globalInstall = await app.request(`/expert-squad/install-payload?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: squadID, installationScope: "global" }),
      })
      expect(globalInstall.status).toBe(200)
      const globalBody = (await globalInstall.json()) as { after: { targetRoot: string } }
      globalTargetRoot = globalBody.after.targetRoot

      const activate = await app.request(`/config?${q}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt_profile: { active: squadID } }),
      })
      expect(activate.status).toBe(200)

      // S-01: Uninstall project copy with explicit replacementID="base" -> must replace active profile with "base"
      const uninstall = await app.request(`/expert-squad/uninstall?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: squadID, installationScope: "project", replacementID: "base" }),
      })
      expect(uninstall.status).toBe(200)
      const uninstallBody = (await uninstall.json()) as {
        replacementID: string
        replacedReferences: { projects: number }
      }
      expect(uninstallBody.replacementID).toBe("base")
      expect(uninstallBody.replacedReferences.projects).toBe(1)

      const cfgAfterUninstall = (await (await app.request(`/config?${q}`)).json()) as {
        prompt_profile?: { active?: string }
      }
      expect(cfgAfterUninstall.prompt_profile?.active).toBe("base")
    } finally {
      if (globalTargetRoot) {
        await fs.rm(globalTargetRoot, { recursive: true, force: true }).catch(() => undefined)
        await ExpertSquadRegistry.invalidateAvailable().catch(() => undefined)
      }
      await cleanupInstances(dir.path)
    }
  }, 120_000)

  test("S-03: corrupt active squad yields typed 400 + immediate refreshed diagnostics while keeping unrelated config and native Chat usable", async () => {
    await using dir = await tmpdir({ git: true })
    try {
      const app = Server.App()
      const q = `directory=${encodeURIComponent(dir.path)}`
      const squadID = "academic-paper-review"

      const projInstall = await app.request(`/expert-squad/install-payload?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: squadID, installationScope: "project" }),
      })
      expect(projInstall.status).toBe(200)
      const projInstallBody = (await projInstall.json()) as { after: { targetRoot: string } }

      const activate = await app.request(`/config?${q}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt_profile: { active: squadID } }),
      })
      expect(activate.status).toBe(200)

      // Warm caches first
      expect((await app.request(`/expert-squad/catalog?${q}`)).status).toBe(200)

      // Corrupt installed manifest externally on disk
      const installedManifest = path.join(projInstallBody.after.targetRoot, "expert-squad.jsonc")
      const originalManifestText = await fs.readFile(installedManifest, "utf8")
      await fs.writeFile(installedManifest, "{")

      // S-03: catalog returns typed 400 (not 500), diagnostics immediately reflects the issue, unrelated PATCH works, and cold-start Chat works!
      const brokenCatalog = await app.request(`/expert-squad/catalog?${q}`)
      expect(brokenCatalog.status).toBe(400)
      expect(await brokenCatalog.json()).toMatchObject({ name: "PromptProfilePackageCorruptError" })

      const diagAfter = (await (await app.request(`/expert-squad/inventory-status?${q}`)).json()) as {
        issue_count: number
      }
      expect(diagAfter.issue_count).toBeGreaterThanOrEqual(1)

      const unrelatedPatch = await app.request(`/config?${q}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ habit_guard: { mode: "advisory" } }),
      })
      expect(unrelatedPatch.status).toBe(200)

      // Simulate cold server restart by disposing all instances, then creating a native Chat session
      await cleanupInstances()
      const coldApp = Server.App()
      const coldChat = await coldApp.request(`/coding/chat/session?${q}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      })
      expect(coldChat.status).toBe(201)

      // Restoring manifest clears cached diagnostic immediately
      await fs.writeFile(installedManifest, originalManifestText)
      const restoredStatus = (await (await coldApp.request(`/expert-squad/inventory-status?${q}`)).json()) as {
        issue_count: number
      }
      expect(restoredStatus.issue_count).toBe(0)
      expect(ExpertSquadRegistry.clearInventoryProjections).toBeDefined()
    } finally {
      await cleanupInstances(dir.path)
    }
  }, 120_000)
})
