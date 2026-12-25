import { afterEach, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { createHash } from "node:crypto"
import { ArtifactSpace } from "../src/artifact-space"
import { interactiveSpaceEntryID } from "../src/artifact-space/classify"
import { rightSidebarConversationMetadata } from "../src/chat/identity"
import { insertEngineArtifact, patchEngineArtifact } from "../src/engine/artifact"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { Identifier } from "../src/id/id"
import {
  insertInteractiveArtifactInTransaction,
  interactivePublicationID,
  prepareInteractiveArtifactRecord,
  publishInteractiveArtifact,
} from "../src/interactive-artifact/persist"
import type { InteractiveArtifactPayload } from "../src/interactive-artifact/schema"
import { Instance } from "../src/project/instance"
import { ProtocolEventTable } from "../src/protocol/protocol.sql"
import { Session } from "../src/session"
import { AttachmentStore } from "../src/storage/attachment-store"
import { Database, NotFoundError, sql } from "../src/storage/db"
import { reconcileDerivedIndexesInTransaction } from "../src/storage/derived-index"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=",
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

  const page1 = ArtifactSpace.list({ limit: 2 })
  expect(page1.items).toHaveLength(2)
  expect(page1.items[0]!.id).toBe(codeEntryID)
  expect(page1.items[0]!.pinned).toBe(true)
  expect(page1.nextCursor).not.toBeNull()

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
            { url: pptx.url, mime: pptx.mime, filename: pptx.filename, size: pptx.size },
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
            { url: pptx.url, mime: pptx.mime, filename: pptx.filename, size: pptx.size },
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

  // Pin live doc, wipe derived tables, and verify deterministic rebuild restores entries + FTS + pin.
  const liveEntryID = interactiveSpaceEntryID(liveTurn.session.id, liveDoc.id)
  ArtifactSpace.setPin({
    entryID: liveEntryID,
    projectID: liveTurn.projectID,
    directory: project.path,
    pinned: true,
  })

  Database.immediateTransaction((db) => {
    db.run(sql`DELETE FROM artifact_space_entry`)
  })
  expect(ArtifactSpace.list().items).toHaveLength(0)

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

  // Archive hides entry by default and reveals with includeArchived; unarchive restores it.
  await Instance.provide({
    directory: first.path,
    fn: () => Session.setArchived({ sessionID: turn.session.id, time: Date.now() }),
  })
  expect(ArtifactSpace.list().items).toHaveLength(0)
  const archivedList = ArtifactSpace.list({ includeArchived: true })
  expect(archivedList.items.map((item) => item.id)).toEqual([docEntryID])
  expect(archivedList.items[0]!.archived).not.toBeNull()

  await Instance.provide({
    directory: first.path,
    fn: () => Session.setArchived({ sessionID: turn.session.id, time: null }),
  })
  expect(ArtifactSpace.list().items.map((item) => item.id)).toEqual([docEntryID])

  // Conflicting projectID + directory returns empty page rather than leaking cross-project data.
  const otherTurn = await createAssistantTurn(second.path, { title: "Other Project" })
  expect(ArtifactSpace.list({ projectID: turn.projectID, directory: second.path }).items).toHaveLength(0)
  expect(otherTurn.projectID).not.toBe(turn.projectID)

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
  expect(ArtifactSpace.list({ ownerKind: "task" }).items.map((item) => item.title)).toEqual(["report-v1.csv"])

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

  // Soft-delete the task via protocol_event task.deleted -> excluded from list, get, pin, and pruned on FTS rebuild.
  Database.immediateTransaction((db) => {
    db.insert(ProtocolEventTable)
      .values({
        kind: "fact",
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
  expect(ArtifactSpace.list({ ownerKind: "task" }).items).toHaveLength(0)
  expect(() => ArtifactSpace.get(taskEntryID)).toThrow(NotFoundError)
  expect(() =>
    ArtifactSpace.setPin({ entryID: taskEntryID, projectID: turn.projectID, directory: first.path, pinned: true }),
  ).toThrow(NotFoundError)

  const sqlite = (Database.Client() as unknown as { $client: SQLite }).$client
  Database.immediateTransaction(() => {
    reconcileDerivedIndexesInTransaction(sqlite, { forceNames: new Set(["artifact_space_fts"]) })
  })
  const rawAfterPrune = Database.use((db) =>
    db.all<{ id: string }>(sql`SELECT id FROM artifact_space_entry WHERE id = ${taskEntryID}`),
  )
  expect(rawAfterPrune).toHaveLength(0)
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
        mode: "work",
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
            metadata: {},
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
  expect(forkEntry.sourceDownload?.kind).toBe("attachment")
  if (forkEntry.sourceDownload?.kind === "attachment") {
    expect(forkEntry.sourceDownload.filename).toBe("Policy-Memo.docx")
  }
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
        mode: "subagent",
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

      const sideChatSession = await Session.create({
        kind: "assistant",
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
        mode: "chat",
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
  expect(ArtifactSpace.list().items).toHaveLength(0)
  expect(ArtifactSpace.list({ includeArchived: true }).items).toHaveLength(2)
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

  // Soft-deleting the root session hides both child/side-chat artifacts and prunes entries + orphaned pin on rebuild.
  Database.immediateTransaction((db) => {
    db.insert(ProtocolEventTable)
      .values({
        kind: "fact",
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
  expect(ArtifactSpace.list().items).toHaveLength(0)
  expect(() => ArtifactSpace.get(subagentEntryID)).toThrow(NotFoundError)

  Database.immediateTransaction(() => {
    reconcileDerivedIndexesInTransaction(sqlite, { forceNames: new Set(["artifact_space_fts"]) })
  })
  const remainingPins = Database.use((db) =>
    db.all<{ entry_id: string }>(sql`SELECT entry_id FROM artifact_space_pin WHERE entry_id = ${subagentEntryID}`),
  )
  expect(remainingPins).toHaveLength(0)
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
