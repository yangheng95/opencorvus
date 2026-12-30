import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { ArtifactSpaceTaskResourceRef, isHttpBrowserPreviewUrl } from "@opencorvus-ai/transport-protocol"
import { TaskArtifactRefSchema } from "@opencorvus-ai/plugin/task-artifact"
import { toToolKind } from "@/acp/agent-content"
import { canonicalBrowserPreviewUrl } from "@/browser-preview/url-identity"
import { EngineTaskTable } from "@/engine/engine.sql"
import { DeclarativeHookEntrySchema, resolveDeclarativeHookKind } from "@/hooks/matcher"
import { InteractiveArtifactTable } from "@/interactive-artifact/schema-base"
import { LspManager } from "@/lsp/manager"
import { Memory } from "@/memory"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Project } from "@/project/project"
import { QuickNoteContent } from "@/quicknote/text-processor"
import { InvalidAutomationRecurrenceError, Recurrence } from "@/scheduler/recurrence"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { MemoryTool } from "@/tool/memory"
import { Tool } from "@/tool/tool"
import { Worktree } from "@/worktree"
import { CreateFailedError } from "@/worktree/contracts"
import { Workspace } from "@/workspace/workspace"
import { tmpdir } from "./fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

let previousTaskProcessMode: string | undefined

beforeAll(() => {
  previousTaskProcessMode = process.env.OPENCORVUS_TASK_PROCESS_MODE
  process.env.OPENCORVUS_TASK_PROCESS_MODE = "native"
})

afterAll(async () => {
  if (previousTaskProcessMode === undefined) delete process.env.OPENCORVUS_TASK_PROCESS_MODE
  else process.env.OPENCORVUS_TASK_PROCESS_MODE = previousTaskProcessMode
  await resetMemoryDatabase()
})

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
  await LspManager.disposeAll()
})

async function req(url: string, init?: RequestInit) {
  return runOutsideInstanceContext(() => Server.App().request(url, init))
}

describe("Round 15 Astra real-machine remediation (BI-01..BK-11)", () => {
  test("BI-01 & BI-02 & BI-08: concurrent task creation coalesces, concurrent archive/restore linearizes, and rolled-back session logs defer", async () => {
    await using project = await tmpdir({ git: true })
    const dir = project.path
    const headers = { "x-opencorvus-directory": dir, "content-type": "application/json" }

    // BI-02: 3 concurrent identical POST /task calls coalesce cleanly onto 1 task
    const body = JSON.stringify({
      requestID: "r15-bi02-race",
      title: "ΚΟΣΜΟΣ",
      request: "Analyze ÉCOLE deliverables",
      productPillar: "code",
      promptProfile: "base",
    })
    const createResponses = await Promise.all([
      req("http://localhost/task", { method: "POST", headers, body }),
      req("http://localhost/task", { method: "POST", headers, body }),
      req("http://localhost/task", { method: "POST", headers, body }),
    ])
    for (const res of createResponses) expect(res.status).toBe(202)
    const createdPayloads = await Promise.all(createResponses.map((r) => r.json() as Promise<{ task_id: string }>))
    const taskID = createdPayloads[0]!.task_id
    expect(typeof taskID).toBe("string")
    expect(createdPayloads.every((p) => p.task_id === taskID)).toBe(true)

    const rows = Database.use((db) => db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).all())
    expect(rows).toHaveLength(1)

    // BI-01: 6 overlapping archive requests + staggered restore all return 200 true and settle restored
    const archiveBody = JSON.stringify({ archived: true, surface: "api", reason: "r15 concurrent archive" })
    const restoreBody = JSON.stringify({ archived: false })
    const archiveCalls = Array.from({ length: 6 }, () =>
      req(`http://localhost/task/${taskID}/archive`, { method: "PATCH", headers, body: archiveBody }),
    )
    await Bun.sleep(100)
    const restoreCall = req(`http://localhost/task/${taskID}/archive`, {
      method: "PATCH",
      headers,
      body: restoreBody,
    })
    const results = await Promise.all([...archiveCalls, restoreCall])
    for (const res of results) {
      expect(res.status).toBe(200)
      expect(await res.json()).toBe(true)
    }
    const finalRow = Database.use((db) => db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get())
    expect(finalRow?.time_archived).toBeNull()

    // Serial archive followed by repeat archive preserves original timestamp without 500
    const arch1 = await req(`http://localhost/task/${taskID}/archive`, {
      method: "PATCH",
      headers,
      body: archiveBody,
    })
    expect(arch1.status).toBe(200)
    const ts1 = Database.use((db) => db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get())
      ?.time_archived
    expect(typeof ts1).toBe("number")
    const arch2 = await req(`http://localhost/task/${taskID}/archive`, {
      method: "PATCH",
      headers,
      body: archiveBody,
    })
    expect(arch2.status).toBe(200)
    const ts2 = Database.use((db) => db.select().from(EngineTaskTable).where(eq(EngineTaskTable.id, taskID)).get())
      ?.time_archived
    expect(ts2).toBe(ts1)

    // BI-08: retry the same prepared Session after rollback and observe only the committed effect.
    await Instance.provide({
      directory: dir,
      fn: async () => {
        const prepared = await Session.prepareNext({ kind: "root", directory: dir, title: "r15 rollback check" })
        const rollback = new Error("intentional rollback")
        const receipts: { attempt: string; sessionID: string }[] = []
        const persist = (db: Database.TxOrDb, attempt: string) => {
          const session = Session.persistPreparedNextInTransaction(db, prepared)
          Database.effect(() => {
            receipts.push({ attempt, sessionID: session.id })
          })
        }
        let caught: unknown
        try {
          Database.immediateTransaction<void>((db) => {
            persist(db, "first")
            throw rollback
          })
        } catch (error) {
          caught = error
        }
        expect(caught).toBe(rollback)
        expect(caught).toMatchObject({ message: "intentional rollback" })

        Database.immediateTransaction((db) => persist(db, "retry"))
        await Database.awaitEffectIdle(5_000)
        expect(receipts).toEqual([{ attempt: "retry", sessionID: prepared.id }])
      },
    })
  }, 60_000)

  test("BI-03, BI-04, BI-05 & BI-06: continuous-goal ownerID 400, GLOB cap 400, directory filter 400/trim, and Greek/accent search parity", async () => {
    await using project = await tmpdir({ git: true })
    const dir = project.path
    const headers = { "x-opencorvus-directory": dir, "content-type": "application/json" }

    // BI-03: whitespace & >200-char ownerID return 400 across GET/POST/PATCH
    for (const badOwner of ["%20", "%09", "a".repeat(201)]) {
      const getRes = await req(`http://localhost/continuous-goal/chat/${badOwner}`, { headers })
      expect(getRes.status).toBe(400)
      const postRes = await req(`http://localhost/continuous-goal/task/${badOwner}`, {
        method: "POST",
        headers,
        body: JSON.stringify({ requestID: "req-1", objective: "test" }),
      })
      expect(postRes.status).toBe(400)
      const patchRes = await req(`http://localhost/continuous-goal/mission/${badOwner}`, {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          requestID: "req-2",
          goalID: "g1",
          expectedRevision: "r1",
          status: "paused",
          reason: "pause",
        }),
      })
      expect(patchRes.status).toBe(400)
    }

    // Seed a task with Greek & accented title/request
    const createRes = await req("http://localhost/task", {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: "ΚΟΣΜΟΣ ÉCOLE",
        request: "ΚΟΣΜΟΣ ÉCOLE task",
        productPillar: "code",
        promptProfile: "base",
      }),
    })
    expect(createRes.status).toBe(202)

    // BI-04: 12,499 'a' returns 200; 12,500 'a' returns 400 across work-ledger, archive, mission, session
    const okSearch = "a".repeat(12_499)
    const tooLong = "a".repeat(12_500)
    for (const route of ["/work-ledger", "/work-ledger/archive", "/mission", "/session"]) {
      const okRes = await req(`http://localhost${route}?search=${okSearch}`, { headers })
      expect(okRes.status).toBe(200)
      const badRes = await req(`http://localhost${route}?search=${tooLong}`, { headers })
      expect(badRes.status).toBe(400)
    }

    // BI-05: whitespace-only directory filter returns 400 across all global lists; padded directory matches exact project
    for (const route of ["/work-ledger", "/work-ledger/archive", "/mission", "/session", "/global/tasks"]) {
      const blankDirRes = await req(`http://localhost${route}?directory=%20%20`)
      expect(blankDirRes.status).toBe(400)
    }
    const paddedDir = encodeURIComponent(`  ${dir}  `)
    const paddedTasks = await req(`http://localhost/global/tasks?directory=${paddedDir}`)
    expect(paddedTasks.status).toBe(200)
    const paddedTasksJson = (await paddedTasks.json()) as { tasks: Array<{ task: { title: string } }> }
    expect(paddedTasksJson.tasks.some((item) => item.task.title === "ΚΟΣΜΟΣ ÉCOLE")).toBe(true)

    const paddedLedger = await req(`http://localhost/work-ledger?directory=${paddedDir}`)
    expect(paddedLedger.status).toBe(200)
    const paddedLedgerJson = (await paddedLedger.json()) as { rows: Array<{ kind: string; title: string }> }
    expect(paddedLedgerJson.rows.some((r) => r.kind === "task" && r.title === "ΚΟΣΜΟΣ ÉCOLE")).toBe(true)

    // BI-06: uppercase Greek prefix ΚΟΣ, lowercase κοσ, and padded "  ÉCOLE  " all match across /tasks, /global/tasks, /work-ledger
    for (const term of ["ΚΟΣ", "κοσ", "  ÉCOLE  "]) {
      const q = encodeURIComponent(term)
      const projectTasks = (await (await req(`http://localhost/tasks?q=${q}`, { headers })).json()) as {
        tasks: Array<{ task: { title: string } }>
      }
      expect(projectTasks.tasks.some((item) => item.task.title === "ΚΟΣΜΟΣ ÉCOLE")).toBe(true)
      const globalTasks = (await (await req(`http://localhost/global/tasks?q=${q}`)).json()) as {
        tasks: Array<{ task: { title: string } }>
      }
      expect(globalTasks.tasks.some((item) => item.task.title === "ΚΟΣΜΟΣ ÉCOLE")).toBe(true)
      const ledger = (await (await req(`http://localhost/work-ledger?search=${q}`)).json()) as {
        rows: Array<{ kind: string; title: string }>
      }
      expect(ledger.rows.some((r) => r.kind === "task" && r.title === "ΚΟΣΜΟΣ ÉCOLE")).toBe(true)
    }
  }, 60_000)

  test("BJ-01 & BJ-09: recurrence rejects inline DTSTART/TZID and canonicalizes lowercase dtstart", () => {
    expect(() =>
      Recurrence.parse("DTSTART:20280301T120000Z\nRRULE:FREQ=DAILY;COUNT=3;DTSTART=20290101T120000Z"),
    ).toThrow(InvalidAutomationRecurrenceError)
    expect(() =>
      Recurrence.parse("DTSTART:20280301T120000Z\nRRULE:FREQ=DAILY;COUNT=3;TZID=Mars/Foo"),
    ).toThrow(InvalidAutomationRecurrenceError)

    const lower = Recurrence.parse("dtstart:20280301t120000z\nrrule:freq=daily;count=3")
    expect(lower.normalized).toContain("DTSTART:20280301T120000Z")
    expect(Recurrence.nextRun("dtstart:20280301t120000z\nrrule:freq=daily;count=3", 0)).toBe(
      Date.UTC(2028, 2, 1, 12, 0, 0),
    )

    let badDateErr: unknown
    try {
      Recurrence.parse("dtstart:20280230t120000z\nrrule:freq=daily;count=3")
    } catch (error) {
      badDateErr = error
    }
    expect(badDateErr).toBeInstanceOf(InvalidAutomationRecurrenceError)
    expect((badDateErr as Error).message).toContain("DTSTART")
  })

  test("BJ-02, BJ-03, BJ-05, BJ-06 & BJ-07: memory redaction, well-formed Unicode, clipped key overwrite guard, and bounded panel search", async () => {
    await using project = await tmpdir({ git: true })
    const dir = project.path
    await Instance.provide({
      directory: dir,
      fn: async () => {
        const projectId = Instance.project.id
        // BJ-02: project notes redact synthetic credential markers in title and content
        const redacted = Memory.writeFile({
          projectId,
          title: "Config token=EXAMPLE_ONLY",
          content: "Color: blue, token=EXAMPLE_ONLY",
          source: "agent",
        })
        expect(redacted.title).toBe("Config token=<redacted>")
        const readBack = Memory.readFileInProject({ fileId: redacted.id, projectId })
        expect(readBack?.content).toBe("Color: blue, token=<redacted>")

        // BJ-03: lone UTF-16 surrogates throw InvalidContentError; valid supplementary characters round-trip
        expect(() =>
          Memory.writeFile({
            projectId,
            title: "Malformed",
            content: "rain\ud800sun",
            source: "agent",
          }),
        ).toThrow(Memory.InvalidContentError)
        const validUnicode = Memory.writeFile({
          projectId,
          title: "Valid supplementary",
          content: "rain𐁳un",
          source: "agent",
        })
        expect(Memory.readFileInProject({ fileId: validUnicode.id, projectId })?.content).toBe("rain𐁳un")

        // BJ-05: MemoryTool rejects a long key that clips onto a different existing canonical key
        const session = await Session.create({ kind: "root", title: "BJ-05 session" })
        const tool = await MemoryTool.init()
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: "",
          agent: "build",
          abort: new AbortController().signal,
          messages: [],
          executionSurface: Tool.executionSurface([MemoryTool.id], []),
          extra: { projectID: projectId },
          metadata() {},
        }
        const firstWrite = await tool.execute(
          {
            action: "write",
            title: "East note",
            content: "east payload",
            key: `${"a".repeat(120)}-east`,
          },
          ctx,
        )
        const firstJson = JSON.parse(firstWrite.output) as { fileId: string; key: string }
        expect(firstJson.key).toBe("a".repeat(120))
        let clipErr: unknown
        try {
          await tool.execute(
            {
              action: "write",
              title: "West note",
              content: "west payload",
              key: `${"a".repeat(120)}-west`,
            },
            ctx,
          )
        } catch (error) {
          clipErr = error
        }
        expect(clipErr).toBeInstanceOf(Memory.InvalidKeyError)

        // BJ-06 & BJ-07: panel memory endpoints bound single huge paragraph and include projectId + timeCreated
        const bigParagraph = `${"x".repeat(22_000)} oversizeMarker ${"y".repeat(22_000)}`
        const bigFile = Memory.writeFile({
          projectId,
          title: "Huge paragraph",
          content: bigParagraph,
          source: "agent",
        })
        const headers = { "x-opencorvus-directory": dir, "content-type": "application/json" }
        const listRes = await req("http://localhost/panel/knowledge/memory", { headers })
        expect(listRes.status).toBe(200)
        const listJson = (await listRes.json()) as Array<{ id: string; projectId: string }>
        expect(listJson.find((f) => f.id === bigFile.id)?.projectId).toBe(projectId)

        const searchRes = await req("http://localhost/panel/knowledge/memory/search", {
          method: "POST",
          headers,
          body: JSON.stringify({ query: "oversizeMarker" }),
        })
        expect(searchRes.status).toBe(200)
        const searchJson = (await searchRes.json()) as Array<{
          fileId: string
          content: string
          timeCreated: number
          textCoverage: string
        }>
        const hit = searchJson.find((item) => item.fileId === bigFile.id)
        expect(hit).toBeDefined()
        expect(hit!.content.length).toBeLessThanOrEqual(1_250)
        expect(hit!.content).toContain("oversizeMarker")
        expect(hit!.textCoverage).toBe("excerpt")
        expect(typeof hit!.timeCreated).toBe("number")
      },
    })
  }, 60_000)

  test("BJ-04, BJ-08, BJ-10, BJ-11, BJ-12, BK-04, BK-07, BK-08 & BK-09: schema, hook, QuickNote, ACP, preview, squad & browser contracts", async () => {
    // BJ-04: reject dual-destination hook (both command and url)
    const dual = DeclarativeHookEntrySchema.safeParse({
      command: "echo hi",
      url: "https://example.com/hook",
    })
    expect(dual.error?.issues).toMatchObject([
      { code: "custom", path: ["url"], message: "hook entry must specify either 'command' or 'url', not both" },
    ])
    expect(resolveDeclarativeHookKind({ command: "echo hi" })).toBe("command")
    expect(resolveDeclarativeHookKind({ url: "https://example.com/hook" })).toBe("http")

    // BJ-08: QuickNote rejects embedded NUL byte
    const invalidNote = QuickNoteContent.safeParse("before\u0000after")
    expect(invalidNote.error?.issues).toMatchObject([
      { code: "custom", path: [], message: "Content must not contain NUL bytes" },
    ])
    const fullNote = "a".repeat(2_000)
    expect(QuickNoteContent.parse(fullNote)).toBe(fullNote)

    // BJ-10: table dataType schema documents presentation hint while accepting mixed/null scalars
    const parsedTable = InteractiveArtifactTable.safeParse({
      schemaVersion: "1",
      title: "Metrics",
      renderer: "table@1",
      columns: [
        { id: "units", label: "Units", dataType: "number" },
        { id: "ok", label: "OK", dataType: "boolean" },
      ],
      rows: [{ units: "blue", ok: null }],
    })
    expect(parsedTable.success).toBe(true)
    expect(InteractiveArtifactTable.shape.columns.element.shape.dataType.description).toContain("Presentation")

    // BJ-12: ACP tool kind maps websearch -> search
    expect(toToolKind("websearch")).toBe("search")
    expect(toToolKind("external_code_search")).toBe("search")

    // BK-04: transport-protocol and plugin agree on NFC, NFD, and leading-space artifact paths
    const baseRef = {
      snapshot: {
        schema_version: 2 as const,
        project_id: "prj_1",
        task_id: "tsk_1",
        snapshot_id: "550e8400-e29b-41d4-a716-446655440000",
        manifest_sha256: "a".repeat(64),
      },
      tree: "outputs",
      media_type: "text/plain",
      bytes: 4,
      sha256: "b".repeat(64),
    }
    for (const [candidate, expected] of [
      ["caf\u00e9.txt", true],
      ["cafe\u0301.txt", false],
      [" report.txt", false],
    ] as const) {
      expect(ArtifactSpaceTaskResourceRef.safeParse({ ...baseRef, path: candidate }).success).toBe(expected)
      expect(TaskArtifactRefSchema.safeParse({ ...baseRef, path: candidate }).success).toBe(expected)
    }

    // BK-09: preview URL destination grammar rejects port 0 identically in transport-protocol and browser-preview
    expect(isHttpBrowserPreviewUrl("http://localhost:0/")).toBe(false)
    expect(canonicalBrowserPreviewUrl("http://localhost:0/")).toBeUndefined()
    expect(isHttpBrowserPreviewUrl("http://127.0.0.1:18335/")).toBe(true)
    expect(canonicalBrowserPreviewUrl("http://127.0.0.1:18335/")).toBe("http://127.0.0.1:18335/")

    // BK-08: /browser/sessions rejects unrecognized query keys strictly
    const browserRes = await req("http://localhost/browser/sessions?sessionID=bk&extra=1")
    expect(browserRes.status).toBe(400)

    // BK-07 & BJ-11: OpenAPI + squad route validation
    await using project = await tmpdir({ git: true })
    const headers = { "x-opencorvus-directory": project.path, "content-type": "application/json" }
    const badExport = await req("http://localhost/expert-squad/export", {
      method: "POST",
      headers,
      body: JSON.stringify({ id: "BK Squad", installationScope: "project" }),
    })
    expect(badExport.status).toBe(400)
    const badExportJson = (await badExport.json()) as { error?: Array<{ code?: string }> }
    expect(badExportJson.error?.some((e) => e.code === "invalid_format")).toBe(true)

    const docRes = await req("http://localhost/doc")
    expect(docRes.status).toBe(200)
    const doc = (await docRes.json()) as {
      paths: Record<string, { get?: { parameters?: Array<{ name: string; in: string }> } }>
    }
    for (const attPath of ["/attachment/{projectID}/{name}", "/attachment/{projectID}/{name}/reference"]) {
      const params = doc.paths[attPath]?.get?.parameters ?? []
      expect(params.some((p) => p.name === "directory" && p.in === "query")).toBe(true)
      expect(params.some((p) => p.name === "x-opencorvus-directory" && p.in === "header")).toBe(true)
    }
  }, 60_000)

  test("BK-01 & BK-06: workspace-owned worktree reports removable:false and unborn Git repo explains missing HEAD commit", async () => {
    // BK-06: unborn repo initialized with initGit explains HEAD is unborn
    await using unborn = await tmpdir({ git: false })
    const initRes = await req("http://localhost/project/current/init-git", {
      method: "POST",
      headers: { "x-opencorvus-directory": unborn.path, "content-type": "application/json" },
      body: "{}",
    })
    expect(initRes.status).toBe(200)
    await Instance.provide({
      directory: unborn.path,
      fn: async () => {
        let caught: unknown
        try {
          await Worktree.create({ name: "first" })
        } catch (error) {
          caught = error
        }
        expect(CreateFailedError.isInstance(caught)).toBe(true)
        expect((caught as Error).message).toContain("HEAD is currently unborn")
      },
    })

    // BK-01: present workspace-owned worktree reports removable: false
    await using seeded = await tmpdir({ git: true })
    await Instance.provideProjectIdentity({
      directory: seeded.path,
      fn: async () => {
        const projectID = Instance.project.id
        const created = await Workspace.create({ projectID })
        const list = await Worktree.listProjectWorktrees()
        const owned = list.find(
          (item) => item.directory && path.resolve(item.directory) === path.resolve(created.config.directory),
        )
        expect(owned).toBeDefined()
        expect(owned!.status).toBe("managed")
        expect(owned!.removable).toBe(false)
        await Workspace.remove({ projectID, id: created.id })
      },
    })
  }, 60_000)

  test("BK-02, BK-03, BK-05, BK-10 & BK-11: root replace-plan, BOM LSP parity, >500 error totals, Windows relative paths, and unavailable server status", async () => {
    await using project = await tmpdir({ git: true })
    const dir = project.path
    const headers = { "x-opencorvus-directory": dir, "content-type": "application/json" }

    // BK-02: explicit path="." in /find and /file/replace-plan both succeed
    await fs.writeFile(path.join(dir, "lf.txt"), "turnip\n", "utf8")
    const findRes = await req("http://localhost/find?pattern=turnip&fixedStrings=true&caseSensitive=true&path=.", {
      headers,
    })
    expect(findRes.status).toBe(200)
    const planRes = await req("http://localhost/file/replace-plan", {
      method: "POST",
      headers,
      body: JSON.stringify({
        scope: "matches",
        pattern: "turnip",
        regex: false,
        caseSensitive: true,
        replacement: "radish",
        path: ".",
        targets: [
          {
            path: "lf.txt",
            excludedLines: [],
            matches: [{ lineNumber: 1, startByte: 0, endByte: 6, text: "turnip" }],
          },
        ],
      }),
    })
    expect(planRes.status).toBe(200)
    const planJson = (await planRes.json()) as { totalReplacements: number }
    expect(planJson.totalReplacements).toBe(1)

    // BK-03: UTF-8 BOM file produces identical diagnostics, hover, and definition on disk vs content buffer
    const bomText = '\uFEFFexport const marked: number = "x";\r\nmarked;\r\n'
    await fs.writeFile(path.join(dir, "marked.ts"), Buffer.from(bomText, "utf8"))
    const contentRes = await req("http://localhost/file/content?path=marked.ts", { headers })
    expect(contentRes.status).toBe(200)
    const contentJson = (await contentRes.json()) as { content: string }
    expect(contentJson.content.charCodeAt(0)).toBe(0xfeff)

    const diskDiag = (await (
      await req("http://localhost/lsp/diagnostics", {
        method: "POST",
        headers,
        body: JSON.stringify({ path: "marked.ts" }),
      })
    ).json()) as { status: string; diagnostics: Array<{ line: number; character: number; endCharacter: number }> }
    const bufDiag = (await (
      await req("http://localhost/lsp/diagnostics", {
        method: "POST",
        headers,
        body: JSON.stringify({ path: "marked.ts", content: contentJson.content }),
      })
    ).json()) as { status: string; diagnostics: Array<{ line: number; character: number; endCharacter: number }> }
    expect(diskDiag.status).toBe("ok")
    expect(diskDiag.diagnostics[0]).toMatchObject({ line: 1, character: 15, endCharacter: 21 })
    expect(bufDiag.diagnostics[0]).toMatchObject({ line: 1, character: 15, endCharacter: 21 })

    // BK-05: 501 errors report accurate totalErrors=501 and truncated=true even with limit=1
    const manyLines = Array.from({ length: 501 }, (_, i) => `export const e${i}: number = "x";`).join("\n") + "\n"
    await fs.writeFile(path.join(dir, "many.ts"), manyLines, "utf8")
    const probRes = await req("http://localhost/lsp/problems", {
      method: "POST",
      headers,
      body: JSON.stringify({ paths: ["many.ts"], limit: 1 }),
    })
    expect(probRes.status).toBe(200)
    const probJson = (await probRes.json()) as {
      totalErrors: number
      truncated: boolean
      files: Array<{ path: string; errors: number; diagnostics: unknown[] }>
    }
    expect(probJson.totalErrors).toBe(501)
    expect(probJson.truncated).toBe(true)
    expect(probJson.files[0]!.errors).toBe(501)
    expect(probJson.files[0]!.diagnostics).toHaveLength(1)

    // BK-10: Windows backslash and leading ./ relative paths normalize to canonical slash path
    await fs.mkdir(path.join(dir, "folder"), { recursive: true })
    await fs.writeFile(path.join(dir, "folder", "sub.ts"), 'export const broken: number = "z";\n', "utf8")
    for (const spelling of ["folder\\sub.ts", "./folder/sub.ts"]) {
      const diagRes = await req("http://localhost/lsp/diagnostics", {
        method: "POST",
        headers,
        body: JSON.stringify({ path: spelling }),
      })
      expect(diagRes.status).toBe(200)
      const diagJson = (await diagRes.json()) as { file: string; status: string; diagnostics: Array<{ code: number }> }
      expect(diagJson.file).toBe("folder/sub.ts")
      expect(diagJson.status).toBe("ok")
      expect(diagJson.diagnostics[0]?.code).toBe(2322)
    }

    // BK-11: single-file diagnostics on an unconfigured extension reports status="unavailable",
    // while workspaceProblems distinguishes inapplicable files from a declared server whose binary is missing.
    await fs.writeFile(path.join(dir, "sample.unknown_r15"), "def broken(:\n  pass\n", "utf8")
    const unavailDiag = (await (
      await req("http://localhost/lsp/diagnostics", {
        method: "POST",
        headers,
        body: JSON.stringify({ path: "sample.unknown_r15" }),
      })
    ).json()) as { status: string; diagnostics: unknown[] }
    expect(unavailDiag.status).toBe("unavailable")
    expect(unavailDiag.diagnostics).toEqual([])

    const unconfiguredProb = (await (
      await req("http://localhost/lsp/problems", {
        method: "POST",
        headers,
        body: JSON.stringify({ paths: ["sample.unknown_r15"] }),
      })
    ).json()) as {
      totalErrors: number
      incomplete: boolean
      skippedFiles: Array<{ path: string; reason: string }>
    }
    expect(unconfiguredProb.incomplete).toBe(false)
    expect(unconfiguredProb.skippedFiles).toEqual([])

    const { LspManager } = await import("@/lsp/manager")
    const unavailProb = await LspManager.workspaceProblems({
      workspaceRoot: dir,
      paths: ["sample.unknown_r15"],
      config: {
        enabled: true,
        servers: {
          "missing-r15": {
            command: ["nonexistent-lsp-binary-round15"],
            extensions: [".unknown_r15"],
          },
        },
      },
    })
    expect(unavailProb.incomplete).toBe(true)
    expect(unavailProb.skippedFiles).toEqual([{ path: "sample.unknown_r15", reason: "unavailable" }])
  }, 60_000)
})
