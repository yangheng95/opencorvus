import { describe, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "./fixture/fixture"
import { Server } from "../src/server/server"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Plugin } from "../src/plugin"
import { Message } from "../src/session/message"
import { Database, eq } from "../src/storage/db"
import { ProjectTable } from "../src/project/project.sql"
import { Filesystem } from "../src/util/filesystem"

async function cleanupInstances() {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
}

function removeProjectRowsForPaths(directories: readonly string[]) {
  const targets = new Set(directories.map((dir) => Filesystem.normalizeForCompare(Filesystem.resolve(dir))))
  Database.transaction((db) => {
    for (const row of db.select().from(ProjectTable).all()) {
      const matchesWorktree = targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(row.worktree)))
      const matchesSandbox = (row.sandboxes ?? []).some((sandbox) =>
        targets.has(Filesystem.normalizeForCompare(Filesystem.resolve(sandbox))),
      )
      if (matchesWorktree || matchesSandbox) {
        db.delete(ProjectTable).where(eq(ProjectTable.id, row.id)).run()
      }
    }
  })
}

describe("Slices AE-AF Astra real-machine remediation contracts", () => {
  test("AE-01 & AE-08: literal percent-sequence project directory reads own attachments and blocks foreign attachments", async () => {
    await using root = await tmpdir({ git: false })
    const dirPercent = path.join(root.path, "proj%2Da")
    const dirHyphen = path.join(root.path, "proj-a")
    await fs.mkdir(dirPercent, { recursive: true })
    await fs.mkdir(dirHyphen, { recursive: true })

    try {
      const app = Server.App()

      const uploadPercent = await app.request(
        `/attachment?filename=percent.txt&directory=${encodeURIComponent(dirPercent)}`,
        {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: "percent-project-body",
        },
      )
      expect(uploadPercent.status).toBe(200)
      const refPercent = (await uploadPercent.json()) as { url: string; filename: string }

      const uploadHyphen = await app.request(
        `/attachment?filename=hyphen.txt&directory=${encodeURIComponent(dirHyphen)}`,
        {
          method: "POST",
          headers: { "Content-Type": "text/plain" },
          body: "hyphen-project-body",
        },
      )
      expect(uploadHyphen.status).toBe(200)
      const refHyphen = (await uploadHyphen.json()) as { url: string; filename: string }

      // Own attachment via ?directory= (URL-encoded once so Hono delivers literal proj%2Da)
      const ownQuery = await app.request(`${refPercent.url}?directory=${encodeURIComponent(dirPercent)}`)
      expect(ownQuery.status).toBe(200)
      expect(await ownQuery.text()).toBe("percent-project-body")

      // Own attachment reference via x-opencorvus-directory header
      const ownHeaderRef = await app.request(`${refPercent.url}/reference`, {
        headers: { "x-opencorvus-directory": dirPercent },
      })
      expect(ownHeaderRef.status).toBe(200)
      const ownHeaderRefBody = (await ownHeaderRef.json()) as { filename: string }
      expect(ownHeaderRefBody.filename).toBe("percent.txt")

      // Foreign attachment (proj-a) requested under explicit proj%2Da scope must be rejected with 403
      const foreignQuery = await app.request(`${refHyphen.url}?directory=${encodeURIComponent(dirPercent)}`)
      expect(foreignQuery.status).toBe(403)
      const foreignBody = (await foreignQuery.json()) as { name: string }
      expect(foreignBody.name).toBe("AttachmentProjectBoundaryError")

      const foreignHeaderRef = await app.request(`${refHyphen.url}/reference`, {
        headers: { "x-opencorvus-directory": dirPercent },
      })
      expect(foreignHeaderRef.status).toBe(403)
      const foreignRefBody = (await foreignHeaderRef.json()) as { name: string }
      expect(foreignRefBody.name).toBe("AttachmentProjectBoundaryError")
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([dirPercent, dirHyphen, root.path])
    }
  }, 60_000)

  test("AE-02: PATCH /skill/mount clearing a missing default skill returns typed 400 SkillSelectionError in project and session scope", async () => {
    await using dir = await tmpdir({ git: false })
    try {
      const app = Server.App()
      const q = `?directory=${encodeURIComponent(dir.path)}`

      const projectClear = await app.request(`/skill/mount${q}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: "project",
          expertSquadID: "dynamic",
          agentID: "orchestrator",
          defaultSkillRef: "default/skill/ae-missing-skill",
          override: null,
        }),
      })
      expect(projectClear.status).toBe(400)
      expect(await projectClear.json()).toMatchObject({
        name: "SkillSelectionError",
        data: {
          name: "default/skill/ae-missing-skill",
          reason: "not_installed",
        },
      })

      const session = await Instance.provide({
        directory: dir.path,
        fn: () => Session.create({ kind: "assistant", title: "AE-02 skill mount scope" }),
      })

      const sessionClear = await app.request(`/skill/mount${q}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: "session",
          sessionID: session.id,
          expertSquadID: "dynamic",
          agentID: "orchestrator",
          defaultSkillRef: "default/skill/ae-missing-skill",
          override: null,
        }),
      })
      expect(sessionClear.status).toBe(400)
      expect(await sessionClear.json()).toMatchObject({
        name: "SkillSelectionError",
        data: {
          name: "default/skill/ae-missing-skill",
          reason: "not_installed",
        },
      })
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([dir.path])
    }
  }, 60_000)

  test("AE-03: GET /vcs/diff classifies Windows-reserved untracked entries as typed 412 VcsPrerequisiteError", async () => {
    if (process.platform !== "win32") return
    await using dir = await tmpdir({ git: true })
    const reservedWinPath = `\\\\?\\${path.join(dir.path, "nul.bin")}`
    try {
      await fs.writeFile(path.join(dir.path, "normal.txt"), "ok\n", "utf8")
      await fs.writeFile(reservedWinPath, Buffer.from([0x00, 0xff, 0x41, 0x42]))

      const app = Server.App()
      const res = await app.request(`/vcs/diff?directory=${encodeURIComponent(dir.path)}`)
      expect(res.status).toBe(412)
      expect(await res.json()).toMatchObject({
        name: "VcsPrerequisiteError",
        data: {
          reason: "invalid_path",
          blockingPaths: ["nul.bin"],
        },
      })
    } finally {
      await fs.unlink(reservedWinPath).catch(() => undefined)
      await cleanupInstances()
      removeProjectRowsForPaths([dir.path])
    }
  }, 60_000)

  test("AE-04: POST /session/:id/summarize maps incomplete summary to typed 502 and preserves 200 false for not_smaller", async () => {
    await using dir = await tmpdir({ git: false })
    try {
      const session = await Instance.provide({
        directory: dir.path,
        fn: () => Session.create({ kind: "assistant", title: "AE-04 summarize contract" }),
      })
      const app = Server.App()
      const q = `?directory=${encodeURIComponent(dir.path)}`

      {
        using _port = spyOn(Plugin, "openHarnessPort").mockResolvedValue({
          submit: async () => {
            throw new Message.CompactionSummaryInvalidError({
              message: "Compaction summary ended with length. A complete stop is required.",
              sessionID: session.id,
              assistantMessageID: "msg_incomplete_ae04",
              reason: "incomplete",
              finish: "length",
            })
          },
        } as unknown as Awaited<ReturnType<typeof Plugin.openHarnessPort>>)

        const res = await app.request(`/session/${encodeURIComponent(session.id)}/summarize${q}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerID: "ae", modelID: "fixture" }),
        })
        expect(res.status).toBe(502)
        expect(await res.json()).toMatchObject({
          name: "CompactionSummaryInvalidError",
          data: {
            sessionID: session.id,
            reason: "incomplete",
            finish: "length",
          },
        })
      }

      {
        using _port = spyOn(Plugin, "openHarnessPort").mockResolvedValue({
          submit: async () => {
            throw new Message.CompactionSummaryInvalidError({
              message: "Summary was not smaller than the source conversation.",
              sessionID: session.id,
              assistantMessageID: "msg_notsmaller_ae04",
              reason: "not_smaller",
              finish: "stop",
            })
          },
        } as unknown as Awaited<ReturnType<typeof Plugin.openHarnessPort>>)

        const res = await app.request(`/session/${encodeURIComponent(session.id)}/summarize${q}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ providerID: "ae", modelID: "fixture" }),
        })
        expect(res.status).toBe(200)
        expect(await res.json()).toBe(false)
      }
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([dir.path])
    }
  }, 60_000)

  test("AE-05: GET /expert-squad/inspect and /settings/detail succeed with x-opencorvus-directory header alone", async () => {
    await using dir = await tmpdir({ git: false })
    try {
      const app = Server.App()

      const inspectRes = await app.request("/expert-squad/inspect?id=dynamic", {
        headers: { "x-opencorvus-directory": dir.path },
      })
      expect(inspectRes.status).toBe(200)
      const inspectBody = (await inspectRes.json()) as { id: string }
      expect(inspectBody.id).toBe("dynamic")

      const detailRes = await app.request("/expert-squad/settings/detail?id=dynamic&installationScope=built_in", {
        headers: { "x-opencorvus-directory": dir.path },
      })
      expect(detailRes.status).toBe(200)
      const detailBody = (await detailRes.json()) as { selected: { id: string } }
      expect(detailBody.selected.id).toBe("dynamic")
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([dir.path])
    }
  }, 60_000)

  test("AE-06, AE-07, AE-08, AE-04 OpenAPI contracts & AF-05 built-in command marker", async () => {
    await using dir = await tmpdir({ git: false })
    try {
      const cmdDir = path.join(dir.path, ".opencorvus", "command")
      await fs.mkdir(cmdDir, { recursive: true })
      await fs.writeFile(
        path.join(cmdDir, "ae-custom.md"),
        "---\ndescription: Custom literal description\n---\nRun custom task $ARGUMENTS\n",
        "utf8",
      )

      const app = Server.App()

      // AF-05: built-in init/review carry builtin: true; custom command keeps author description without builtin flag
      const catalogRes = await app.request(`/command?catalog=true&directory=${encodeURIComponent(dir.path)}`)
      expect(catalogRes.status).toBe(200)
      const catalog = (await catalogRes.json()) as Array<{ name: string; builtin?: boolean; description?: string }>
      const initCmd = catalog.find((entry) => entry.name === "init")
      const reviewCmd = catalog.find((entry) => entry.name === "review")
      const customCmd = catalog.find((entry) => entry.name === "ae-custom")
      expect(initCmd?.builtin).toBe(true)
      expect(reviewCmd?.builtin).toBe(true)
      expect(customCmd).toMatchObject({ name: "ae-custom", description: "Custom literal description" })
      expect(customCmd?.builtin).toBeUndefined()

      // OpenAPI contract verification for AE-04, AE-06, AE-07, AE-08
      const doc = (await Server.openapi()) as {
        components?: { schemas?: Record<string, unknown> }
        paths?: Record<string, Record<string, { responses?: Record<string, unknown> }>>
      }
      expect(doc.paths?.["/project/worktree/remove"]?.post?.responses?.["412"]).toBeDefined()
      expect(doc.paths?.["/attachment/{projectID}/{name}"]?.get?.responses?.["403"]).toBeDefined()
      expect(doc.paths?.["/attachment/{projectID}/{name}/reference"]?.get?.responses?.["403"]).toBeDefined()
      expect(doc.paths?.["/session/{sessionID}/summarize"]?.post?.responses?.["502"]).toBeDefined()
      expect(doc.components?.schemas?.["ProjectGitDiscoveryError"]).toBeDefined()

      const projectCurrent400 = JSON.stringify(doc.paths?.["/project/current"]?.get?.responses?.["400"] ?? {})
      expect(projectCurrent400).toContain("ProjectGitDiscoveryError")
    } finally {
      await cleanupInstances()
      removeProjectRowsForPaths([dir.path])
    }
  }, 60_000)
})
