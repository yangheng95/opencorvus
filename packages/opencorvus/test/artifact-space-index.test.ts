import { afterEach, expect, spyOn, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { createHash } from "node:crypto"
import { ArtifactSpace } from "../src/artifact-space"
import { interactiveSpaceEntryID, sessionFileSpaceEntryID } from "../src/artifact-space/classify"
import { GlobalBus } from "../src/bus/global"
import { rightSidebarConversationMetadata } from "../src/chat/identity"
import { insertEngineArtifact, patchEngineArtifact } from "../src/engine/artifact"
import {
  deriveEngineArtifactCatalogMetadata,
  engineArtifactCatalogMetadataSHA256,
  serializeEngineArtifactPayload,
} from "../src/engine/artifact-catalog-metadata"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { Identifier } from "../src/id/id"
import {
  insertInteractiveArtifactInTransaction,
  interactivePublicationID,
  prepareInteractiveArtifactRecord,
  publishInteractiveArtifact,
} from "../src/interactive-artifact/persist"
import type { InteractiveArtifactPayload } from "../src/interactive-artifact/schema"
import { createMissionDraft } from "../src/mission/session"
import { Instance } from "../src/project/instance"
import { ProtocolEventTable } from "../src/protocol/protocol.sql"
import { Session } from "../src/session"
import { savedReceipt } from "../src/session/read-receipt"
import { AttachmentStore } from "../src/storage/attachment-store"
import { Database, NotFoundError, sql } from "../src/storage/db"
import { inspectDatabaseHealth, repairDatabase } from "../src/storage/db-doctor"
import { updateTaskTitle } from "../src/task-api/metadata"
import { SCHEMA_DDL } from "../src/storage/ddl"
import { reconcileDerivedIndexesInTransaction } from "../src/storage/derived-index"
import { DATABASE_MIGRATIONS } from "../src/storage/migrations"
import { DATABASE_APPLICATION_ID, migrateSchema } from "../src/storage/schema-migration"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAK0lEQVR4nO3NQQkAAAgEMGOZ90pZxxQ+hMH+q86cKoFAIBAIBAKBQJAnwQI3XMRbDMx7WQAAAABJRU5ErkJggg==",
  "base64",
)

async function createAssistantTurn(directory: string, input: { title: string; experience?: "chat" | "work"; copied?: boolean }) {
  return Instance.provide({
    directory,
    fn: async () => {
      const session = await Session.create({
        kind: "assistant",
        title: input.title,
        metadata: rightSidebarConversationMetadata(input.experience ?? "chat"),
      })
      const user = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "user",
        author: "user",
        agent: "test-agent",
        time: { created: Date.now() },
        model: { providerID: "test", modelID: "test" },
      })
      const assistant = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: session.id,
        role: "assistant",
        author: "test-agent",
        time: { created: Date.now(), completed: Date.now() + 1 },
        parentID: user.id,
        modelID: "test",
        providerID: "test",
        mode: "test",
        agent: "test-agent",
        path: { cwd: directory, root: directory },
        cost: 0,
        tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        ...(input.copied ? { copySources: [] } : {}),
      } as never)
      return { projectID: Instance.project.id, session, user, assistant }
    },
  })
}

test("Artifact Space indexes named and canonical links to delivered snapshots on completion and rebuild", async () => {
  await using project = await memoryProject("space-reply-snapshots")
  const turn = await createAssistantTurn(project.path, { title: "Transfer" })
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const sessionID = turn.session.id
      const { orderKey: _order, ...base } = turn.assistant
      const open = async () => {
        const step = await Session.updateMessage({
          ...base, id: Identifier.ascending("message"), time: { created: Date.now() },
        })
        if (step.role !== "assistant") throw new Error("Expected an assistant step")
        return step
      }
      const snapshot = async (filename: string) => {
        const source = await AttachmentStore.write(turn.projectID, Buffer.from(filename), "text/csv", filename)
        const receipt = savedReceipt(source, undefined, true)
        const step = await open()
        const id = Identifier.ascending("part")
        const part = { type: "tool" as const, tool: "read", messageID: step.id, sessionID, id, callID: id }
        const input = { filePath: filename, asAttachment: true }
        const start = Date.now()
        await Session.updatePart({ ...part, state: { status: "running", input, time: { start } } })
        await Session.updatePart({ ...part, state: {
          status: "completed", input, title: filename, output: receipt.output,
          metadata: receipt.facts, time: { start, end: Date.now() },
        } })
        await Session.updateMessage({ ...step, finish: "tool-calls", time: { ...step.time, completed: Date.now() } })
        return receipt.facts
      }
      const first = await snapshot("Transfer 青.csv")
      const second = await snapshot("Transfer 黄.csv")
      const example = await snapshot("Transfer sample.csv")
      const reply = await open()
      const text = [
        `[青](${first.source.url}) [青](${first.downloadUrl})`,
        "[黄][handover]", "", `[handover]: ${second.downloadUrl}`, "",
        `\`[示例](${example.source.url})\``,
      ].join("\n")
      await Session.updatePart({ id: Identifier.ascending("part"), messageID: reply.id, sessionID, type: "text", text })
      await Session.updateMessage({ ...reply, finish: "stop", time: { ...reply.time, completed: Date.now() } })
      const deliveries = () => ArtifactSpace.list({ search: "Transfer" }).items.map(entry => ({
        messageID: entry.messageID, kind: entry.sourceKind, name: entry.title, bytes: entry.byteSize,
      })).sort((a, b) => a.name.localeCompare(b.name))
      const expected = [first.source, second.source].map(file => ({
        messageID: reply.id, kind: "session_file", name: file.filename!, bytes: file.size,
      })).sort((a, b) => a.name.localeCompare(b.name))
      expect(deliveries()).toEqual(expected)
      const sqlite = (Database.Client() as unknown as { $client: SQLite }).$client
      Database.immediateTransaction(() => {
        reconcileDerivedIndexesInTransaction(sqlite, { forceNames: new Set(["artifact_space_fts"]) })
      })
      expect(deliveries()).toEqual(expected)
    },
  })
}, 30_000)

test("Artifact Space keeps localized owner collisions searchable across pages and detail", async () => {
  await using project = await memoryProject("space-localized-owners")
  const publishCopy = async (title: string, suffix: string) => {
    const { session, assistant } = await createAssistantTurn(project.path, { title, experience: "work", copied: true })
    return Instance.provide({
      directory: project.path,
      fn: async () => {
        const record = await prepareInteractiveArtifactRecord({
          id: Identifier.ascending("artifact").slice(0, -8) + suffix,
          sessionID: session.id,
          messageID: assistant.id,
          payload: { schemaVersion: "1", renderer: "document@1", title: "Dispatch report", markdown: "# Counts" },
        })
        Database.immediateTransaction((db) => insertInteractiveArtifactInTransaction(db, record))
        return interactiveSpaceEntryID(session.id, record.id)
      },
    })
  }
  const first = await publishCopy("Depot (fork #1)", "A1B2C3D4")
  const second = await publishCopy("Depot（分支 #1）", "E5F6C3D4")
  const scope = { directory: project.path, includeForkCopies: true, limit: 1 }
  const page = ArtifactSpace.list(scope)
  const next = ArtifactSpace.list({ ...scope, cursor: page.nextCursor! })
  expect([...page.items, ...next.items].map((item) => item.disambiguator).sort()).toEqual(["(#A1B2C3D4)", "(#E5F6C3D4)"])
  expect(ArtifactSpace.get(first, { directory: project.path })).toMatchObject({
    ownerTitle: "Depot (fork #1)",
    disambiguator: "(#A1B2C3D4)",
  })
  expect(ArtifactSpace.list({ ...scope, search: "(#A1B2C3D4)" }).items.map((item) => item.id)).toEqual([first])
  expect(ArtifactSpace.list({ ...scope, search: "Dispatch (#e5f6c3d4)" }).items).toMatchObject([
    { id: second, ownerTitle: "Depot（分支 #1）", disambiguator: "(#E5F6C3D4)" },
  ])

  const side = await publishCopy("Side chat · Depot", "P4Q7S1T3")
  const named = await publishCopy("侧聊 · Depot", "N8H2W5M9")
  expect(ArtifactSpace.get(side).disambiguator).toBe("(#S1T3)")
  expect(ArtifactSpace.list({ ...scope, search: "(#W5M9)" }).items).toMatchObject([
    { id: named, ownerTitle: "侧聊 · Depot", disambiguator: "(#W5M9)" },
  ])
})

test("Artifact Space aggregates multi-project interactive artifacts, facets, search, pins, and cursor pagination", async () => {
  await using first = await memoryProject("space-alpha")
  await using second = await memoryProject("space-beta")

  const turnA = await createAssistantTurn(first.path, { title: "Q4 经营复盘", experience: "work" })
  const turnB = await createAssistantTurn(second.path, { title: "API Refactor", experience: "chat" })

  const doc = await Instance.provide({
    directory: first.path,
    fn: () =>
      publishInteractiveArtifact({
        sessionID: turnA.session.id,
        messageID: turnA.assistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "document@1",
          title: "Q4 季度经营报告",
          markdown: "# 季度经营总结\n收入同比增长 32%。",
        },
      }),
  })
  const chart = await Instance.provide({
    directory: first.path,
    fn: () =>
      publishInteractiveArtifact({
        sessionID: turnA.session.id,
        messageID: turnA.assistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "chart@1",
          title: "Revenue Breakdown Chart",
          spec: { mark: "bar", encoding: { x: { field: "q" }, y: { field: "v" } } },
          data: [{ q: "Q4", v: 120 }],
        },
      }),
  })
  const code = await Instance.provide({
    directory: second.path,
    fn: () =>
      publishInteractiveArtifact({
        sessionID: turnB.session.id,
        messageID: turnB.assistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "code@1",
          title: "Router Implementation",
          language: "typescript",
          filename: "space.ts",
          source: "export const ok = true\n",
          editable: false,
        },
      }),
  })

  const all = ArtifactSpace.list()
  expect(all.items).toHaveLength(3)
  expect(all.facets.total).toBe(3)
  expect(all.facets.byCategory.document).toBe(1)
  expect(all.facets.byCategory.chart_dashboard).toBe(1)
  expect(all.facets.byCategory.code_diff).toBe(1)
  expect(all.facets.projects).toHaveLength(2)

  // Scoped by directory returns only that project's artifacts.
  const firstOnly = ArtifactSpace.list({ directory: first.path })
  expect(firstOnly.items.map((item) => item.title).sort()).toEqual(["Q4 季度经营报告", "Revenue Breakdown Chart"])
  expect(firstOnly.items.every((item) => item.ownerKind === "work")).toBe(true)

  // Bilingual FTS5 search matches Chinese & English titles/content.
  const zhSearch = ArtifactSpace.list({ search: "季度经营" })
  expect(zhSearch.items.map((item) => item.id)).toEqual([interactiveSpaceEntryID(turnA.session.id, doc.id)])

  const enSearch = ArtifactSpace.list({ search: "Revenue" })
  expect(enSearch.items.map((item) => item.id)).toEqual([interactiveSpaceEntryID(turnA.session.id, chart.id)])

  // Pin promotes item to the top and persists across cursor pages.
  const codeEntryID = interactiveSpaceEntryID(turnB.session.id, code.id)
  const pinResult = ArtifactSpace.setPin({
    entryID: codeEntryID,
    projectID: turnB.projectID,
    directory: second.path,
    pinned: true,
  })
  expect(pinResult.pinned).toBe(true)

  const scoped = ArtifactSpace.list({ category: "code_diff", pinnedOnly: true })
  expect(scoped.items.map(item => item.id)).toEqual([codeEntryID])
  expect(scoped.facets).toMatchObject({
    total: 1, pinned: 1, projects: [{ projectID: turnB.projectID, count: 1 }],
    byCategory: { code_diff: 1, document: 0, chart_dashboard: 0 },
  })
  expect(enSearch.items[0]).toMatchObject({ subtitle: null, subtitleMetrics: [{ kind: "rows", count: 1 }] })
  const page1 = ArtifactSpace.list({ limit: 2 })
  expect(page1.items).toHaveLength(2)
  expect(page1.items[0]!.id).toBe(codeEntryID)
  expect(page1.items[0]!.pinned).toBe(true)
  expect(page1.nextCursor).toMatchObject({ id: page1.items.at(-1)!.id, time: page1.items.at(-1)!.timeCreated })

  const page2 = ArtifactSpace.list({ limit: 2, cursor: page1.nextCursor! })
  expect(page2.items).toHaveLength(1)
  expect(page2.nextCursor).toBeNull()
  const combinedIDs = [...page1.items, ...page2.items].map((item) => item.id)
  expect(new Set(combinedIDs).size).toBe(3)
})

test("work_artifact_deliver merges preview, editable PPTX download, and cover into one Space entry while screenshots separate cleanly", async () => {
  await using project = await memoryProject("space-work-office")
  const turn = await createAssistantTurn(project.path, { title: "Board Deck", experience: "work" })

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const slide1 = await AttachmentStore.write(turn.projectID, TINY_PNG, "image/png", "slide-1.png")
      const pptx = await AttachmentStore.write(
        turn.projectID,
        Buffer.from("PK\x03\x04mock-pptx"),
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "Board-Deck.pptx",
      )
      const receipt = await AttachmentStore.write(
        turn.projectID,
        Buffer.from('{"ok":true}'),
        "application/vnd.opencorvus.work-artifact-validation-receipt+json",
        "validation-receipt.json",
      )
      const screenshot = await AttachmentStore.write(turn.projectID, TINY_PNG, "image/png", "browser-capture.png")

      const payload: InteractiveArtifactPayload = {
        schemaVersion: "1",
        renderer: "presentation@1",
        title: "2026 Board Deck",
        aspectRatio: "16:9",
        slides: [
          {
            id: "slide-1",
            title: "Executive Summary",
            markdown: "Growth highlights",
            image: { sha: slide1.sha, url: slide1.url, mime: slide1.mime, size: slide1.size, filename: slide1.filename },
            imageAlt: "Executive Summary",
          },
        ],
      }
      const record = await prepareInteractiveArtifactRecord({
        id: Identifier.ascending("artifact"),
        sessionID: turn.session.id,
        messageID: turn.assistant.id,
        payload,
      })

      Database.immediateTransaction((db) => {
        insertInteractiveArtifactInTransaction(db, record, {
          toolName: "work_artifact_deliver",
          toolAttachments: [
            { url: pptx.url, mime: pptx.mime, filename: pptx.filename, byteSize: pptx.size, sourceSha: pptx.sha },
            { url: receipt.url, mime: receipt.mime, filename: receipt.filename, size: receipt.size },
            { url: slide1.url, mime: slide1.mime, filename: slide1.filename, size: slide1.size },
          ],
        })
        ArtifactSpace.syncToolOutcomeAttachmentsInTransaction(db, {
          sessionID: turn.session.id,
          messageID: turn.assistant.id,
          toolPartID: Identifier.ascending("part"),
          toolName: "work_artifact_deliver",
          attachments: [
            { url: pptx.url, mime: pptx.mime, filename: pptx.filename, byteSize: pptx.size, sourceSha: pptx.sha },
            { url: receipt.url, mime: receipt.mime, filename: receipt.filename, size: receipt.size },
            { url: slide1.url, mime: slide1.mime, filename: slide1.filename, size: slide1.size },
          ],
          timeCreated: Date.now(),
        })
        ArtifactSpace.syncToolOutcomeAttachmentsInTransaction(db, {
          sessionID: turn.session.id,
          messageID: turn.assistant.id,
          toolPartID: Identifier.ascending("part"),
          toolName: "browser_screenshot",
          attachments: [{ url: screenshot.url, mime: screenshot.mime, filename: screenshot.filename, size: screenshot.size }],
          timeCreated: Date.now(),
        })
      })
    },
  })

  const deliverables = ArtifactSpace.list()
  expect(deliverables.items).toHaveLength(1)
  const deck = deliverables.items[0]!
  expect(deck.sourceKind).toBe("work_office")
  expect(deck.category).toBe("presentation")
  expect(deck.coverUrl).toMatch(/^\/attachment\//)
  expect(deck.sourceDownload?.kind).toBe("attachment")
  if (deck.sourceDownload?.kind === "attachment") {
    expect(deck.sourceDownload.filename).toBe("Board-Deck.pptx")
  }
  expect(deliverables.facets.screenshots).toBe(1)

  const shots = ArtifactSpace.list({ category: "screenshot" })
  expect(shots.items).toHaveLength(1)
  expect(shots.items[0]!.title).toBe("browser-capture.png")
})

test("Task deliverables, fork copy filtering, archive visibility, and deterministic FTS rebuild preserve pins", async () => {
  await using project = await memoryProject("space-task-rebuild")
  const liveTurn = await createAssistantTurn(project.path, { title: "Primary Chat" })
  const forkTurn = await createAssistantTurn(project.path, { title: "Forked Chat", copied: true })

  const liveDoc = await Instance.provide({
    directory: project.path,
    fn: () =>
      publishInteractiveArtifact({
        sessionID: liveTurn.session.id,
        messageID: liveTurn.assistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "document@1",
          title: "Architecture Spec",
          markdown: "# Spec",
        },
      }),
  })
  await Instance.provide({
    directory: project.path,
    fn: () =>
      publishInteractiveArtifact({
        sessionID: forkTurn.session.id,
        messageID: forkTurn.assistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "document@1",
          title: "Architecture Spec",
          markdown: "# Spec",
        },
      }),
  })

  const taskID = Identifier.ascending("task")
  const sha = createHash("sha256").update("csv-bytes").digest("hex")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      Database.immediateTransaction((db) => {
        db.insert(EngineTaskTable)
          .values({
            id: taskID,
            project_id: liveTurn.projectID,
            session_id: null,
            source: "api",
            product_pillar: "work",
            title: "Financial Audit Task",
            request: "Produce audit ledger",
            time_created: Date.now(),
          })
          .run()
        insertEngineArtifact(db, {
          taskID,
          kind: "expert_output",
          label: "Audit Deliverable",
          payload: {
            schema_version: 1,
            artifact_type: "finance/audit-ledger",
            producer: { owner_kind: "core", component_id: "test-auditor", operation_id: "op_audit_1" },
            payload: { summary: "Audit ledger ready" },
            source_artifact_locators: [],
            observed_artifact_locators: [],
            resources: [
              {
                snapshot: {
                  schema_version: 2,
                  project_id: liveTurn.projectID,
                  task_id: taskID,
                  snapshot_id: "11111111-1111-4111-8111-111111111111",
                  manifest_sha256: sha,
                },
                tree: "deliverables",
                path: "reports/audit-ledger.csv",
                media_type: "text/csv",
                bytes: 512,
                sha256: sha,
              },
            ],
          },
        })
      })
    },
  })

  // Default excludes fork copies; includes live doc + task CSV deliverable.
  const active = ArtifactSpace.list()
  expect(active.items).toHaveLength(2)
  const taskItem = active.items.find((item) => item.sourceKind === "task_resource")!
  expect(taskItem.category).toBe("spreadsheet")
  expect(taskItem.title).toBe("audit-ledger.csv")
  expect(taskItem.ownerKind).toBe("task")
  expect(taskItem.ownerTitle).toBe("Financial Audit Task")

  // Including fork copies reveals the forked copy explicitly.
  const withForks = ArtifactSpace.list({ includeForkCopies: true })
  expect(withForks.items).toHaveLength(3)
  expect(withForks.items.filter((item) => item.isForkCopy)).toHaveLength(1)

  // Damage search only. Entry deletion permanently retires the matching pin.
  const liveEntryID = interactiveSpaceEntryID(liveTurn.session.id, liveDoc.id)
  ArtifactSpace.setPin({
    entryID: liveEntryID,
    projectID: liveTurn.projectID,
    directory: project.path,
    pinned: true,
  })

  Database.immediateTransaction((db) => {
    db.run(sql`DELETE FROM artifact_space_fts`)
  })
  expect(ArtifactSpace.get(liveEntryID)).toMatchObject({ pinned: true, id: liveEntryID })

  const sqlite = (Database.Client() as unknown as { $client: SQLite }).$client
  Database.immediateTransaction(() => {
    reconcileDerivedIndexesInTransaction(sqlite, { forceNames: new Set(["artifact_space_fts"]) })
  })

  const rebuilt = ArtifactSpace.list({ search: "Architecture" })
  expect(rebuilt.items).toHaveLength(1)
  expect(rebuilt.items[0]!.id).toBe(liveEntryID)
  expect(rebuilt.items[0]!.pinned).toBe(true)

  const rebuiltAll = ArtifactSpace.list()
  expect(rebuiltAll.items).toHaveLength(2)
})

test("Soft-deleted tasks/sessions, engine artifact patching, rename search, archive toggle, and scoped pin facets remain consistent", async () => {
  await using first = await memoryProject("space-deep-lifecycle")
  await using second = await memoryProject("space-deep-other")

  const turn = await createAssistantTurn(first.path, { title: "Initial Thread", experience: "work" })
  const doc = await Instance.provide({
    directory: first.path,
    fn: () =>
      publishInteractiveArtifact({
        sessionID: turn.session.id,
        messageID: turn.assistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "document@1",
          title: "C++ 2026-12-26 Risk/Audit (v1) 100%",
          markdown: "# Risk Report\nCovers `src/routes/space.ts` and `foo_bar\\baz`.",
        },
      }),
  })
  const docEntryID = interactiveSpaceEntryID(turn.session.id, doc.id)

  // Live session rename updates ownerTitle and is immediately searchable even before FTS rebuild.
  await Instance.provide({
    directory: first.path,
    fn: () => Session.setTitle({ sessionID: turn.session.id, title: "Renamed Board Governance" }),
  })
  const renamedSearch = ArtifactSpace.list({ search: "Governance" })
  expect(renamedSearch.items.map((item) => item.id)).toEqual([docEntryID])
  expect(renamedSearch.items[0]!.ownerTitle).toBe("Renamed Board Governance")

  // FTS5 punctuation / operator / quote edge cases never throw syntax errors.
  for (const query of [
    "src/routes/space.ts",
    "C++",
    "2026-12-26",
    '"unclosed quote',
    "foo:bar (test)",
    "AND OR NOT",
    "100%",
    "foo_bar\\baz",
  ]) {
    const res = ArtifactSpace.list({ search: query })
    expect(Array.isArray(res.items)).toBe(true)
  }
  expect(ArtifactSpace.list({ search: "100%" }).items.map((item) => item.id)).toEqual([docEntryID])
  expect(ArtifactSpace.list({ search: "2026-12-26" }).items.map((item) => item.id)).toEqual([docEntryID])

  const archived = await Instance.provide({
    directory: first.path,
    fn: () => Session.setArchived({ sessionID: turn.session.id, time: Date.now() }),
  })
  const archivedList = ArtifactSpace.list({ includeArchived: true })
  expect(archivedList.items.map((item) => item.id)).toEqual([docEntryID])
  expect(archivedList.items[0]!.archived).toBe(archived.time.archived!)

  await Instance.provide({
    directory: first.path,
    fn: () => Session.setArchived({ sessionID: turn.session.id, time: null }),
  })
  expect(ArtifactSpace.list().items.map((item) => item.id)).toEqual([docEntryID])

  const otherTurn = await createAssistantTurn(second.path, { title: "Other Project" })
  expect(ArtifactSpace.list({ projectID: turn.projectID, directory: first.path }).items.map(item => item.id)).toEqual([docEntryID])

  // Pinning a screenshot scopes facets.pinned and facets.projects accurately between deliverables and screenshots.
  const shotRef = await Instance.provide({
    directory: second.path,
    fn: () => AttachmentStore.write(otherTurn.projectID, TINY_PNG, "image/png", "only-shot.png"),
  })
  Database.immediateTransaction((db) => {
    ArtifactSpace.syncToolOutcomeAttachmentsInTransaction(db, {
      sessionID: otherTurn.session.id,
      messageID: otherTurn.assistant.id,
      toolPartID: Identifier.ascending("part"),
      toolName: "browser_screenshot",
      attachments: [{ url: shotRef.url, mime: shotRef.mime, filename: shotRef.filename, size: shotRef.size }],
      timeCreated: Date.now(),
    })
  })
  const shotItem = ArtifactSpace.list({ category: "screenshot" }).items[0]!
  expect(shotItem.locator).toMatchObject({ kind: "session_file", sha: shotRef.sha, bytes: shotRef.size })
  ArtifactSpace.setPin({
    entryID: shotItem.id,
    projectID: otherTurn.projectID,
    directory: second.path,
    pinned: true,
  })
  const defaultGallery = ArtifactSpace.list()
  expect(defaultGallery.facets.pinned).toBe(0)
  expect(defaultGallery.facets.screenshots).toBe(1)
  expect(defaultGallery.facets.projects.map((p) => p.projectID)).toEqual([turn.projectID])

  const shotGallery = ArtifactSpace.list({ category: "screenshot" })
  expect(shotGallery.facets.pinned).toBe(1)
  expect(shotGallery.facets.projects.map((p) => p.projectID)).toEqual([otherTurn.projectID])

  // Engine artifact patch replaces resources cleanly, and task.deleted hides & prunes task resources.
  const taskID = Identifier.ascending("task")
  const sha1 = createHash("sha256").update("v1-csv").digest("hex")
  const sha2 = createHash("sha256").update("v2-csv").digest("hex")
  let artifactID = ""
  Database.immediateTransaction((db) => {
    db.insert(EngineTaskTable)
      .values({
        id: taskID,
        project_id: turn.projectID,
        session_id: null,
        source: "api",
        product_pillar: "work",
        title: "Patchable Task",
        request: "Generate CSV",
        time_created: Date.now(),
      })
      .run()
    artifactID = insertEngineArtifact(db, {
      taskID,
      kind: "expert_output",
      label: "Export v1",
      payload: {
        schema_version: 1,
        artifact_type: "finance/export",
        producer: { owner_kind: "core", component_id: "worker", operation_id: "op_v1" },
        payload: { v: 1 },
        source_artifact_locators: [],
        observed_artifact_locators: [],
        resources: [
          {
            snapshot: {
              schema_version: 2,
              project_id: turn.projectID,
              task_id: taskID,
              snapshot_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              manifest_sha256: sha1,
            },
            tree: "deliverables",
            path: "out/report-v1.csv",
            media_type: "text/csv",
            bytes: 128,
            sha256: sha1,
          },
        ],
      },
    })
  })
  const [firstResource] = ArtifactSpace.list({ ownerKind: "task" }).items
  expect(firstResource!.title).toBe("report-v1.csv")
  ArtifactSpace.setPin({ entryID: firstResource!.id, projectID: turn.projectID, directory: first.path, pinned: true })

  Database.immediateTransaction((db) => {
    patchEngineArtifact(db, {
      id: artifactID,
      label: "Export v2",
      payload: {
        schema_version: 1,
        artifact_type: "finance/export",
        producer: { owner_kind: "core", component_id: "worker", operation_id: "op_v2" },
        payload: { v: 2 },
        source_artifact_locators: [],
        observed_artifact_locators: [],
        resources: [
          {
            snapshot: {
              schema_version: 2,
              project_id: turn.projectID,
              task_id: taskID,
              snapshot_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              manifest_sha256: sha2,
            },
            tree: "deliverables",
            path: "out/report-v2.csv",
            media_type: "text/csv",
            bytes: 256,
            sha256: sha2,
          },
        ],
      },
    })
  })
  const patchedTaskItems = ArtifactSpace.list({ ownerKind: "task" }).items
  expect(patchedTaskItems.map((item) => item.title)).toEqual(["report-v2.csv"])
  const taskEntryID = patchedTaskItems[0]!.id

  expect(Database.allFinalized("SELECT entry_id FROM artifact_space_pin")).toEqual([{ entry_id: shotItem.id }])
  await Instance.provide({ directory: first.path, fn: () => updateTaskTitle(taskID, "Quarterly Ledgerproof") })
  expect(ArtifactSpace.list({ search: "Ledgerproof" }).items.map(item => item.id)).toEqual([taskEntryID])
  expect(Database.allFinalized("SELECT owner_title, entry_id FROM artifact_space_fts WHERE artifact_space_fts MATCH 'ledgerproof'"))
    .toMatchObject([{ entry_id: taskEntryID }])

  // Soft-delete the task via protocol_event task.deleted -> excluded from list, get, pin, and pruned on FTS rebuild.
  Database.immediateTransaction((db) => {
    db.insert(ProtocolEventTable)
      .values({
        kind: "event",
        aggregate_type: "task",
        aggregate_id: taskID,
        project_id: turn.projectID,
        type: "task.deleted",
        source: "test",
        seq: 100,
        emitted_at: Date.now(),
        payload: {},
      })
      .run()
  })
  expect(ArtifactSpace.list().items.map(item => item.id)).toEqual([docEntryID])
  expect(() => ArtifactSpace.get(taskEntryID)).toThrow(NotFoundError)
  expect(() =>
    ArtifactSpace.setPin({ entryID: taskEntryID, projectID: turn.projectID, directory: first.path, pinned: true }),
  ).toThrow(NotFoundError)

  const sqlite = (Database.Client() as unknown as { $client: SQLite }).$client
  Database.immediateTransaction(() => {
    reconcileDerivedIndexesInTransaction(sqlite, { forceNames: new Set(["artifact_space_fts"]) })
  })
  expect(Database.allFinalized("SELECT id FROM artifact_space_entry")).toEqual([{ id: docEntryID }])
})

test("Compound cursor pagination stays gapless across newest, updated, and name sorts with ties and pin boundaries", async () => {
  await using project = await memoryProject("space-pagination-ties")
  const turn = await createAssistantTurn(project.path, { title: "Pagination Session", experience: "chat" })

  const titles = ["Beta Report", "alpha report", "Alpha Report", "Gamma Deck", "Delta Sheet"]
  const createdIDs: string[] = []
  const fixedTime = 1_750_000_000_000
  for (let i = 0; i < titles.length; i++) {
    const rec = await Instance.provide({
      directory: project.path,
      fn: () =>
        publishInteractiveArtifact({
          sessionID: turn.session.id,
          messageID: turn.assistant.id,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: titles[i]!,
            markdown: `# ${titles[i]}`,
          },
        }),
    })
    createdIDs.push(interactiveSpaceEntryID(turn.session.id, rec.id))
  }
  // Force identical timestamps on two entries to test tie-breaking by ID.
  Database.immediateTransaction((db) => {
    db.run(sql`UPDATE artifact_space_entry SET time_created = ${fixedTime}, time_updated = ${fixedTime} WHERE id IN (${createdIDs[0]!}, ${createdIDs[1]!})`)
  })
  // Pin two items to test pinned -> unpinned cursor boundary.
  ArtifactSpace.setPin({ entryID: createdIDs[2]!, projectID: turn.projectID, directory: project.path, pinned: true })
  ArtifactSpace.setPin({ entryID: createdIDs[4]!, projectID: turn.projectID, directory: project.path, pinned: true })

  for (const sort of ["newest", "updated", "name"] as const) {
    const full = ArtifactSpace.list({ sort, limit: 20 })
    expect(full.items).toHaveLength(5)

    const paged: string[] = []
    let cursor = undefined as ReturnType<typeof ArtifactSpace.list>["nextCursor"] | undefined
    let hops = 0
    do {
      const page = ArtifactSpace.list({ sort, limit: 2, ...(cursor ? { cursor } : {}) })
      paged.push(...page.items.map((item) => item.id))
      cursor = page.nextCursor
      hops++
      expect(hops).toBeLessThan(10)
    } while (cursor)

    expect(paged).toEqual(full.items.map((item) => item.id))
  }
})

test("DOCX work_artifact_deliver merges PDF preview + editable DOCX + cover and Session.fork preserves work_office metadata as fork copy", async () => {
  await using project = await memoryProject("space-fork-work-office")
  const turn = await createAssistantTurn(project.path, { title: "Policy Memo", experience: "work" })

  const sourceArtifactID = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const page1 = await AttachmentStore.write(turn.projectID, TINY_PNG, "image/png", "page-1.png")
      const previewPdf = await AttachmentStore.write(turn.projectID, Buffer.from("%PDF-1.4\n"), "application/pdf", "Policy-Memo.pdf")
      const docx = await AttachmentStore.write(
        turn.projectID,
        Buffer.from("PK\x03\x04mock-docx"),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Policy-Memo.docx",
      )
      const receipt = await AttachmentStore.write(
        turn.projectID,
        Buffer.from('{"ok":true}'),
        "application/vnd.opencorvus.work-artifact-validation-receipt+json",
        "validation-receipt.json",
      )

      const toolPartID = Identifier.ascending("part")
      const openAssistant = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: turn.session.id,
        role: "assistant",
        author: "test-agent",
        time: { created: Date.now() },
        parentID: turn.user.id,
        modelID: "test",
        providerID: "test",
        agent: "work",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      const openRecord = await prepareInteractiveArtifactRecord({
        id: interactivePublicationID(toolPartID, 0),
        sessionID: turn.session.id,
        messageID: openAssistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "file-preview@1",
          kind: "pdf",
          title: "2026 Compliance Policy",
          source: {
            sha: previewPdf.sha,
            url: previewPdf.url,
            mime: previewPdf.mime,
            size: previewPdf.size,
            filename: previewPdf.filename,
          },
        },
      })

      await Session.persistCompletedToolResult({
        tool: {
          id: toolPartID,
          sessionID: turn.session.id,
          messageID: openAssistant.id,
          type: "tool",
          callID: "call_deliver_docx",
          tool: "work_artifact_deliver",
          state: {
            status: "completed",
            input: { profile: "office.document@1" },
            output: "delivered",
            title: "2026 Compliance Policy",
            metadata: { sourceSha: docx.sha },
            time: { start: Date.now() - 10, end: Date.now() },
            attachments: [
              { id: Identifier.ascending("part"), sessionID: turn.session.id, messageID: openAssistant.id, type: "file", url: docx.url, mime: docx.mime, filename: docx.filename },
              { id: Identifier.ascending("part"), sessionID: turn.session.id, messageID: openAssistant.id, type: "file", url: previewPdf.url, mime: previewPdf.mime, filename: previewPdf.filename },
              { id: Identifier.ascending("part"), sessionID: turn.session.id, messageID: openAssistant.id, type: "file", url: receipt.url, mime: receipt.mime, filename: receipt.filename },
              { id: Identifier.ascending("part"), sessionID: turn.session.id, messageID: openAssistant.id, type: "file", url: page1.url, mime: page1.mime, filename: page1.filename },
            ],
          },
        },
        publications: [openRecord],
        display: [
          {
            id: Identifier.ascending("part"),
            sessionID: turn.session.id,
            messageID: openAssistant.id,
            type: "interactive-artifact",
            artifactID: openRecord.id,
          },
        ],
      })
      if (openAssistant.role !== "assistant") throw new Error("Expected the open assistant message")
      await Session.updateMessage({
        ...openAssistant,
        time: { created: openAssistant.time.created, completed: Date.now() },
      })
      return openRecord.id
    },
  })

  const beforeFork = ArtifactSpace.list()
  expect(beforeFork.items).toHaveLength(1)
  const original = beforeFork.items[0]!
  expect(original.id).toBe(interactiveSpaceEntryID(turn.session.id, sourceArtifactID))
  expect(original.sourceKind).toBe("work_office")
  expect(original.category).toBe("document")
  expect(original.byteSize).toBe(Buffer.byteLength("PK\x03\x04mock-docx"))
  expect(original.coverUrl).toMatch(/^\/attachment\//)
  expect(original.sourceDownload?.kind).toBe("attachment")
  if (original.sourceDownload?.kind === "attachment") {
    expect(original.sourceDownload.filename).toBe("Policy-Memo.docx")
  }

  // Fork the session: live fork copy must be marked isForkCopy=true AND retain work_office metadata.
  await Instance.provide({
    directory: project.path,
    fn: () => Session.fork({ sessionID: turn.session.id }),
  })

  expect(ArtifactSpace.list().items).toHaveLength(1)
  const withForks = ArtifactSpace.list({ includeForkCopies: true })
  expect(withForks.items).toHaveLength(2)
  const forkEntry = withForks.items.find((item) => item.isForkCopy)!
  expect(forkEntry.sourceKind).toBe("work_office")
  expect(forkEntry.category).toBe("document")
  expect(forkEntry.coverUrl).toBe(original.coverUrl)
  expect(forkEntry.byteSize).toBe(original.byteSize)
  expect(forkEntry.sourceDownload?.kind).toBe("attachment")
  if (forkEntry.sourceDownload?.kind === "attachment") {
    expect(forkEntry.sourceDownload.filename).toBe("Policy-Memo.docx")
  }
  for (const entry of [original, forkEntry]) {
    ArtifactSpace.setPin({ entryID: entry.id, projectID: entry.projectID, directory: project.path, pinned: true })
  }
  await Instance.provide({ directory: project.path, fn: async () => {
    const display = Database.use(db => db.get<{ id: string }>(sql`
      SELECT id FROM part WHERE message_id=${original.messageID} AND json_extract(data,'$.type')='interactive-artifact'`))!
    const owner = { sessionID: original.sessionID!, messageID: original.messageID! }
    await expect(Session.removePart({ ...owner, partID: display.id })).rejects.toMatchObject({ code: "immutable_part" })
    await expect(Session.removeMessage(owner)).rejects.toMatchObject({ code: "immutable_message" })
    expect(ArtifactSpace.get(original.id)).toMatchObject({
      sourceKind: "work_office", pinned: true, sourceDownload: { filename: "Policy-Memo.docx" },
    })
  } })
  expect(ArtifactSpace.list({ includeForkCopies: true, pinnedOnly: true }).items.map(item => item.id).sort())
    .toEqual([original.id, forkEntry.id].sort())
})

test("Subagent and side-chat artifacts resolve canonical root owner, obey root lifecycle, and rebuild prunes orphaned pins", async () => {
  await using project = await memoryProject("space-lineage")
  const root = await createAssistantTurn(project.path, { title: "Executive Work Root", experience: "work" })

  const { subagentSession, sideChatSession, subagentEntryID, sideChatEntryID } = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const subagentSession = await Session.create({
        kind: "assistant",
        title: "Delegated Worker Subagent",
        parentID: root.session.id,
      })
      const subUser = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: subagentSession.id,
        role: "user",
        author: "work",
        agent: "subagent",
        time: { created: Date.now() },
        model: { providerID: "test", modelID: "test" },
      })
      const subAssistant = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: subagentSession.id,
        role: "assistant",
        author: "subagent",
        time: { created: Date.now(), completed: Date.now() + 1 },
        parentID: subUser.id,
        modelID: "test",
        providerID: "test",
        agent: "subagent",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      const subArt = await publishInteractiveArtifact({
        sessionID: subagentSession.id,
        messageID: subAssistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "diagram@1",
          title: "Subagent Architecture Diagram",
          source: "flowchart LR\n  A[Root] --> B[Subagent]",
        },
      })

      const sideChatSession = await Session.createNext({
        kind: "assistant",
        directory: Instance.directory,
        title: "Side Question Thread",
        metadata: {
          sideChat: {
            sourceSessionID: root.session.id,
            inheritedMessageIDs: [],
          },
        },
      })
      const sideUser = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: sideChatSession.id,
        role: "user",
        author: "user",
        agent: "chat",
        time: { created: Date.now() },
        model: { providerID: "test", modelID: "test" },
      })
      const sideAssistant = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: sideChatSession.id,
        role: "assistant",
        author: "chat",
        time: { created: Date.now(), completed: Date.now() + 1 },
        parentID: sideUser.id,
        modelID: "test",
        providerID: "test",
        agent: "chat",
        path: { cwd: project.path, root: project.path },
        cost: 0,
        tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      })
      const sideArt = await publishInteractiveArtifact({
        sessionID: sideChatSession.id,
        messageID: sideAssistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "terminal@1",
          title: "Diagnostic Shell Output",
          command: "bun run check:module-topology",
          workingDirectory: project.path,
          output: "0 cycles",
        },
      })

      return {
        subagentSession,
        sideChatSession,
        subagentEntryID: interactiveSpaceEntryID(subagentSession.id, subArt.id),
        sideChatEntryID: interactiveSpaceEntryID(sideChatSession.id, sideArt.id),
      }
    },
  })

  // Both subagent & side-chat artifacts resolve canonical root Work owner while preserving exact producing sessionID.
  const listed = ArtifactSpace.list()
  expect(listed.items).toHaveLength(2)
  const subItem = listed.items.find((item) => item.id === subagentEntryID)!
  const sideItem = listed.items.find((item) => item.id === sideChatEntryID)!
  expect(subItem.ownerKind).toBe("work")
  expect(subItem.ownerID).toBe(root.session.id)
  expect(subItem.ownerTitle).toBe("Executive Work Root")
  expect(subItem.sessionID).toBe(subagentSession.id)
  expect(subItem.subtitle).toBe("flowchart")
  expect(sideItem.ownerKind).toBe("work")
  expect(sideItem.ownerID).toBe(root.session.id)
  expect(sideItem.sessionID).toBe(sideChatSession.id)
  expect(sideItem.subtitle).toBe("bun run check:module-topology")

  // Root session rename updates ownerTitle and live search across both subagent and side-chat artifacts.
  await Instance.provide({
    directory: project.path,
    fn: () => Session.setTitle({ sessionID: root.session.id, title: "Renamed Root Steering" }),
  })
  const searchRenamed = ArtifactSpace.list({ search: "Steering" })
  expect(searchRenamed.items).toHaveLength(2)
  expect(searchRenamed.items.every((item) => item.ownerTitle === "Renamed Root Steering")).toBe(true)

  // Root archive hides both; includeArchived reveals both; unarchive restores both.
  await Instance.provide({
    directory: project.path,
    fn: () => Session.setArchived({ sessionID: root.session.id, time: Date.now() }),
  })
  expect(ArtifactSpace.list({ includeArchived: true }).items.map(item => item.id).sort())
    .toEqual([subagentEntryID, sideChatEntryID].sort())
  await Instance.provide({
    directory: project.path,
    fn: () => Session.setArchived({ sessionID: root.session.id, time: null }),
  })
  expect(ArtifactSpace.list().items).toHaveLength(2)

  // Pin subagent item, rebuild FTS -> parity preserved, live pin preserved.
  ArtifactSpace.setPin({ entryID: subagentEntryID, projectID: root.projectID, directory: project.path, pinned: true })
  const sqlite = (Database.Client() as unknown as { $client: SQLite }).$client
  Database.immediateTransaction(() => {
    reconcileDerivedIndexesInTransaction(sqlite, { forceNames: new Set(["artifact_space_fts"]) })
  })
  const rebuilt = ArtifactSpace.list()
  expect(rebuilt.items).toHaveLength(2)
  expect(rebuilt.items[0]!.id).toBe(subagentEntryID)
  expect(rebuilt.items[0]!.ownerKind).toBe("work")
  expect(rebuilt.items[0]!.ownerID).toBe(root.session.id)
  expect(rebuilt.items[0]!.pinned).toBe(true)

  const peer = await createAssistantTurn(project.path, { title: "Independent conversation" })
  const survivor = await Instance.provide({ directory: project.path, fn: () => publishInteractiveArtifact({
    sessionID: peer.session.id, messageID: peer.assistant.id,
    payload: { schemaVersion: "1", renderer: "document@1", title: "Survivor", markdown: "Independent" },
  }) })
  const survivorID = interactiveSpaceEntryID(peer.session.id, survivor.id)
  ArtifactSpace.setPin({ entryID: survivorID, projectID: peer.projectID, directory: project.path, pinned: true })

  Database.immediateTransaction((db) => {
    db.insert(ProtocolEventTable)
      .values({
        kind: "event",
        aggregate_type: "session",
        aggregate_id: root.session.id,
        project_id: root.projectID,
        type: "session.deleted",
        source: "test",
        seq: 200,
        emitted_at: Date.now(),
        payload: {},
      })
      .run()
  })
  expect(ArtifactSpace.list().items.map(item => item.id)).toEqual([survivorID])
  expect(() => ArtifactSpace.get(subagentEntryID)).toThrow(NotFoundError)

  Database.immediateTransaction(() => {
    reconcileDerivedIndexesInTransaction(sqlite, { forceNames: new Set(["artifact_space_fts"]) })
  })
  expect(Database.allFinalized("SELECT entry_id FROM artifact_space_pin")).toEqual([{ entry_id: survivorID }])
})

test("Standalone file-preview@1 classifies by source MIME and notebook@1 extracts media cover and searchable cell content", async () => {
  await using project = await memoryProject("space-renderers")
  const turn = await createAssistantTurn(project.path, { title: "Multi-Renderer Session", experience: "chat" })

  const { csvEntryID, notebookEntryID } = await Instance.provide({
    directory: project.path,
    fn: async () => {
      const csvRef = await AttachmentStore.write(turn.projectID, Buffer.from("id,amount\n1,42\n"), "text/csv", "ledger.csv")
      const plotRef = await AttachmentStore.write(turn.projectID, TINY_PNG, "image/png", "plot.png")

      const csvPreview = await publishInteractiveArtifact({
        sessionID: turn.session.id,
        messageID: turn.assistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "file-preview@1",
          kind: "text",
          title: "Exported Ledger Preview",
          source: { sha: csvRef.sha, url: csvRef.url, mime: csvRef.mime, size: csvRef.size, filename: csvRef.filename },
        },
      })

      const notebook = await publishInteractiveArtifact({
        sessionID: turn.session.id,
        messageID: turn.assistant.id,
        payload: {
          schemaVersion: "1",
          renderer: "notebook@1",
          title: "Variance Analysis Notebook",
          cells: [
            {
              kind: "code",
              language: "python",
              source: "compute_sharpe_ratio(returns)",
              outputs: [
                {
                  kind: "media",
                  alt: "Sharpe ratio chart",
                  source: { sha: plotRef.sha, url: plotRef.url, mime: plotRef.mime, size: plotRef.size, filename: plotRef.filename },
                },
              ],
            },
          ],
        },
      })
      return {
        csvEntryID: interactiveSpaceEntryID(turn.session.id, csvPreview.id),
        notebookEntryID: interactiveSpaceEntryID(turn.session.id, notebook.id),
      }
    },
  })

  const csvItem = ArtifactSpace.get(csvEntryID)
  expect(csvItem.category).toBe("spreadsheet")

  const nbItem = ArtifactSpace.get(notebookEntryID)
  expect(nbItem.category).toBe("code_diff")
  expect(nbItem.coverUrl).toMatch(/^\/attachment\//)
  expect(ArtifactSpace.list({ search: "compute_sharpe_ratio" }).items.map((item) => item.id)).toEqual([notebookEntryID])
})

test("Real OCV2 v27 to v29 upgrade backfills all four legacy artifact sources and skips system and deleted sessions", () => {
  const sqlite = new SQLite(":memory:")
  try {
    for (const step of DATABASE_MIGRATIONS.slice(0, 27)) {
      if (step.ddl) sqlite.exec(step.ddl)
      if (step.sql) sqlite.exec(step.sql)
      step.migrate?.(sqlite, { databasePath: ":memory:" })
    }
    sqlite.exec(`PRAGMA application_id = ${DATABASE_APPLICATION_ID}`)
    sqlite.exec("PRAGMA user_version = 27")
    sqlite.exec("PRAGMA foreign_keys = ON")

    const now = Date.now()
    const projID = "proj_legacy_upgrade"
    sqlite
      .query(
        `INSERT INTO project (id, worktree, name, replay_run_id, time_created, time_updated, sandboxes, generation)
         VALUES (?, ?, ?, NULL, ?, ?, '[]', '11111111-1111-4111-8111-111111111111')`,
      )
      .run(projID, "/workspace/legacy-prod", "Legacy Prod", now, now)

    const workSes = "ses_legacy_work"
    const subSes = "ses_legacy_sub"
    const delSes = "ses_legacy_deleted"
    const taskSes = "ses_legacy_task"
    const sysSes = "ses_legacy_system"
    const insertSession = sqlite.query(
      `INSERT INTO session (id, project_id, parent_id, slug, directory, title, version, kind, metadata, time_created, time_updated)
       VALUES (?, ?, ?, ?, ?, ?, '1', ?, ?, ?, ?)`,
    )
    insertSession.run(workSes, projID, null, "legacy-work", "/workspace/legacy-prod", "Legacy Board Deck", "assistant", JSON.stringify(rightSidebarConversationMetadata("work")), now, now)
    insertSession.run(subSes, projID, workSes, "legacy-sub", "/workspace/legacy-prod", "Subagent Research", "assistant", null, now + 1, now + 1)
    insertSession.run(delSes, projID, null, "legacy-del", "/workspace/legacy-prod", "Deleted Session", "assistant", JSON.stringify(rightSidebarConversationMetadata("chat")), now + 2, now + 2)
    insertSession.run(taskSes, projID, null, "legacy-task", "/workspace/legacy-prod", "Task Root", "assistant", null, now + 3, now + 3)
    insertSession.run(sysSes, projID, null, "legacy-sys", "/workspace/legacy-prod", "System Maintenance", "system", null, now + 4, now + 4)

    const insertMessage = sqlite.query(
      `INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`,
    )
    const msgWork = "msg_legacy_work"
    const msgSub = "msg_legacy_sub"
    const msgDel = "msg_legacy_del"
    const msgSys = "msg_legacy_sys"
    const assistantMsgData = JSON.stringify({ role: "assistant", author: "work", time: { created: now } })
    insertMessage.run(msgWork, workSes, now + 5, now + 5, assistantMsgData)
    insertMessage.run(msgSub, subSes, now + 6, now + 6, assistantMsgData)
    insertMessage.run(msgDel, delSes, now + 7, now + 7, assistantMsgData)
    insertMessage.run(msgSys, sysSes, now + 8, now + 8, assistantMsgData)

    // 1. Legacy work_artifact_deliver + presentation@1 interactive artifact (merged into 1 work_office row)
    const toolPartID = "prt_legacy_deliver"
    const pptxUrl = `/attachment/${projID}/${"b".repeat(64)}.pptx`
    const coverUrl = `/attachment/${projID}/legacy-slide-1.png`
    const receiptUrl = `/attachment/${projID}/validation_receipt.json`
    sqlite
      .query(`INSERT INTO tool_part_request (id, message_id, data, time_created) VALUES (?, ?, ?, ?)`)
      .run(
        toolPartID,
        msgWork,
        JSON.stringify({
          type: "tool-request",
          callID: "call_legacy_1",
          tool: "work_artifact_deliver",
          input: {},
          time: { start: now + 5 },
        }),
        now + 5,
      )
    sqlite
      .query(`INSERT INTO tool_part_outcome (id, request_part_id, data, time_created) VALUES (?, ?, ?, ?)`)
      .run(
        "tpo_legacy_deliver",
        toolPartID,
        JSON.stringify({
          outcome: "completed",
          title: "Deliver deck",
          output: "ok",
          metadata: { sourceSha: "b".repeat(64) },
          time: { end: now + 6 },
          attachments: [
            {
              url: pptxUrl,
              mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
              filename: "Legacy-Q4.pptx",
            },
            { url: coverUrl, mime: "image/png", filename: "slide-1.png" },
            { url: receiptUrl, mime: "application/json", filename: "validation_receipt.json" },
          ],
        }),
        now + 6,
      )

    const insertInteractive = sqlite.query(
      `INSERT INTO interactive_artifact (id, message_id, payload, time_created, time_updated)
       VALUES (?, ?, ?, ?, ?)`,
    )
    insertInteractive.run(
      "art_legacy_deck",
      msgWork,
      JSON.stringify({
        schemaVersion: "1",
        renderer: "presentation@1",
        title: "Legacy Q4 Board Presentation",
        slides: [{ title: "Highlights", blocks: [{ kind: "text", text: "Legacy revenue highlights" }] }],
      }),
      now + 10,
      now + 10,
    )
    sqlite
      .query(`INSERT INTO part (id, message_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`)
      .run(
        "prt_legacy_deck_display",
        msgWork,
        now + 10,
        now + 10,
        JSON.stringify({
          type: "interactive-artifact",
          artifactID: "art_legacy_deck",
          toolPartID,
          renderer: "presentation@1",
          title: "Legacy Q4 Board Presentation",
        }),
      )
    // 2. Legacy subagent interactive artifact
    insertInteractive.run(
      "art_legacy_sub",
      msgSub,
      JSON.stringify({
        schemaVersion: "1",
        renderer: "diagram@1",
        title: "Legacy Topology Diagram",
        source: "flowchart LR\n  A --> B",
      }),
      now + 11,
      now + 11,
    )
    // Filtered out: deleted session & system session interactive artifacts
    insertInteractive.run(
      "art_legacy_del",
      msgDel,
      JSON.stringify({ schemaVersion: "1", renderer: "document@1", title: "Should Be Filtered Deleted", markdown: "x" }),
      now + 12,
      now + 12,
    )
    insertInteractive.run(
      "art_legacy_sys",
      msgSys,
      JSON.stringify({ schemaVersion: "1", renderer: "document@1", title: "Should Be Filtered System", markdown: "y" }),
      now + 13,
      now + 13,
    )
    // Soft-delete delSes after its historical message & artifact were recorded (chronological order).
    sqlite
      .query(
        `INSERT INTO protocol_event (id, kind, aggregate_type, aggregate_id, project_id, type, source, seq, emitted_at, payload)
         VALUES ('pe_legacy_del_1', 'fact', 'session', ?, ?, 'session.deleted', 'legacy-test', 1, ?, '{}')`,
      )
      .run(delSes, projID, now + 20)

    // 3. Legacy assistant FilePart
    sqlite
      .query(`INSERT INTO part (id, message_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?)`)
      .run(
        "prt_legacy_file",
        msgWork,
        now + 14,
        now + 14,
        JSON.stringify({
          type: "file",
          mime: "text/markdown",
          filename: "legacy-memo.md",
          url: `/attachment/${projID}/legacy-memo.md`,
        }),
      )

    // 4. Legacy Engine Task + Engine Artifact
    const taskID = Identifier.ascending("task")
    const deletedTaskID = Identifier.ascending("task")
    sqlite
      .query(
        `INSERT INTO engine_task (id, project_id, session_id, product_pillar, title, request, time_created)
         VALUES (?, ?, ?, 'work', 'Legacy Ledger Task', 'Export ledger', ?)`,
      )
      .run(taskID, projID, taskSes, now + 15)
    const removedRoot = "ses_legacy_deleted_task"
    for (const [id, parentID, metadata] of [
      [removedRoot, null, null],
      ["ses_removed_child", removedRoot, null],
      ["ses_removed_side", null, JSON.stringify({ sideChat: { sourceSessionID: removedRoot } })],
    ] as const) {
      insertSession.run(id, projID, parentID, id, "/workspace/legacy-prod", id, id === removedRoot ? "root" : "assistant", metadata, now, now)
      insertMessage.run("msg_" + id, id, now, now, assistantMsgData)
      insertInteractive.run("art_" + id, "msg_" + id, JSON.stringify({
        schemaVersion: "1", renderer: "document@1", title: "Tombstoned", markdown: "retained history",
      }), now, now)
    }
    sqlite.query(`INSERT INTO engine_task (id,project_id,session_id,product_pillar,title,request,time_created)
      VALUES (?,?,?,'work','Removed','retained',?)`).run(deletedTaskID, projID, removedRoot, now)
    sqlite.query(`INSERT INTO protocol_event (id,kind,aggregate_type,aggregate_id,project_id,type,source,seq,emitted_at,payload)
      VALUES ('deleted_event','fact','task',?,?,'task.deleted','legacy-test',1,?,'{}')`).run(deletedTaskID, projID, now + 30)
    const csvSha = createHash("sha256").update("k,v\n1,2\n").digest("hex")
    const manifestSha = createHash("sha256").update("manifest-legacy").digest("hex")
    const legacyPayload = {
      schema_version: 1,
      artifact_type: "finance/legacy",
      producer: { owner_kind: "core" as const, component_id: "worker", operation_id: "op_1" },
      payload: {},
      source_artifact_locators: [],
      observed_artifact_locators: [],
      resources: [
        {
          snapshot: {
            schema_version: 2,
            project_id: projID,
            task_id: taskID,
            snapshot_id: "33333333-3333-4333-8333-333333333333",
            manifest_sha256: manifestSha,
          },
          tree: "deliverables",
          path: "reports/legacy-ledger.csv",
          media_type: "text/csv",
          bytes: 8,
          sha256: csvSha,
        },
      ],
    }
    const legacyPayloadText = serializeEngineArtifactPayload(legacyPayload)
    const derived = deriveEngineArtifactCatalogMetadata({
      kind: "expert_output",
      payloadText: legacyPayloadText,
    })
    const metaSha = engineArtifactCatalogMetadataSHA256({
      artifact_id: "ea_legacy_1",
      task_id: taskID,
      kind: "expert_output",
      label_index: "legacy ledger",
      time_created: now + 16,
      time_updated: now + 16,
      payload_sha256: derived.payload_sha256,
      payload_bytes: derived.payload_bytes,
      payload_block_index_sha256: derived.payload_block_index_sha256,
      catalog_artifact_type: derived.catalog_artifact_type,
      catalog_schema_diagnostic: derived.catalog_schema_diagnostic,
      catalog_producer: derived.catalog_producer,
      catalog_import_source_task_id: derived.catalog_import_source_task_id,
      catalog_resource_count: derived.catalog_resource_count,
      catalog_resource_media_types: derived.catalog_resource_media_types,
      catalog_search_text: derived.catalog_search_text,
      catalog_search_text_truncated: derived.catalog_search_text_truncated,
    })
    sqlite.query(`INSERT INTO engine_artifact_catalog_revision (revision) VALUES (1)`).run()
    sqlite
      .query(
        `INSERT INTO engine_artifact (
           id, task_id, kind, label, payload,
           payload_sha256, payload_bytes, payload_block_sha256s, payload_block_index_sha256,
           catalog_artifact_type, catalog_schema_diagnostic, catalog_producer, catalog_import_source_task_id,
           catalog_resource_count, catalog_resource_media_types, catalog_search_text, catalog_search_text_truncated,
           catalog_metadata_sha256, catalog_revision, time_created, time_updated
         )
         VALUES (?, ?, 'expert_output', 'Legacy Ledger', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        "ea_legacy_1",
        taskID,
        legacyPayloadText,
        derived.payload_sha256,
        derived.payload_bytes,
        JSON.stringify(derived.payload_block_sha256s),
        derived.payload_block_index_sha256,
        derived.catalog_artifact_type,
        derived.catalog_schema_diagnostic,
        JSON.stringify(derived.catalog_producer),
        derived.catalog_import_source_task_id,
        derived.catalog_resource_count,
        JSON.stringify(derived.catalog_resource_media_types),
        derived.catalog_search_text,
        derived.catalog_search_text_truncated ? 1 : 0,
        metaSha,
        now + 16,
        now + 16,
      )

    const receipt = migrateSchema({
      sqlite,
      databasePath: ":memory:",
      currentDDL: SCHEMA_DDL,
      migrations: DATABASE_MIGRATIONS,
      applicationId: DATABASE_APPLICATION_ID,
      skipRegistryReplay: true,
      reconcileDerivedIndexes: (txSqlite) => reconcileDerivedIndexesInTransaction(txSqlite),
      validate: () => undefined,
    })
    expect(receipt.from).toBe(27)
    expect(receipt.to).toBe(DATABASE_MIGRATIONS.length)
    expect(sqlite.query("PRAGMA foreign_key_check").all()).toEqual([])

    const entries = sqlite
      .query(
        `SELECT id, owner_kind, owner_id, source_kind, category, title, cover_url, source_download_json
         FROM artifact_space_entry
         ORDER BY time_created ASC`,
      )
      .all() as Array<{
      id: string
      owner_kind: string
      owner_id: string
      source_kind: string
      category: string
      title: string
      cover_url: string | null
      source_download_json: string | null
    }>
    // A retained side chat owns its original publication after the source Task is removed.
    const [side, ...rows] = entries
    expect(side).toMatchObject({
      id: interactiveSpaceEntryID("ses_removed_side", "art_ses_removed_side"),
      owner_kind: "chat", owner_id: "ses_removed_side", source_kind: "interactive", title: "Tombstoned",
    })
    expect(rows.map((row) => [row.source_kind, row.title])).toEqual([
      ["work_office", "Legacy Q4 Board Presentation"],
      ["interactive", "Legacy Topology Diagram"],
      ["session_file", "legacy-memo.md"],
      ["task_resource", "legacy-ledger.csv"],
    ])
    expect(rows[0]).toMatchObject({
      id: interactiveSpaceEntryID(workSes, "art_legacy_deck"),
      owner_kind: "work",
      owner_id: workSes,
      source_kind: "work_office",
      category: "presentation",
      title: "Legacy Q4 Board Presentation",
      cover_url: coverUrl,
    })
    expect(JSON.parse(rows[0]!.source_download_json ?? "null")).toMatchObject({
      kind: "attachment",
      url: pptxUrl,
      filename: "Legacy-Q4.pptx",
    })
    expect(rows[1]).toMatchObject({
      id: interactiveSpaceEntryID(subSes, "art_legacy_sub"),
      owner_kind: "work",
      owner_id: workSes,
      source_kind: "interactive",
      category: "chart_dashboard",
      title: "Legacy Topology Diagram",
    })
    expect(rows[2]).toMatchObject({
      id: sessionFileSpaceEntryID(msgWork, `prt_legacy_file:/attachment/${projID}/legacy-memo.md`),
      owner_kind: "work",
      owner_id: workSes,
      source_kind: "session_file",
      category: "document",
      title: "legacy-memo.md",
    })
    expect(rows[3]).toMatchObject({
      owner_kind: "task",
      owner_id: taskID,
      source_kind: "task_resource",
      category: "spreadsheet",
      title: "legacy-ledger.csv",
    })

    const ftsHits = sqlite
      .query(`SELECT entry_id FROM artifact_space_fts WHERE artifact_space_fts MATCH '"legacy"'`)
      .all() as Array<{ entry_id: string }>
    expect(ftsHits).toHaveLength(4)
    sqlite.transaction(() => reconcileDerivedIndexesInTransaction(sqlite, { forceNames: new Set(["artifact_space_fts"]) }))()
    expect(sqlite.query("SELECT id FROM artifact_space_entry ORDER BY time_created").all()).toEqual(entries.map(({ id }) => ({ id })))
  } finally {
    sqlite.close()
  }
})

test("Unicode non-ASCII sort=name pagination and non-ASCII substring search maintain exact SQLite ordering parity", async () => {
  await using project = await memoryProject("space-unicode-sort")
  const turn = await createAssistantTurn(project.path, { title: "International Review", experience: "chat" })

  const titles = [
    "Évaluation Q4",
    "évaluation q3",
    "Übersicht 2026",
    "übung",
    "Alpha Brief",
    "zebra notes",
    "季度复盘 A",
    "季度复盘 B",
  ]

  await Instance.provide({
    directory: project.path,
    fn: async () => {
      for (const title of titles) {
        await publishInteractiveArtifact({
          sessionID: turn.session.id,
          messageID: turn.assistant.id,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title,
            markdown: `# ${title}`,
          },
        })
      }
    },
  })

  const full = ArtifactSpace.list({ sort: "name", limit: 100 })
  expect(full.items).toHaveLength(titles.length)

  const paginatedIDs: string[] = []
  let cursor = undefined as ReturnType<typeof ArtifactSpace.list>["nextCursor"] | undefined
  for (let guard = 0; guard < 10; guard++) {
    const page = ArtifactSpace.list({ sort: "name", limit: 2, ...(cursor ? { cursor } : {}) })
    paginatedIDs.push(...page.items.map((item) => item.id))
    if (!page.nextCursor) break
    cursor = page.nextCursor
  }

  expect(paginatedIDs).toEqual(full.items.map((item) => item.id))

  // Unicode search folds case and preserves each original title.
  const accentHits = ArtifactSpace.list({ search: "Éval" })
  expect(accentHits.items.map((item) => item.title).sort()).toEqual(["Évaluation Q4", "évaluation q3"])
})

test("Mission root and subagent lineage, removePart/removeMessage cleanup, and rolled-back transactions stay consistent", async () => {
  await using project = await memoryProject("space-mission-lifecycle")

  const observed: Array<{ entryID?: string; action: string }> = []
  const listener = (event: { payload?: { type?: string; properties?: { entryID?: string; action?: string } } }) => {
    if (event.payload?.type !== ArtifactSpace.Event.Changed.type) return
    observed.push({
      entryID: event.payload.properties?.entryID,
      action: String(event.payload.properties?.action ?? ""),
    })
  }
  GlobalBus.on("event", listener)
  try {
    const setup = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const mission = await createMissionDraft({
          title: "Q4 Portfolio Mission",
          request: "Synthesize portfolio risk and return.",
          productPillar: "work",
          resolveExpertSquadIDs: async () => ["fullstack-engineering"],
        })
        const missionUser = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "user",
          author: "user",
          agent: "mission",
          time: { created: Date.now() },
          model: { providerID: "test", modelID: "test" },
        })
        const missionAssistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: mission.id,
          role: "assistant",
          author: "mission",
          time: { created: Date.now() },
          parentID: missionUser.id,
          modelID: "test",
          providerID: "test",
          agent: "mission",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        const missionArt = await publishInteractiveArtifact({
          sessionID: mission.id,
          messageID: missionAssistant.id,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: "Mission Portfolio Synthesis",
            markdown: "# Portfolio Synthesis",
          },
        })

        const subagent = await Session.create({
          kind: "assistant",
          parentID: mission.id,
          title: "Mission Risk Subagent",
        })
        const subUser = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: subagent.id,
          role: "user",
          author: "user",
          agent: "subagent",
          time: { created: Date.now() },
          model: { providerID: "test", modelID: "test" },
        })
        const subAssistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: subagent.id,
          role: "assistant",
          author: "subagent",
          time: { created: Date.now() },
          parentID: subUser.id,
          modelID: "test",
          providerID: "test",
          agent: "subagent",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 1, input: 1, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        })
        const subArt = await publishInteractiveArtifact({
          sessionID: subagent.id,
          messageID: subAssistant.id,
          payload: {
            schemaVersion: "1",
            renderer: "code@1",
            title: "Risk Model Script",
            language: "python",
            source: "print('risk')\n",
            editable: false,
          },
        })

        const fileRef = await AttachmentStore.write(
          mission.projectID,
          Buffer.from("# Ephemeral Note\n", "utf8"),
          "text/markdown",
          "ephemeral-note.md",
        )
        const filePartID = Identifier.ascending("part")
        await Session.updatePart({
          id: filePartID,
          sessionID: mission.id,
          messageID: missionAssistant.id,
          type: "file",
          mime: fileRef.mime,
          filename: fileRef.filename,
          url: fileRef.url,
        })

        return {
          mission,
          missionAssistant,
          subagent,
          subAssistant,
          missionEntryID: interactiveSpaceEntryID(mission.id, missionArt.id),
          subEntryID: interactiveSpaceEntryID(subagent.id, subArt.id),
          filePartID, fileRef,
          fileEntryID: sessionFileSpaceEntryID(missionAssistant.id, `${filePartID}:${fileRef.url}`),
        }
      },
    })

    // Mission root & Mission subagent both carry canonical ownerKind="mission" & ownerID=mission.id.
    const listed = ArtifactSpace.list({ ownerKind: "mission" })
    expect(listed.items).toHaveLength(3)
    const missionEntry = listed.items.find((item) => item.id === setup.missionEntryID)!
    const subEntry = listed.items.find((item) => item.id === setup.subEntryID)!
    expect(missionEntry.ownerKind).toBe("mission")
    expect(missionEntry.ownerID).toBe(setup.mission.id)
    expect(missionEntry.sessionID).toBe(setup.mission.id)
    expect(subEntry.ownerKind).toBe("mission")
    expect(subEntry.ownerID).toBe(setup.mission.id)
    expect(subEntry.sessionID).toBe(setup.subagent.id)

    expect(ArtifactSpace.get(setup.fileEntryID).locator).toMatchObject({
      kind: "session_file", bytes: setup.fileRef.size, sha: setup.fileRef.sha,
    })
    for (const item of listed.items) {
      ArtifactSpace.setPin({ entryID: item.id, projectID: item.projectID, directory: project.path, pinned: true })
    }
    // Session.removePart removes the assistant FilePart entry and emits a removed event.
    const eventsBeforeRemovePart = observed.length
    await Instance.provide({
      directory: project.path,
      fn: () =>
        Session.removePart({
          sessionID: setup.mission.id,
          messageID: setup.missionAssistant.id,
          partID: setup.filePartID,
        }),
    })
    expect(ArtifactSpace.list({ ownerKind: "mission" }).items).toHaveLength(2)
    expect(observed.slice(eventsBeforeRemovePart)).toEqual([
      { entryID: setup.fileEntryID, action: "removed" },
    ])

    // Session.removeMessage cascades child entries and emits a removed notification.
    const eventsBeforeRemoveMsg = observed.length
    await Instance.provide({
      directory: project.path,
      fn: () =>
        Session.removeMessage({
          sessionID: setup.subagent.id,
          messageID: setup.subAssistant.id,
        }),
    })
    expect(ArtifactSpace.list({ ownerKind: "mission" }).items.map((item) => item.id)).toEqual([setup.missionEntryID])
    expect(Database.allFinalized("SELECT entry_id FROM artifact_space_pin")).toEqual([{ entry_id: setup.missionEntryID }])
    expect(observed.slice(eventsBeforeRemoveMsg)).toEqual([{ entryID: undefined, action: "removed" }])

    // Rolled-back transaction commits neither Space rows nor post-commit change events.
    const eventsBeforeRollback = observed.length
    const rollbackRecord = await prepareInteractiveArtifactRecord({
      id: Identifier.ascending("artifact"),
      sessionID: setup.mission.id,
      messageID: setup.missionAssistant.id,
      payload: {
        schemaVersion: "1",
        renderer: "document@1",
        title: "Rolled Back Draft",
        markdown: "should rollback",
      },
    })
    expect(() =>
      Database.immediateTransaction<void>((db) => {
        insertInteractiveArtifactInTransaction(db, rollbackRecord)
        throw new Error("intentional rollback")
      }),
    ).toThrow("intentional rollback")

    expect(ArtifactSpace.list({ ownerKind: "mission" }).items.map((item) => item.id)).toEqual([setup.missionEntryID])
    expect(observed).toHaveLength(eventsBeforeRollback)
  } finally {
    GlobalBus.off("event", listener)
  }
})

test("Scale cursor pagination across 55 artifacts in 2 projects delivers gapless multi-page results and exact facets", async () => {
  await using projectA = await memoryProject("space-scale-a")
  await using projectB = await memoryProject("space-scale-b")

  const turnA = await createAssistantTurn(projectA.path, { title: "Scale Stream A", experience: "work" })
  const turnB = await createAssistantTurn(projectB.path, { title: "Scale Stream B", experience: "chat" })

  await Instance.provide({
    directory: projectA.path,
    fn: async () => {
      for (let i = 1; i <= 30; i++) {
        await publishInteractiveArtifact({
          sessionID: turnA.session.id,
          messageID: turnA.assistant.id,
          payload: {
            schemaVersion: "1",
            renderer: "document@1",
            title: `Alpha Deliverable ${String(i).padStart(2, "0")}`,
            markdown: `# Alpha ${i}`,
          },
        })
      }
    },
  })
  await Instance.provide({
    directory: projectB.path,
    fn: async () => {
      for (let i = 1; i <= 25; i++) {
        await publishInteractiveArtifact({
          sessionID: turnB.session.id,
          messageID: turnB.assistant.id,
          payload: {
            schemaVersion: "1",
            renderer: "code@1",
            title: `Beta Module ${String(i).padStart(2, "0")}`,
            language: "typescript",
            source: `export const mod${i} = ${i}\n`,
            editable: false,
          },
        })
      }
    },
  })

  const singleShot = ArtifactSpace.list({ limit: 100 })
  expect(singleShot.items).toHaveLength(55)
  expect(singleShot.nextCursor).toBeNull()
  expect(singleShot.facets.total).toBe(55)
  expect(singleShot.facets.projects.map((p) => p.count)).toEqual([30, 25])

  const page1 = ArtifactSpace.list({ limit: 20 })
  expect(page1.items).toHaveLength(20)
  expect(page1.nextCursor).toMatchObject({ id: page1.items.at(-1)!.id, time: page1.items.at(-1)!.timeCreated })
  const page2 = ArtifactSpace.list({ limit: 20, cursor: page1.nextCursor! })
  expect(page2.items).toHaveLength(20)
  expect(page2.nextCursor).toMatchObject({ id: page2.items.at(-1)!.id, time: page2.items.at(-1)!.timeCreated })
  const page3 = ArtifactSpace.list({ limit: 20, cursor: page2.nextCursor! })
  expect(page3.items).toHaveLength(15)
  expect(page3.nextCursor).toBeNull()

  const combinedIDs = [...page1.items, ...page2.items, ...page3.items].map((item) => item.id)
  expect(combinedIDs).toEqual(singleShot.items.map((item) => item.id))
})

test("Space revisions survive clock ties, rollback and reopen, and doctor repairs search and pin drift", async () => {
  await using project = await memoryProject("space-health")
  const turn = await createAssistantTurn(project.path, { title: "Inspection" })
  const record = await Instance.provide({ directory: project.path, fn: () => publishInteractiveArtifact({
    sessionID: turn.session.id, messageID: turn.assistant.id,
    payload: { schemaVersion: "1", renderer: "document@1", title: "Repairproof", markdown: "Retain this" },
  }) })
  const entryID = interactiveSpaceEntryID(turn.session.id, record.id)
  const pin = { entryID, directory: project.path, projectID: turn.projectID }
  const time = Date.now()
  {
    using clock = spyOn(Date, "now").mockReturnValue(time)
    ArtifactSpace.setPin({ ...pin, pinned: true })
    expect(() => Database.immediateTransaction<void>(() => {
      ArtifactSpace.setPin({ ...pin, pinned: false })
      throw new Error("rollback pin")
    })).toThrow("rollback pin")
    expect(ArtifactSpace.get(entryID)).toMatchObject({ pinned: true, pinnedAt: time })
    ArtifactSpace.setPin({ ...pin, pinned: false })
    ArtifactSpace.setPin({ ...pin, pinned: true })
  }
  const changes = Database.allFinalized<{ revision: number; action: string }>(
    "SELECT revision, action FROM artifact_space_change ORDER BY revision",
  )
  expect(changes.map(row => row.action)).toEqual(["upserted", "pinned", "pinned", "pinned"])
  expect(changes[1]!.revision).toBeGreaterThan(changes[0]!.revision)
  expect(changes[2]!.revision).toBeGreaterThan(changes[1]!.revision)
  expect(changes[3]!.revision).toBeGreaterThan(changes[2]!.revision)
  await Instance.disposeAll()
  await Database.awaitEffectIdle(10_000)
  Database.close()
  expect(inspectDatabaseHealth().status).toBe("healthy")
  {
    using peer = new SQLite(Database.Path())
    peer.run("UPDATE artifact_space_fts SET entry_id='wrong'")
    peer.query("INSERT INTO artifact_space_pin VALUES('orphan',?,1)").run(turn.projectID)
  }
  expect(inspectDatabaseHealth()).toMatchObject({
    status: "reconcilable_drift", staleDerivedIndexes: ["artifact_space_fts"],
    reconcilableDrift: ["artifact_space_entry missing or mismatched search identity", "artifact_space_pin orphaned identity"],
  })
  expect(repairDatabase().receipt.rebuiltDerivedIndexes).toContain("artifact_space_fts")
  expect(Database.allFinalized("SELECT entry_id, time_pinned FROM artifact_space_pin"))
    .toEqual([{ entry_id: entryID, time_pinned: time }])
  expect(Database.allFinalized("SELECT entry_id FROM artifact_space_fts WHERE artifact_space_fts MATCH 'repairproof'"))
    .toEqual([{ entry_id: entryID }])
  expect(ArtifactSpace.get(entryID)).toMatchObject({ pinnedAt: time, ownerID: turn.session.id })
  Database.close()
  expect(inspectDatabaseHealth().status).toBe("healthy")
})
