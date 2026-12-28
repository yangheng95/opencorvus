import { afterEach, describe, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Database, eq } from "../src/storage/db"
import { DATABASE_MIGRATIONS } from "../src/storage/migrations"
import { SCHEMA_DDL } from "../src/storage/ddl"
import { DATABASE_APPLICATION_ID, migrateSchema } from "../src/storage/schema-migration"
import { Instance } from "../src/project/instance"
import { Project } from "../src/project/project"
import { Server } from "../src/server/server"
import { Worktree } from "../src/worktree"
import {
  inspectTerminalConfigRegistry,
  resolveEffectiveTerminalConfig,
  setupDefaultTerminalProfiles,
} from "../src/system-terminal/default-profiles"
import { validateConfigCandidate, ConfigCandidateValidationError } from "../src/config/candidate-validation"
import { Session } from "../src/session"
import { ArtifactSpaceEntryTable } from "../src/artifact-space/artifact-space.sql"
import { escapeDbTsvCell, formatDbQueryOutput } from "../src/cli/cmd/db"
import { DeclarativeHooks } from "../src/hooks"
import { CompactionHandoff } from "../src/session/compaction-handoff"
import { buildContextComposition } from "../src/session/context-composition"
import { formatMidStreamToolContinuationMessage } from "../src/session/processor-provider-step"
import { Identifier } from "../src/id/id"
import { BackgroundWakeup } from "../src/session/background-wakeup"
import { SessionInboxItemTable } from "../src/session/session.sql"
import { resetMemoryDatabase } from "./fixture/memory"

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()
}

async function withTempProject(fn: (dir: string) => Promise<void>, opts?: { git?: boolean }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-dc-dc2-"))
  try {
    await fs.writeFile(path.join(dir, "README.md"), "# DC Temp Project\n", "utf8")
    if (opts?.git) {
      git(dir, ["init"])
      git(dir, ["config", "user.email", "test@opencorvus.local"])
      git(dir, ["config", "user.name", "OpenCorvus Test"])
      git(dir, ["add", "."])
      git(dir, ["commit", "-m", "initial commit"])
    }
    await fn(dir)
  } finally {
    await Instance.disposeAll()
    await fs.rm(dir, { recursive: true, force: true })
  }
}

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 24 Slices DC & DC-2 positive contract remediation", () => {
  test(
    "DC-01 & DC-05: worktree removal guards unmerged commits with 409 WorktreeUnmergedError until confirmed by exact digest and publishes 400/409 OpenAPI contracts",
    async () => {
    await withTempProject(
      async (dir) => {
        const app = Server.App()
        const docRes = await app.request("/doc")
        expect(docRes.status).toBe(200)
        const doc = (await docRes.json()) as {
          paths: Record<string, Record<string, { responses?: Record<string, unknown> }>>
          components: { schemas: Record<string, { properties?: Record<string, unknown> }> }
        }
        const removeOp = doc.paths["/project/worktree/remove"]?.post
        expect(removeOp).toBeDefined()
        const remove400Json = JSON.stringify(removeOp?.responses?.["400"] ?? {})
        expect(remove400Json).toContain("WorktreeRemoveFailedError")
        expect(remove400Json).toContain("DirectoryRequiredError")
        const remove409Json = JSON.stringify(removeOp?.responses?.["409"] ?? {})
        expect(remove409Json).toContain("WorktreeUnmergedError")
        expect(doc.components.schemas.WorktreeRemoveInput?.properties).toHaveProperty("forceUnmergedDigest")

        const unmerged = await Instance.provide({
          directory: dir,
          fn: () => Worktree.create({ name: "unmerged-guard" }),
        })
        await fs.writeFile(path.join(unmerged.directory, "work.txt"), "valuable committed work\n", "utf8")
        git(unmerged.directory, ["add", "work.txt"])
        git(unmerged.directory, ["commit", "-m", "unmerged branch commit"])
        const expectedCommit = git(unmerged.directory, ["rev-parse", "HEAD"])

        // Without confirmation digest -> 409 WorktreeUnmergedError, directory and branch stay intact.
        const refused = await app.request("/project/worktree/remove", {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-directory": dir },
          body: JSON.stringify({ directory: unmerged.directory, occurrenceID: unmerged.occurrenceID }),
        })
        expect(refused.status).toBe(409)
        const refusedBody = (await refused.json()) as {
          name: string
          data: {
            directory: string
            branch: string
            commit: string
            primaryBranch: string
            forceUnmergedDigest: string
          }
        }
        expect(refusedBody.name).toBe("WorktreeUnmergedError")
        expect(refusedBody.data.branch).toBe(unmerged.branch)
        expect(refusedBody.data.commit).toBe(expectedCommit)
        expect(refusedBody.data.forceUnmergedDigest).toMatch(/^[a-f0-9]{64}$/)
        expect(git(dir, ["rev-parse", "--verify", `refs/heads/${unmerged.branch}`])).toBe(expectedCommit)
        await fs.access(unmerged.directory)

        // Wrong digest is still rejected with 409.
        const wrongDigest = await app.request("/project/worktree/remove", {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-directory": dir },
          body: JSON.stringify({
            directory: unmerged.directory,
            occurrenceID: unmerged.occurrenceID,
            forceUnmergedDigest: "0".repeat(64),
          }),
        })
        expect(wrongDigest.status).toBe(409)

        // Matching digest confirms intentional deletion -> 200 removed.
        const confirmed = await app.request("/project/worktree/remove", {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-directory": dir },
          body: JSON.stringify({
            directory: unmerged.directory,
            occurrenceID: unmerged.occurrenceID,
            forceUnmergedDigest: refusedBody.data.forceUnmergedDigest,
          }),
        })
        expect(confirmed.status).toBe(200)
        expect(await confirmed.json()).toEqual({ ok: true, status: "removed" })

        // A clean worktree at primary HEAD (already merged) still removes on first call with 200.
        const cleanMerged = await Instance.provide({
          directory: dir,
          fn: () => Worktree.create({ name: "clean-merged" }),
        })
        const cleanRemove = await app.request("/project/worktree/remove", {
          method: "POST",
          headers: { "content-type": "application/json", "x-opencorvus-directory": dir },
          body: JSON.stringify({ directory: cleanMerged.directory, occurrenceID: cleanMerged.occurrenceID }),
        })
        expect(cleanRemove.status).toBe(200)
        expect(await cleanRemove.json()).toEqual({ ok: true, status: "removed" })
      },
      { git: true },
    )
    },
    30_000,
  )

  test("DC-02: default-only terminal config preserves default profile registry and candidate validation rejects unknown defaults", async () => {
    const defaults = setupDefaultTerminalProfiles()
    expect(defaults).toBeDefined()
    const profileIDs = Object.keys(defaults!.profiles!)
    expect(profileIDs.length).toBeGreaterThan(0)
    const chosenDefault = profileIDs.includes("cmd") ? "cmd" : profileIDs[0]!

    const resolved = resolveEffectiveTerminalConfig({ default_profile_id: chosenDefault })
    expect(resolved?.default_profile_id).toBe(chosenDefault)
    expect(Object.keys(resolved?.profiles ?? {})).toEqual(profileIDs)

    const validInspect = inspectTerminalConfigRegistry({ default_profile_id: chosenDefault })
    expect(validInspect.ok).toBe(true)
    if (validInspect.ok) {
      expect(validInspect.defaultProfileID).toBe(chosenDefault)
      expect(Object.hasOwn(validInspect.profiles, chosenDefault)).toBe(true)
    }

    const unknownInspect = inspectTerminalConfigRegistry({ default_profile_id: "nonexistent-shell-dc02" })
    expect(unknownInspect).toEqual({
      ok: false,
      message: "Terminal default_profile_id references unknown profile: nonexistent-shell-dc02",
    })

    await withTempProject(async (dir) => {
      await fs.mkdir(path.join(dir, ".opencorvus"), { recursive: true })
      await fs.writeFile(
        path.join(dir, ".opencorvus", "opencorvus.jsonc"),
        JSON.stringify({ terminal: { default_profile_id: chosenDefault } }, null, 2),
        "utf8",
      )
      const app = Server.App()
      const res = await app.request("/terminal/profiles", {
        headers: { "x-opencorvus-directory": dir },
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { defaultProfileID: string; profiles: Array<{ id: string }> }
      expect(body.defaultProfileID).toBe(chosenDefault)
      expect(body.profiles.map((p) => p.id)).toContain(chosenDefault)

      let validationError: unknown
      try {
        await validateConfigCandidate({
          config: { terminal: { default_profile_id: "nonexistent-shell-dc02" } },
          root: "config",
          projectDirectory: dir,
        })
      } catch (err) {
        validationError = err
      }
      expect(ConfigCandidateValidationError.isInstance(validationError)).toBe(true)
      expect((validationError as InstanceType<typeof ConfigCandidateValidationError>).data.message).toContain(
        "nonexistent-shell-dc02",
      )
    })
  })

  test("DC-03: OCV2 v41 preserves existing QuickNote rows with revision=1 and HTTP PATCH/DELETE enforce expectedRevision with 409 conflict", async () => {
    // 1. Verify OCV2 v40 -> v41 upgrade preserves existing QuickNote data with revision=1.
    const sqlite = new SQLite(":memory:")
    try {
      sqlite.exec(`PRAGMA application_id = ${DATABASE_APPLICATION_ID}; PRAGMA foreign_keys = ON;`)
      sqlite.exec(DATABASE_MIGRATIONS[36]!.ddl!)
      for (const step of DATABASE_MIGRATIONS.slice(37, 40)) {
        if (step.sql) sqlite.exec(step.sql)
        step.migrate?.(sqlite)
      }
      sqlite.exec(`PRAGMA user_version = 40;`)
      sqlite
        .query(
          `INSERT INTO quick_note (id, project_id, content, summary, tags, status, time_created, time_updated)
           VALUES (?, NULL, ?, ?, '[]', 'draft', 1000, 1000)`,
        )
        .run("note_pre_v41", "Legacy note body", "Legacy note body")
      const receipt = migrateSchema({
        sqlite,
        databasePath: ":memory:",
        applicationId: DATABASE_APPLICATION_ID,
        migrations: DATABASE_MIGRATIONS,
        currentDDL: SCHEMA_DDL,
        validate() {},
      })
      expect(receipt.from).toBe(40)
      expect(receipt.to).toBe(41)
      const upgraded = sqlite
        .query<{ id: string; content: string; revision: number }, [string]>(
          `SELECT id, content, revision FROM quick_note WHERE id = ?`,
        )
        .get("note_pre_v41")
      expect(upgraded).toEqual({ id: "note_pre_v41", content: "Legacy note body", revision: 1 })
    } finally {
      sqlite.close()
    }

    // 2. Verify live HTTP CRUD + optimistic concurrency 409 conflict.
    await withTempProject(async (dir) => {
      const app = Server.App()
      const headers = { "content-type": "application/json", "x-opencorvus-directory": dir }
      const createRes = await app.request("/api/v1/notes", {
        method: "POST",
        headers,
        body: JSON.stringify({ content: "Initial note v1" }),
      })
      expect(createRes.status).toBe(200)
      const created = (await createRes.json()) as { data: { note_id: string; revision: number } }
      expect(created.data.revision).toBe(1)
      const noteID = created.data.note_id

      const patchV2 = await app.request(`/api/v1/notes/${encodeURIComponent(noteID)}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ content: "Updated note v2", expectedRevision: 1 }),
      })
      expect(patchV2.status).toBe(200)
      const updatedV2 = (await patchV2.json()) as { data: { content: string; revision: number } }
      expect(updatedV2.data.content).toBe("Updated note v2")
      expect(updatedV2.data.revision).toBe(2)

      const stalePatch = await app.request(`/api/v1/notes/${encodeURIComponent(noteID)}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ content: "Stale overwrite", expectedRevision: 1 }),
      })
      expect(stalePatch.status).toBe(409)
      const stalePatchBody = (await stalePatch.json()) as {
        name: string
        data: { noteID: string; expectedRevision: number; currentRevision: number }
      }
      expect(stalePatchBody.name).toBe("QuickNoteRevisionConflictError")
      expect(stalePatchBody.data).toMatchObject({ noteID, expectedRevision: 1, currentRevision: 2 })

      const staleDelete = await app.request(`/api/v1/notes/${encodeURIComponent(noteID)}?expectedRevision=1`, {
        method: "DELETE",
        headers: { "x-opencorvus-directory": dir },
      })
      expect(staleDelete.status).toBe(409)
      const staleDeleteBody = (await staleDelete.json()) as { name: string }
      expect(staleDeleteBody.name).toBe("QuickNoteRevisionConflictError")

      const checkAfterStale = await app.request(`/api/v1/notes/${encodeURIComponent(noteID)}`, {
        headers: { "x-opencorvus-directory": dir },
      })
      expect(checkAfterStale.status).toBe(200)
      expect(((await checkAfterStale.json()) as { data: { content: string; revision: number } }).data).toMatchObject({
        content: "Updated note v2",
        revision: 2,
      })

      const okDelete = await app.request(`/api/v1/notes/${encodeURIComponent(noteID)}?expectedRevision=2`, {
        method: "DELETE",
        headers: { "x-opencorvus-directory": dir },
      })
      expect(okDelete.status).toBe(200)
      expect(await okDelete.json()).toEqual({ code: 200, data: { note_id: noteID, deleted: true } })
    })
  })

  test("DC-04: first-time snapshot import populates Artifact Space byte_size immediately from verified bundled attachment bytes", async () => {
    await withTempProject(async (dir) => {
      const payloadBytes = Buffer.from("Quarterly report content for DC-04 byte-size verification.\n", "utf8")
      const sha = crypto.createHash("sha256").update(payloadBytes).digest("hex")
      const now = Date.now()
      const sessionID = Identifier.ascending("session")
      const userMsgID = Identifier.ascending("message")
      const assistantMsgID = Identifier.ascending("message")
      const userPartID = Identifier.ascending("part")
      const filePartID = Identifier.ascending("part")

      await Instance.provide({
        directory: dir,
        fn: async () => {
          const projectID = Instance.project.id
          const url = `/attachment/${encodeURIComponent(projectID)}/${sha}.txt`
          await Session.importSnapshot({
            schemaVersion: 1,
            info: {
              id: sessionID,
              slug: "dc04-import",
              version: "0.3.15",
              projectID,
              directory: dir,
              title: "DC-04 Snapshot Import",
              kind: "assistant",
              time: { created: now, updated: now + 10 },
            },
            messages: [
              {
                info: {
                  id: userMsgID,
                  sessionID,
                  role: "user",
                  author: "user",
                  time: { created: now },
                  agent: "coding",
                  model: { providerID: "openai", modelID: "gpt-5" },
                },
                parts: [
                  {
                    id: userPartID,
                    sessionID,
                    messageID: userMsgID,
                    type: "text",
                    text: "Generate report",
                  },
                ],
              },
              {
                info: {
                  id: assistantMsgID,
                  sessionID,
                  role: "assistant",
                  author: "coding",
                  parentID: userMsgID,
                  modelID: "gpt-5",
                  providerID: "openai",
                  mode: "coding",
                  agent: "coding",
                  path: { cwd: dir, root: dir },
                  cost: 0,
                  tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
                  finish: "stop",
                  time: { created: now + 1, completed: now + 5 },
                },
                parts: [
                  {
                    id: filePartID,
                    sessionID,
                    messageID: assistantMsgID,
                    type: "file",
                    mime: "text/plain",
                    filename: "report.txt",
                    url,
                  },
                ],
              },
            ],
            attachments: [
              {
                url,
                mime: "text/plain",
                filename: "report.txt",
                sha,
                size: payloadBytes.byteLength,
                base64: payloadBytes.toString("base64"),
              },
            ],
          })

          const entries = Database.use((db) =>
            db
              .select()
              .from(ArtifactSpaceEntryTable)
              .where(eq(ArtifactSpaceEntryTable.session_id, sessionID))
              .all(),
          )
          expect(entries.length).toBe(1)
          expect(entries[0]!.byte_size).toBe(payloadBytes.byteLength)
          const download = JSON.parse(entries[0]!.source_download_json ?? "{}") as { bytes?: number; sha?: string }
          expect(download.bytes).toBe(payloadBytes.byteLength)
          expect(download.sha).toBe(sha)
        },
      })
    })
  })

  test("DC-06: Project PATCH OpenAPI and runtime both reject blank names and empty nested objects while accepting valid updates", async () => {
    await withTempProject(async (dir) => {
      const app = Server.App()
      const docRes = await app.request("/doc")
      expect(docRes.status).toBe(200)
      const doc = (await docRes.json()) as {
        paths: Record<string, Record<string, { requestBody?: { content?: Record<string, { schema?: Record<string, unknown> }> } }>>
      }
      const patchSchema = doc.paths["/project/{projectID}"]?.patch?.requestBody?.content?.["application/json"]?.schema as {
        properties?: {
          name?: { pattern?: string }
          icon?: { anyOf?: unknown[] }
          commands?: { required?: string[] }
        }
        anyOf?: unknown[]
      }
      expect(patchSchema?.properties?.name?.pattern).toBe("\\S")
      expect(patchSchema?.properties?.icon?.anyOf).toEqual([{ required: ["url"] }, { required: ["color"] }])
      expect(patchSchema?.properties?.commands?.required).toEqual(["start"])
      expect(patchSchema?.anyOf).toEqual([{ required: ["name"] }, { required: ["icon"] }, { required: ["commands"] }])

      const cur = await app.request("/project/current", { headers: { "x-opencorvus-directory": dir } })
      expect(cur.status).toBe(200)
      const project = (await cur.json()) as { id: string }

      const blankName = await app.request(`/project/${encodeURIComponent(project.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-opencorvus-directory": dir },
        body: JSON.stringify({ name: "   " }),
      })
      expect(blankName.status).toBe(400)

      const emptyNestedIcon = await app.request(`/project/${encodeURIComponent(project.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-opencorvus-directory": dir },
        body: JSON.stringify({ name: "Birch", icon: {} }),
      })
      expect(emptyNestedIcon.status).toBe(400)

      const validPatch = await app.request(`/project/${encodeURIComponent(project.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-opencorvus-directory": dir },
        body: JSON.stringify({ name: "  Birch  ", icon: { color: "#2b6cb0" } }),
      })
      expect(validPatch.status).toBe(200)
      const updated = (await validPatch.json()) as { name?: string; icon?: { color?: string } }
      expect(updated.name).toBe("Birch")
      expect(updated.icon?.color).toBe("#2b6cb0")
    })
  })

  test("DC-07: RSI read endpoints uniformly infer project scope when projectID is supplied without scope and reject scope=global&projectID", async () => {
    await withTempProject(async (dir) => {
      const app = Server.App()
      const cur = await app.request("/project/current", { headers: { "x-opencorvus-directory": dir } })
      expect(cur.status).toBe(200)
      const project = (await cur.json()) as { id: string }

      const overviewRes = await app.request(`/global/rsi/overview?projectID=${encodeURIComponent(project.id)}`)
      expect(overviewRes.status).toBe(200)
      const overview = (await overviewRes.json()) as {
        project: { deployment: { scopeKey: string } } | null
        recentGenerations: Array<{ scope: string; projectID: string | null }>
        lineage: unknown[]
      }
      const explicitProjectOverviewRes = await app.request(
        `/global/rsi/overview?scope=project&projectID=${encodeURIComponent(project.id)}`,
      )
      expect(explicitProjectOverviewRes.status).toBe(200)
      const explicitProjectOverview = (await explicitProjectOverviewRes.json()) as typeof overview
      expect(overview.project?.deployment.scopeKey).toBe(`project:${project.id}`)
      expect(overview.recentGenerations).toEqual(explicitProjectOverview.recentGenerations)
      expect(overview.lineage).toEqual(explicitProjectOverview.lineage)

      const gensRes = await app.request(`/global/rsi/generations?projectID=${encodeURIComponent(project.id)}`)
      expect(gensRes.status).toBe(200)
      const gens = (await gensRes.json()) as { generations: Array<{ scope: string; projectID: string | null }> }
      const explicitProjectGensRes = await app.request(
        `/global/rsi/generations?scope=project&projectID=${encodeURIComponent(project.id)}`,
      )
      expect(explicitProjectGensRes.status).toBe(200)
      expect(gens).toEqual(await explicitProjectGensRes.json())

      const logsRes = await app.request(`/global/rsi/logs?projectID=${encodeURIComponent(project.id)}`)
      expect(logsRes.status).toBe(200)

      const convRes = await app.request(`/global/rsi/conversations?projectID=${encodeURIComponent(project.id)}`)
      expect(convRes.status).toBe(200)

      for (const conflictUrl of [
        `/global/rsi/overview?scope=global&projectID=${encodeURIComponent(project.id)}`,
        `/global/rsi/generations?scope=global&projectID=${encodeURIComponent(project.id)}`,
        `/global/rsi/logs?scope=global&projectID=${encodeURIComponent(project.id)}`,
      ]) {
        const res = await app.request(conflictUrl)
        expect(res.status).toBe(400)
      }
    })
  })

  test("DC-08: DB TSV output retains column headers on empty result sets and distinguishes NULL, empty string, literal \\N, and BLOB", () => {
    expect(formatDbQueryOutput(["id", "label"], [], "tsv")).toBe("id\tlabel")
    expect(formatDbQueryOutput([], [], "tsv")).toBe("")
    expect(escapeDbTsvCell(null)).toBe("\\N")
    expect(escapeDbTsvCell(undefined)).toBe("\\N")
    expect(escapeDbTsvCell("")).toBe("")
    expect(escapeDbTsvCell("\\N")).toBe("\\\\N")
    expect(escapeDbTsvCell(new Uint8Array([0x00, 0x0a, 0xff]))).toBe("\\x000aff")
    expect(escapeDbTsvCell("0,10,255")).toBe("0,10,255")

    const tsv = formatDbQueryOutput(
      ["nil", "empty", "lit_null", "blob", "csv_text"],
      [[null, "", "\\N", new Uint8Array([0x00, 0xff]), "0,255"]],
      "tsv",
    )
    expect(tsv).toBe("nil\tempty\tlit_null\tblob\tcsv_text\n\\N\t\t\\\\N\t\\x00ff\t0,255")
  })

  test("DC2-01 & DC2-02: crash-recovered background subagent reconciles durable settlement wake into parent SessionInbox idempotently", async () => {
    await withTempProject(async (dir) => {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const parent = await Session.createNext({ kind: "assistant", directory: dir, title: "DC2-02 Parent" })
          const originMsgID = Identifier.ascending("message")
          const now = Date.now()
          await Session.persistMessage({
            info: {
              id: originMsgID,
              sessionID: parent.id,
              role: "user",
              author: "user",
              time: { created: now },
              agent: "coding",
              model: { providerID: "openai", modelID: "gpt-5" },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: parent.id,
                messageID: originMsgID,
                type: "text",
                text: "Delegate work in background",
              },
            ],
          })

          // Create a child session with durable background delegation metadata
          // (no in-memory managedSubagentStore handle, mirroring post-crash restart).
          const child = await Session.createNext({
            kind: "assistant",
            parentID: parent.id,
            directory: dir,
            title: "Delegated: Cold-recovered worker",
            metadata: {
              delegation: {
                kind: "session-local",
                profileID: "subagent",
                parentAgent: "coding",
                parentMessageID: originMsgID,
                parentToolCallID: "call_dc2_02",
                parentDirectory: dir,
                background: true,
              },
            },
          })

          const childUserID = Identifier.ascending("message")
          const childAssistantID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: childUserID,
              sessionID: child.id,
              role: "user",
              author: "coding",
              time: { created: now + 5 },
              agent: "coding",
              model: { providerID: "openai", modelID: "gpt-5" },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: child.id,
                messageID: childUserID,
                type: "text",
                text: "Finish recovered task",
              },
            ],
          })
          await Session.persistMessage({
            info: {
              id: childAssistantID,
              sessionID: child.id,
              role: "assistant",
              author: "coding",
              parentID: childUserID,
              modelID: "gpt-5",
              providerID: "openai",
              mode: "coding",
              agent: "coding",
              path: { cwd: dir, root: dir },
              cost: 0,
              tokens: { total: 22, input: 10, output: 12, reasoning: 0, cache: { read: 0, write: 0 } },
              finish: "stop",
              time: { created: now + 10, completed: now + 20 },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: child.id,
                messageID: childAssistantID,
                type: "text",
                text: "Recovered subagent final handoff.",
              },
            ],
          })

          // Reconcile durable settlement wake twice -> exactly one deterministic SessionInbox item.
          await BackgroundWakeup.reconcileSubagentSettlement({ childSessionID: child.id })
          await BackgroundWakeup.reconcileSubagentSettlement({ childSessionID: child.id })

          const inboxRows = Database.use((db) =>
            db
              .select()
              .from(SessionInboxItemTable)
              .where(eq(SessionInboxItemTable.session_id, parent.id))
              .all(),
          )
          expect(inboxRows.length).toBe(1)
          expect(inboxRows[0]!.source_kind).toBe("subagent")
          expect(inboxRows[0]!.request_id).toBe(`subagent-settled:${child.id}:${childAssistantID}`)
          expect(JSON.stringify(inboxRows[0]!.parts)).toContain("Recovered subagent final handoff.")
        },
      })
    })
  })

  test("DC2-03: fail_closed PreToolUse hook blocks malformed structured JSON output while permitting plain-text hooks", async () => {
    await withTempProject(async (dir) => {
      const hooksDir = path.join(dir, ".opencorvus")
      await fs.mkdir(hooksDir, { recursive: true })
      const malformedCmd = `${JSON.stringify(process.execPath)} -e ${JSON.stringify("process.stdout.write('{\"decision\":\"allow\",')")}`
      const plainCmd = `${JSON.stringify(process.execPath)} -e ${JSON.stringify("process.stdout.write('plain advisory note')")}`

      // 1. Malformed structured JSON with fail_closed: true -> blocks PreToolUse with bounded diagnostic.
      await fs.writeFile(
        path.join(hooksDir, "hooks.json"),
        JSON.stringify({
          hooks: {
            PreToolUse: [{ name: "malformed-guard", matcher: "write", command: malformedCmd, fail_closed: true }],
          },
        }),
        "utf8",
      )
      let blocked: unknown
      try {
        await DeclarativeHooks.dispatchPluginLifecycle({
          name: "tool.execute.before",
          projectDir: dir,
          input: { tool: "write", sessionID: "ses_dc2_03", callID: "call_1" },
          output: { args: { filePath: "demo.txt" } },
          trustProjectHooks: true,
        })
      } catch (err) {
        blocked = err
      }
      expect(blocked).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
      const blockedErr = blocked as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>
      expect(blockedErr.reason).toBe("Declarative hook returned a malformed structured JSON response.")
      expect(blockedErr.causeClass).toBe("command")

      // 2. Plain text output (not starting with `{`) with fail_closed: true still succeeds cleanly.
      await fs.writeFile(
        path.join(hooksDir, "hooks.json"),
        JSON.stringify({
          hooks: {
            PreToolUse: [{ name: "plain-guard", matcher: "write", command: plainCmd, fail_closed: true }],
          },
        }),
        "utf8",
      )
      const plainRes = await DeclarativeHooks.dispatchPluginLifecycle({
        name: "tool.execute.before",
        projectDir: dir,
        input: { tool: "write", sessionID: "ses_dc2_03", callID: "call_2" },
        output: { args: { filePath: "demo.txt" } },
        trustProjectHooks: true,
      })
      expect(plainRes.feedback.length).toBe(1)
      expect(plainRes.feedback[0]).toContain("plain advisory note")
    })
  })

  test("DC2-04: rejected compaction attempt text is excluded from context composition steps and assistantText totals", () => {
    const now = Date.now()
    const sessionID = "ses_dc2_04"
    const userMsgID = "msg_u1"
    const okAssistantID = "msg_a1"
    const rejectedCompactionID = "msg_c_bad"

    const rejectedInfo = {
      id: rejectedCompactionID,
      sessionID,
      role: "assistant" as const,
      parentID: userMsgID,
      modelID: "gpt-5",
      providerID: "openai",
      mode: "coding",
      agent: "compaction",
      author: "compaction" as const,
      summary: true,
      finish: "length",
      path: { cwd: "/tmp", root: "/tmp" },
      cost: 0,
      tokens: { input: 100, output: 500, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created: now + 2, completed: now + 3 },
    }
    expect(CompactionHandoff.isRejectedAttemptMessage(rejectedInfo)).toBe(true)
    expect(
      CompactionHandoff.isRejectedAttemptMessage({
        ...rejectedInfo,
        finish: "stop",
      }),
    ).toBe(false)

    const hugeRejectedText = "REJECTED_COMPACTION_BODY ".repeat(1000) // ~25,000 chars
    const composition = buildContextComposition({
      allMessagesCompactionCount: 0,
      outputText: (_part, text) => text,
      activeMessages: [
        {
          info: {
            id: userMsgID,
            sessionID,
            role: "user",
            time: { created: now },
            agent: "coding",
            model: { providerID: "openai", modelID: "gpt-5" },
          },
          parts: [{ id: "prt_u1", sessionID, messageID: userMsgID, type: "text", text: "Hello" }],
        },
        {
          info: {
            id: okAssistantID,
            sessionID,
            role: "assistant",
            parentID: userMsgID,
            modelID: "gpt-5",
            providerID: "openai",
            mode: "coding",
            agent: "coding",
            path: { cwd: "/tmp", root: "/tmp" },
            cost: 0,
            tokens: { input: 50, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: now + 1, completed: now + 2 },
          },
          parts: [{ id: "prt_a1", sessionID, messageID: okAssistantID, type: "text", text: "Short reply." }],
        },
        {
          info: rejectedInfo,
          parts: [
            {
              id: "prt_c_bad",
              sessionID,
              messageID: rejectedCompactionID,
              type: "text",
              text: hugeRejectedText,
            },
          ],
        },
      ],
    })

    expect(composition.assistantDetail.activeSteps).toBe(1)
    expect(composition.assistantDetail.textTokens).toBeLessThan(50)
  })

  test("DC2-05: mid-stream tool continuation status distinguishes completed tool results from error-only interrupted tool parts", () => {
    expect(
      formatMidStreamToolContinuationMessage({
        cls: "stream_interrupted",
        backoffMs: 500,
        hasCompletedToolPart: true,
      }),
    ).toBe("stream_interrupted: preserving completed tool results and continuing after 500ms")

    expect(
      formatMidStreamToolContinuationMessage({
        cls: "stream_interrupted",
        backoffMs: 500,
        hasCompletedToolPart: false,
      }),
    ).toBe("stream_interrupted: retaining interrupted tool error and continuing after 500ms")
  })
})
