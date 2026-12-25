import { afterEach, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import { createHash } from "node:crypto"
import { ArtifactSpace } from "../src/artifact-space"
import { interactiveSpaceEntryID } from "../src/artifact-space/classify"
import { rightSidebarConversationMetadata } from "../src/chat/identity"
import { insertEngineArtifact } from "../src/engine/artifact"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { Identifier } from "../src/id/id"
import {
  insertInteractiveArtifactInTransaction,
  prepareInteractiveArtifactRecord,
  publishInteractiveArtifact,
} from "../src/interactive-artifact/persist"
import type { InteractiveArtifactPayload } from "../src/interactive-artifact/schema"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { AttachmentStore } from "../src/storage/attachment-store"
import { Database, sql } from "../src/storage/db"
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
