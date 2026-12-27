import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import yargs from "yargs"
import {
  workLedgerItemPinTarget,
  WorkLedgerMissionRow,
  WorkLedgerTaskRow,
  WorkLedgerChatRow,
} from "@opencorvus-ai/transport-protocol"
import { ArtifactSpace } from "@/artifact-space"
import { backfillArtifactSpaceSqlite, populateArtifactSpaceFtsSqlite } from "@/artifact-space/backfill"
import { buildWorkLedgerListQuery, renderLedgerRow } from "@/cli/cmd/ledger"
import { parseCliCursorTimestamp, parseCliPageLimit } from "@/cli/cmd/attach-options"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { ProjectTable } from "@/project/project.sql"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { hasMeaningfulPromptParts } from "@/session/prompt/schema"
import { Database, eq } from "@/storage/db"
import { publishTaskArtifactProjectFiles } from "@/task-artifact/store"
import { listWorkLedger, workLedgerProjectDisplayTitle } from "@/work-ledger/projection"
import { createTask } from "./fixture/conversation-artifact"
import { tmpdir } from "./fixture/fixture"

afterEach(async () => {
  await Instance.disposeAll()
})

describe("Harness Slices Y-Z backend, CLI, and protocol remediation", () => {
  test(
    "Y-01: POST /session/:id/message rejects empty and whitespace-only text parts before execution while preserving valid text and file-only prompts",
    async () => {
      expect(hasMeaningfulPromptParts([])).toBe(false)
      expect(hasMeaningfulPromptParts([{ type: "text", text: "" }])).toBe(false)
      expect(hasMeaningfulPromptParts([{ type: "text", text: "   \t\n  " }])).toBe(false)
      expect(hasMeaningfulPromptParts([{ type: "text", text: "  hello  " }])).toBe(true)
      expect(
        hasMeaningfulPromptParts([
          { type: "file", mime: "text/plain", url: "data:text/plain;base64,aGVsbG8=", filename: "note.txt" },
        ]),
      ).toBe(true)

      await using tmp = await tmpdir({ git: true })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Blank Guard Check" })
          const app = Server.App()
          const query = `?directory=${encodeURIComponent(tmp.path)}`

          for (const parts of [[], [{ type: "text", text: "" }], [{ type: "text", text: "   \n\t " }]]) {
            const response = await app.request(`/session/${session.id}/message${query}`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                messageID: Identifier.ascending("message"),
                parts,
              }),
            })
            expect(response.status).toBe(400)
            const body = (await response.json()) as {
              success?: boolean
              error?: Array<{ path?: string[]; message?: string }>
            }
            expect(body.success).toBe(false)
            expect(body.error?.some((issue) => issue.path?.includes("parts"))).toBe(true)
          }
        },
      })
    },
    20_000,
  )

  test("Y-02 & Y-05: ledger list/archive forward explicit --dir and mission list validates --limit and --cursor-updated strictly", async () => {
    expect(
      buildWorkLedgerListQuery(
        { dir: "D:/workspace/alpha", search: "draft", limit: 20 },
        { directory: "D:/workspace/alpha" },
      ),
    ).toEqual({
      directory: "D:/workspace/alpha",
      search: "draft",
      limit: 20,
      cursorUpdated: undefined,
      cursorPinned: undefined,
      cursorRowKey: undefined,
    })

    expect(buildWorkLedgerListQuery({ search: "global" }, { directory: "D:/workspace/alpha" }).directory).toBeUndefined()

    const parseMissionListArgs = async (argv: string[]) => {
      let failureMessage: string | undefined
      const parser = yargs(argv)
        .exitProcess(false)
        .command({
          command: "list",
          builder: (y) =>
            y
              .option("limit", {
                type: "string",
                requiresArg: true,
                coerce: (raw: unknown) => parseCliPageLimit(raw, "--limit"),
              })
              .option("cursor-updated", {
                type: "string",
                requiresArg: true,
                coerce: (raw: unknown) => parseCliCursorTimestamp(raw, "--cursor-updated"),
              }),
          handler: () => {},
        })
        .fail((msg, err) => {
          failureMessage = err?.message || msg
        })
      const parsed = await parser.parseAsync()
      return { parsed, failureMessage }
    }

    const missingLimit = await parseMissionListArgs(["list", "--limit"])
    expect(missingLimit.failureMessage).toContain("limit")

    const scientificLimit = await parseMissionListArgs(["list", "--limit", "1e0"])
    expect(scientificLimit.failureMessage).toContain("--limit")

    const validLimit = await parseMissionListArgs(["list", "--limit", "25", "--cursor-updated", "1798339230125"])
    expect(validLimit.failureMessage).toBeUndefined()
    expect(validLimit.parsed.limit).toBe(25)
    expect(validLimit.parsed.cursorUpdated).toBe(1798339230125)
  })

  test(
    "Y-03: committed catalog Task Artifact snapshot projects live into Artifact Space and survives derived-index rebuild with pins intact",
    async () => {
      await using tmp = await tmpdir({ git: true })
      await fs.writeFile(path.join(tmp.path, "y.txt"), "HELLO", "utf8")

      const fixture = await createTask(tmp.path, "Catalog Snapshot Delivery")
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const publication = await publishTaskArtifactProjectFiles({
            scope: fixture.scope,
            source: { kind: "current_task_project" },
            files: [{ path: "y.txt", mediaType: "text/plain" }],
          })
          expect(publication.artifacts.length).toBe(1)

          const live = ArtifactSpace.list({
            directory: tmp.path,
            ownerKind: "task",
            search: "y.txt",
          })
          expect(live.items.length).toBe(1)
          expect(live.items[0]?.ownerID).toBe(fixture.taskID)
          expect(live.items[0]?.title).toBe("y.txt")
          expect(live.items[0]?.byteSize).toBe(5)
          expect(live.items[0]?.sourceKind).toBe("task_resource")

          const entryID = live.items[0]!.id
          ArtifactSpace.setPin({ entryID, projectID: Instance.project.id, directory: tmp.path, pinned: true })

          Database.transaction(() => {
            const sqlite = Database.Client().$client
            backfillArtifactSpaceSqlite(sqlite)
            sqlite.exec("DELETE FROM artifact_space_fts")
            populateArtifactSpaceFtsSqlite(sqlite)
          })

          const rebuilt = ArtifactSpace.list({
            directory: tmp.path,
            ownerKind: "task",
            search: "y.txt",
          })
          expect(rebuilt.items.length).toBe(1)
          expect(rebuilt.items[0]?.id).toBe(entryID)
          expect(rebuilt.items[0]?.pinned).toBe(true)
        },
      })
    },
    20_000,
  )

  test(
    "Y-04 & Y-07: OpenAPI publishes dynamic artifact-read media types and typed Work Ledger item pin contracts",
    async () => {
      await using tmp = await tmpdir({ git: true })
      const missionRow = WorkLedgerMissionRow.parse({
        kind: "mission",
        id: "draft-abc123",
        missionID: "draft-abc123",
        sessionID: "ses_abc123",
        title: "Mission Pin Target",
        directory: tmp.path,
        created: 1,
        started: 1,
        updated: 2,
        pinned: false,
        interruptible: true,
        outcome: null,
        productPillar: "work",
        taskStats: { total: 0, running: 0, inactive: 0 },
        pendingInteractions: 0,
        tasks: [],
      })
      const taskRow = WorkLedgerTaskRow.parse({
        kind: "task",
        id: "tsk_abc123",
        title: "Task Pin Target",
        description: "Desc",
        directory: tmp.path,
        created: 1,
        started: 1,
        updated: 2,
        pinned: false,
        cancellationStatus: "none",
        activityStatus: "inactive",
        priority: "normal",
        source: "user",
        productPillar: "work",
        pendingInteractions: 0,
      })
      const chatRow = WorkLedgerChatRow.parse({
        kind: "chat",
        experience: "chat",
        id: "ses_chat123",
        sessionID: "ses_chat123",
        title: "Chat Pin Target",
        directory: tmp.path,
        created: 1,
        started: 1,
        updated: 2,
        pinned: false,
        status: "idle",
      })
      expect(workLedgerItemPinTarget(missionRow)).toEqual({ kind: "mission", itemID: "ses_abc123" })
      expect(workLedgerItemPinTarget(taskRow)).toEqual({ kind: "task", itemID: "tsk_abc123" })
      expect(workLedgerItemPinTarget(chatRow)).toEqual({ kind: "chat", itemID: "ses_chat123" })

      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          const app = Server.App()
          const docResponse = await app.request("/doc")
          expect(docResponse.status).toBe(200)
          const doc = (await docResponse.json()) as {
            paths: Record<
              string,
              Record<
                string,
                {
                  parameters?: Array<{ name?: string; description?: string }>
                  responses?: Record<string, { content?: Record<string, unknown>; headers?: Record<string, unknown> }>
                }
              >
            >
          }

          const artifactReadOp = doc.paths["/task/{taskID}/artifact-read"]?.post
          expect(artifactReadOp?.responses?.["200"]?.content?.["application/octet-stream"]).toBeDefined()
          expect(artifactReadOp?.responses?.["200"]?.content?.["*/*"]).toBeDefined()
          expect(artifactReadOp?.responses?.["200"]?.headers?.["Content-Type"]).toBeDefined()

          const pinOp = doc.paths["/work-ledger/item/{kind}/{itemID}/pin"]?.patch
          const itemIDParam = pinOp?.parameters?.find((param) => param.name === "itemID")
          expect(itemIDParam?.description).toContain("sessionID")

          const badMissionPin = await app.request(
            `/work-ledger/item/mission/draft-abc123/pin?directory=${encodeURIComponent(tmp.path)}`,
            {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ pinned: true }),
            },
          )
          expect(badMissionPin.status).toBe(400)
          const badBody = (await badMissionPin.json()) as { error?: Array<{ message?: string }> }
          expect(badBody.error?.[0]?.message).toContain("sessionID")
        },
      })
    },
    20_000,
  )

  test(
    "Y-06 & Y-08: Artifact Space punctuated substring search keeps matching hyphenated owner prefixes and unnamed projects show directory names in Work Ledger",
    async () => {
      await using tmp = await tmpdir({ git: true })
      const dirName = path.basename(tmp.path)

      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          Database.use((db) => {
            db.update(ProjectTable).set({ name: null }).where(eq(ProjectTable.id, Instance.project.id)).run()
          })

          expect(workLedgerProjectDisplayTitle(null, tmp.path, Instance.project.id)).toBe(dirName)
          expect(workLedgerProjectDisplayTitle("Custom Label", tmp.path, Instance.project.id)).toBe("Custom Label")

          const ledger = await listWorkLedger({ directory: tmp.path })
          const projectRow = ledger.rows.find((row) => row.kind === "project")
          expect(projectRow?.kind).toBe("project")
          expect(projectRow?.title).toBe(dirName)
          expect(renderLedgerRow(projectRow!)[0]).toContain(dirName)

          const session = await Session.create({ kind: "assistant", title: "Phoenix-992" })
          const messageID = Identifier.ascending("message")
          const now = Date.now()
          Database.transaction((db) => {
            const { MessageTable, InteractiveArtifactTable } = require("@/session/session.sql") as typeof import("@/session/session.sql")
            db.insert(MessageTable)
              .values({
                id: messageID,
                session_id: session.id,
                time_created: now,
                time_updated: now,
                data: {
                  role: "assistant",
                  time: { created: now, completed: now },
                  parentID: Identifier.ascending("message"),
                  modelID: "deepseek-flash",
                  providerID: "deepseek",
                  mode: "chat",
                  agent: "chat",
                  path: { cwd: tmp.path, root: tmp.path },
                  cost: 0,
                  tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
                },
              })
              .run()
            const artifactID = Identifier.ascending("artifact")
            db.insert(InteractiveArtifactTable)
              .values({
                id: artifactID,
                session_id: session.id,
                message_id: messageID,
                tool_call_id: "call_phoenix_y06",
                renderer: "html",
                title: "Astra Y alpha",
                version: 1,
                schema_version: 1,
                payload: { html: "<p>Phoenix</p>" },
                time_created: now,
                time_updated: now,
              })
              .run()
            ArtifactSpace.syncMessageInTransaction(db, messageID)
          })

          for (const query of ["Phoenix", "Phoenix-", "Phoenix-9", "Phoenix-99", "Phoenix-992", "hoenix", "hoenix-992"]) {
            const result = ArtifactSpace.list({ directory: tmp.path, search: query })
            expect(result.items.length).toBe(1)
            expect(result.facets.total).toBe(1)
          }
          const miss = ArtifactSpace.list({ directory: tmp.path, search: "Phoenix-999" })
          expect(miss.items.length).toBe(0)
          expect(miss.facets.total).toBe(0)
        },
      })
    },
    20_000,
  )
})
