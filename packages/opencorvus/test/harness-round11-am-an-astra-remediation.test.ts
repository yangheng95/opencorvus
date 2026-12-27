import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs"
import z from "zod"
import { Instance } from "../src/project/instance"
import { ProjectDirectoryAdmission } from "../src/project/directory-admission"
import { ProjectDirectoryAdmissionTable } from "../src/project/project.sql"
import { Worktree } from "../src/worktree"
import { Session } from "../src/session"
import { Identifier } from "../src/id/id"
import { publishInteractiveArtifact } from "../src/interactive-artifact/persist"
import { inspectDatabaseHealth, repairDatabase } from "../src/storage/db-doctor"
import { Database, eq, sql } from "../src/storage/db"
import { Server } from "../src/server/server"
import { LspManager } from "../src/lsp/manager"
import { QuickNoteContent } from "../src/quicknote/text-processor"
import { ImportBundleFile, ImportFileInput } from "../src/skill/manager-bundles"
import { SkillManager } from "../src/skill/manager"
import { Config } from "../src/config/config"
import { rightSidebarConversationMetadata } from "../src/chat/identity"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function requestApp(pathname: string, directory: string, init?: RequestInit) {
  const headers = new Headers(init?.headers)
  headers.set("x-opencorvus-directory", directory)
  if (init?.body && !headers.has("content-type")) headers.set("content-type", "application/json")
  const response = await Server.App().request(pathname, { ...init, headers })
  const text = await response.text()
  let json: unknown = undefined
  try {
    json = JSON.parse(text)
  } catch {
    // non-json payload
  }
  return { status: response.status, text, json }
}

describe("Round 11 Astra Slices AM-AN backend remediation contracts", () => {
  test("AM-01: retained child worktree reclamation allows parent registration and exact dead-owner replay while fencing child/parent reclamation", async () => {
    await using project = await memoryProject("r11-am01")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const worktree = await Worktree.create({ name: `am01-${Date.now()}` })
        const operationID = ProjectDirectoryAdmission.scopeOperationID(
          Instance.project.id,
          `worktree-remove:${Identifier.ascending("artifact")}`,
        )
        const occurrence = await ProjectDirectoryAdmission.observeDirectory(worktree.directory)
        const acquired = await ProjectDirectoryAdmission.acquire({
          directory: worktree.directory,
          operationID,
          kind: "reclamation",
          occurrence,
        })
        expect(acquired.outcome).toBe("acquired")
        if (acquired.outcome !== "acquired") return

        try {
          // Parent Project registration succeeds despite active child reclamation.
          const parentReg = await ProjectDirectoryAdmission.acquire({
            directory: project.path,
            operationID: `reg-parent-${Date.now()}`,
            kind: "registration",
          })
          expect(parentReg.outcome).toBe("acquired")
          if (parentReg.outcome === "acquired") {
            ProjectDirectoryAdmission.settle(parentReg.token, () => undefined)
          }

          // Parent reclamation is still fenced by active child reclamation.
          const parentReclaimErr = await ProjectDirectoryAdmission.acquire({
            directory: project.path,
            operationID: `reclaim-parent-${Date.now()}`,
            kind: "reclamation",
          }).catch((error) => error)
          expect(parentReclaimErr?.name).toBe("ProjectDirectoryAdmissionClosedError")

          // Direct child registration is still fenced by active child reclamation.
          const childRegErr = await ProjectDirectoryAdmission.acquire({
            directory: worktree.directory,
            operationID: `reg-child-${Date.now()}`,
            kind: "registration",
          }).catch((error) => error)
          expect(childRegErr?.name).toBe("ProjectDirectoryAdmissionClosedError")

          // Simulate dead prior owner and verify exact replay resumes & settles.
          Database.use((db) =>
            db
              .update(ProjectDirectoryAdmissionTable)
              .set({ owner_pid: 99999999, owner_occurrence_id: "dead-occ", owner_process_instance_id: "dead-proc" })
              .where(eq(ProjectDirectoryAdmissionTable.generation, acquired.token.generation))
              .run(),
          )
          const replayed = await ProjectDirectoryAdmission.acquire({
            directory: worktree.directory,
            operationID,
            kind: "reclamation",
            observe: () => "dead_or_reused",
          })
          expect(replayed.outcome).toBe("acquired")
          if (replayed.outcome === "acquired") {
            ProjectDirectoryAdmission.settle(replayed.token, () => undefined)
          }
        } finally {
          Database.use((db) =>
            db
              .delete(ProjectDirectoryAdmissionTable)
              .where(eq(ProjectDirectoryAdmissionTable.operation_id, operationID))
              .run(),
          )
        }
      },
    })
  })

  test("AM-03 / AM-05 / AM-06 / AM-07: side-chat fork boundary conflict & title rejection, and compaction 400 contracts", async () => {
    await using project = await memoryProject("r11-am-session")
    const seeded = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({
          kind: "assistant",
          title: "AM Session Source",
          metadata: rightSidebarConversationMetadata("chat"),
        })
        const u1 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "build",
          time: { created: Date.now() },
          model: { providerID: "test", modelID: "test" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: u1.id,
          type: "text",
          text: "First prompt",
        })
        const a1 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "build",
          time: { created: Date.now() + 1 },
          parentID: u1.id,
          modelID: "test",
          providerID: "test",
          agent: "build",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 4, input: 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: a1.id,
          type: "text",
          text: "First reply",
        })
        if (a1.role !== "assistant") throw new Error("Expected assistant reply")
        await Session.updateMessage({
          ...a1,
          finish: "stop",
          time: { created: a1.time.created, completed: Date.now() + 2 },
        })
        const u2 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "build",
          time: { created: Date.now() + 3 },
          model: { providerID: "test", modelID: "test" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: session.id,
          messageID: u2.id,
          type: "text",
          text: "Second prompt",
        })
        return { sessionID: session.id, u1: u1.id, a1: a1.id, u2: u2.id }
      },
    })

    // AM-07: side-chat rejects title with 400
    const badTitle = await requestApp(`/session/${seeded.sessionID}/fork`, project.path, {
      method: "POST",
      body: JSON.stringify({ purpose: "side-chat", title: "Should Reject", requestID: "am07-title" }),
    })
    expect(badTitle.status).toBe(400)

    // AM-03: same requestID with identical boundary succeeds; different boundary returns 409 conflict
    const first = await requestApp(`/session/${seeded.sessionID}/fork`, project.path, {
      method: "POST",
      body: JSON.stringify({ purpose: "side-chat", requestID: "am03-req", messageID: seeded.u1 }),
    })
    if (first.status !== 200) throw new Error(`Expected 200 on first fork, got ${first.status}: ${first.text}`)
    expect(first.status).toBe(200)
    const idempotent = await requestApp(`/session/${seeded.sessionID}/fork`, project.path, {
      method: "POST",
      body: JSON.stringify({ purpose: "side-chat", requestID: "am03-req", messageID: seeded.u1 }),
    })
    expect(idempotent.status).toBe(200)
    expect((idempotent.json as { id: string }).id).toBe((first.json as { id: string }).id)

    const conflict = await requestApp(`/session/${seeded.sessionID}/fork`, project.path, {
      method: "POST",
      body: JSON.stringify({ purpose: "side-chat", requestID: "am03-req", throughMessageID: seeded.a1 }),
    })
    expect(conflict.status).toBe(409)
    expect((conflict.json as { name?: string }).name).toBe("SessionForkReplayConflictError")

    // AM-05: empty providerID / modelID returns 400 instead of 500
    const emptyModel = await requestApp(`/session/${seeded.sessionID}/summarize`, project.path, {
      method: "POST",
      body: JSON.stringify({ providerID: "", modelID: "" }),
    })
    expect(emptyModel.status).toBe(400)

    // AM-06: unknown provider/model returns structured ProviderModelNotFoundError 400
    const unknownModel = await requestApp(`/session/${seeded.sessionID}/summarize`, project.path, {
      method: "POST",
      body: JSON.stringify({ providerID: "am-absent-provider", modelID: "am-absent-model" }),
    })
    expect(unknownModel.status).toBe(400)
    expect((unknownModel.json as { name?: string; data?: { providerID?: string } }).name).toBe(
      "ProviderModelNotFoundError",
    )
    expect((unknownModel.json as { data?: { providerID?: string } }).data?.providerID).toBe("am-absent-provider")
  })

  test("AM-04: database doctor detects missing artifact_space_entry row and ordinary repair restores catalog + FTS", async () => {
    await using project = await memoryProject("r11-am04")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({
          kind: "assistant",
          title: "AM04 Artifact",
          metadata: rightSidebarConversationMetadata("chat"),
        })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "build",
          time: { created: Date.now() },
          model: { providerID: "test", modelID: "test" },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "build",
          time: { created: Date.now() + 1, completed: Date.now() + 2 },
          parentID: user.id,
          modelID: "test",
          providerID: "test",
          agent: "build",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 4, input: 2, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        await publishInteractiveArtifact({
          sessionID: session.id,
          messageID: assistant.id,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: "AM04 Doctor Document",
            markdown: "# AM04\n\nDoctor drift verification.",
          },
        })
      },
    })

    Database.use((db) => db.run(sql`DELETE FROM artifact_space_entry`))
    const beforeCount = Database.use(
      (db) => db.get<{ count: number }>(sql`SELECT COUNT(*) AS count FROM artifact_space_entry`)!.count,
    )
    expect(beforeCount).toBe(0)
    Database.close()

    const report = inspectDatabaseHealth()
    expect(report.status).toBe("reconcilable_drift")
    expect(report.reconcilableDrift.some((item) => item.includes("artifact_space_entry missing authoritative artifact"))).toBe(
      true,
    )

    const receipt = repairDatabase()
    expect(receipt.rebuiltDerivedIndexes).toContain("artifact_space_fts")
    const afterCount = Database.use(
      (db) => db.get<{ count: number }>(sql`SELECT COUNT(*) AS count FROM artifact_space_entry`)!.count,
    )
    expect(afterCount).toBeGreaterThanOrEqual(1)
    Database.close()
    const afterReport = inspectDatabaseHealth()
    if (afterReport.status !== "healthy") {
      throw new Error(`Expected healthy after repair, got ${afterReport.status} (${afterReport.errorCode}: ${afterReport.errorMessage}) drift=${JSON.stringify(afterReport.reconcilableDrift)}`)
    }
    expect(afterReport.status).toBe("healthy")
  })

  test("AN-04: missing bare and absolute language servers leave TypeScript diagnostics available", async () => {
    await using project = await memoryProject("r11-an04")
    fs.writeFileSync(path.join(project.path, "sample.astra"), "hello\n", "utf8")
    const missingAbsolute = path.join(project.path, "definitely-missing-lsp-server.exe")

    const bareDiag = await LspManager.diagnosticsForEditor({
      workspaceRoot: project.path,
      path: "sample.astra",
      config: { servers: { astra: { command: ["definitely-missing-bare-lsp.exe"], extensions: [".astra"] } } },
    })
    const absDiag = await LspManager.diagnosticsForEditor({
      workspaceRoot: project.path,
      path: "sample.astra",
      config: { servers: { astra: { command: [missingAbsolute], extensions: [".astra"] } } },
    })
    const absHover = await LspManager.hoverForEditor({
      workspaceRoot: project.path,
      path: "sample.astra",
      line: 1,
      character: 1,
      config: { servers: { astra: { command: [missingAbsolute], extensions: [".astra"] } } },
    })
    const unavailable = {
      file: "sample.astra",
      diagnostics: [],
      status: "unavailable" as const,
      totalErrors: 0,
      totalWarnings: 0,
      truncated: false,
    }
    expect(bareDiag).toEqual(unavailable)
    expect(absDiag).toEqual(unavailable)
    expect(absHover).toEqual({ found: false })

    fs.writeFileSync(path.join(project.path, "issue.ts"), "const value: number = 'text'\n", "utf8")
    expect(await LspManager.diagnosticsForEditor({ workspaceRoot: project.path, path: "issue.ts" })).toMatchObject({
      file: "issue.ts",
      diagnostics: [{ line: 1, code: 2322, source: "ts" }],
    })
  })

  test("AN-05 / AN-10: QuickNote schema exposes non-whitespace pattern and supports project-scoped CRUD", async () => {
    await using alpha = await memoryProject("r11-an05-alpha")
    await using beta = await memoryProject("r11-an05-beta")

    // AN-10: schema-visible pattern rejects whitespace
    const schema = z.toJSONSchema(QuickNoteContent) as { pattern?: string }
    expect(schema.pattern).toBe("\\S")
    const blankRes = await requestApp("/api/v1/notes", alpha.path, {
      method: "POST",
      body: JSON.stringify({ content: "   \n  " }),
    })
    expect(blankRes.status).toBe(400)

    // AN-05: full CRUD with project isolation
    const created = await requestApp("/api/v1/notes", alpha.path, {
      method: "POST",
      body: JSON.stringify({ content: "Alpha note body" }),
    })
    expect(created.status).toBe(200)
    const noteID = (created.json as { data: { note_id: string } }).data.note_id

    const listed = await requestApp("/api/v1/notes", alpha.path)
    expect(listed.status).toBe(200)
    expect((listed.json as { data: Array<{ id: string }> }).data.map((n) => n.id)).toEqual([noteID])

    // Cross-project isolation
    const crossGet = await requestApp(`/api/v1/notes/${noteID}`, beta.path)
    expect(crossGet.status).toBe(404)

    const fetched = await requestApp(`/api/v1/notes/${noteID}`, alpha.path)
    expect(fetched.status).toBe(200)
    expect((fetched.json as { data: { content: string } }).data.content).toBe("Alpha note body")

    const updated = await requestApp(`/api/v1/notes/${noteID}`, alpha.path, {
      method: "PATCH",
      body: JSON.stringify({ content: "Updated Alpha note" }),
    })
    expect(updated.status).toBe(200)
    expect((updated.json as { data: { content: string; summary: string } }).data.content).toBe("Updated Alpha note")

    const deleted = await requestApp(`/api/v1/notes/${noteID}`, alpha.path, { method: "DELETE" })
    expect(deleted.status).toBe(200)
    expect((deleted.json as { data: { deleted: boolean } }).data.deleted).toBe(true)

    const afterDelete = await requestApp(`/api/v1/notes/${noteID}`, alpha.path)
    expect(afterDelete.status).toBe(404)
  })

  test("AN-07 / AN-09 / AN-03 / AN-08: Skill malformed YAML -> SkillInvalidError, structural import schemas, MCP failure isolation on /command, and channel attachment 400", async () => {
    await using project = await memoryProject("r11-an-misc")

    // AN-09: structural union schema requires source/content
    const fileSchema = z.toJSONSchema(ImportBundleFile) as { anyOf?: Array<{ required?: string[] }> }
    expect(fileSchema.anyOf?.every((branch) => branch.required?.includes("content") || branch.required?.includes("contentBase64"))).toBe(true)
    const inputSchema = z.toJSONSchema(ImportFileInput) as { anyOf?: Array<{ required?: string[] }> }
    expect(
      inputSchema.anyOf?.every(
        (branch) =>
          branch.required?.includes("content") ||
          branch.required?.includes("files") ||
          branch.required?.includes("archiveBase64"),
      ),
    ).toBe(true)

    // AN-07: broken YAML frontmatter returns documented SkillInvalidError
    const brokenYaml = await requestApp("/skill/import-file", project.path, {
      method: "POST",
      body: JSON.stringify({
        filename: "SKILL.md",
        content: "---\nname: astra-broken\ndescription: [unterminated\n---\nBody\n",
      }),
    })
    expect(brokenYaml.status).toBe(400)
    expect((brokenYaml.json as { name?: string }).name).toBe("SkillInvalidError")

    // AN-08: channel attachment without public URL returns ChannelAttachmentConfigError
    const chAtt = await requestApp("/channel/attachment", project.path, {
      method: "POST",
      body: JSON.stringify({ filename: "hello.txt", mime: "text/plain", data: "SGVsbG8=" }),
    })
    expect(chAtt.status).toBe(400)
    expect((chAtt.json as { name?: string }).name).toBe("ChannelAttachmentConfigError")

    // AN-03: one failed local MCP server does not break /command?catalog=true
    const badMcp = await requestApp("/mcp", project.path, {
      method: "POST",
      body: JSON.stringify({
        name: "r11-failing-mcp",
        config: {
          type: "local",
          command: [process.execPath, "-e", "process.exit(7)"],
          timeout: 5000,
          enabled: true,
        },
      }),
    })
    expect(badMcp.status).toBe(200)
    const catalog = await requestApp("/command?catalog=true", project.path)
    expect(catalog.status).toBe(200)
    const entries = catalog.json as Array<{ name: string }>
    expect(entries.some((item) => item.name === "init")).toBe(true)
  })

  test("AN-01: project skill import with policy writes project-scoped skill_policy without polluting global or sibling projects, and removal cleans it up", async () => {
    await using projectA = await memoryProject("r11-an01-a")
    await using projectB = await memoryProject("r11-an01-b")
    const skillName = "an01-project-scoped-policy-skill"
    const skillDoc = `---\nname: ${skillName}\ndescription: Project-scoped policy isolation check\n---\nBody\n`

    const imported = await Instance.provide({
      directory: projectA.path,
      fn: () =>
        SkillManager.importFile({
          filename: "SKILL.md",
          content: skillDoc,
          policy: "deny",
        }),
    })
    expect(imported.name).toBe(skillName)

    const globalCfg = await Config.getGlobal()
    expect(globalCfg.skill_policy?.[skillName]).toBeUndefined()

    const [cfgA, installedA] = await Instance.provide({
      directory: projectA.path,
      fn: async () => [await Config.get(), await SkillManager.installed()] as const,
    })
    expect(cfgA.skill_policy?.[skillName]).toBe("deny")
    expect(installedA.find((s) => s.name === skillName)?.policy).toBe("deny")

    const cfgB = await Instance.provide({
      directory: projectB.path,
      fn: () => Config.get(),
    })
    expect(cfgB.skill_policy?.[skillName]).toBeUndefined()

    await Instance.provide({
      directory: projectA.path,
      fn: () => SkillManager.remove({ source: imported.source, kind: "path" }),
    })
    const cfgAAfter = await Instance.provide({
      directory: projectA.path,
      fn: async () => {
        await Config.state.reset()
        return Config.get()
      },
    })
    expect(cfgAAfter.skill_policy?.[skillName]).toBeUndefined()
  })
})
