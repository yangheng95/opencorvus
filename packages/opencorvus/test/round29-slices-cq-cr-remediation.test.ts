import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "node:os"
import { execFileSync } from "node:child_process"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { Identifier } from "@/id/id"
import { timelineOrderKey } from "@/timeline/order"
import {
  importSessionFromFile,
  ImportDeletedSessionFencedError,
  remapSessionSnapshotIDs,
} from "@/cli/cmd/import"
import { FormatError } from "@/cli/error"
import { CodeIntelTool } from "@/tool/code-intel"
import { LspManager } from "@/lsp/manager"
import { Server } from "@/server/server"
import { SessionDeletionFenceError } from "@/session/deletion-authority"

async function createTempGitWorkspace(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(tmpdir(), `oc-r29-${prefix}-`))
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir })
  execFileSync("git", ["config", "user.email", "r29@example.com"], { cwd: dir })
  execFileSync("git", ["config", "user.name", "R29 Audit"], { cwd: dir })
  await fs.writeFile(path.join(dir, "README.md"), "# R29\n", "utf8")
  execFileSync("git", ["add", "."], { cwd: dir })
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir })
  return dir
}

describe("Round 29 (Slices CQ & CR) backend remediation", () => {
  test("CQ-01: remapSessionSnapshotIDs remaps copySources, AssistantDiagnostics, and user extra refs, and passes full fork -> import --new-id -> rollout replay", async () => {
    const projectDir = await createTempGitWorkspace("cq01-import")
    const project = { path: projectDir }
    try {
    const origSessionID = Identifier.descending("session")
    const origUserID = Identifier.ascending("message")
    const origAssistantID = Identifier.ascending("message")
    const origFollowupID = Identifier.ascending("message")
    const origUserPartID = Identifier.ascending("part")
    const origToolPartID = Identifier.ascending("part")
    const origTextPartID = Identifier.ascending("part")
    const origFollowupPartID = Identifier.ascending("part")
    const provenancePartID = Identifier.ascending("part")
    const now = Date.now()
    const fakeSha = "a".repeat(64)

    const remapped = remapSessionSnapshotIDs({
      schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
      info: {
        id: origSessionID,
        slug: "cq01-unit",
        version: "0.3.17",
        projectID: "proj_unit",
        directory: project.path,
        title: "CQ-01 Unit",
        kind: "assistant",
        time: { created: now, updated: now + 5 },
      },
      messages: [
        {
          info: {
            id: origUserID,
            sessionID: origSessionID,
            role: "user",
            author: "user",
            time: { created: now },
            agent: "work",
            model: { providerID: "mock", modelID: "mock" },
            orderKey: timelineOrderKey({ domain: "message", time: now, id: origUserID }),
            copySources: [
              {
                partID: origUserPartID,
                sources: [
                  {
                    sessionID: "ses_origin",
                    messageID: "msg_origin",
                    partID: provenancePartID,
                    sha256: fakeSha,
                  },
                ],
              },
            ],
          },
          parts: [
            {
              id: origUserPartID,
              sessionID: origSessionID,
              messageID: origUserID,
              type: "text",
              text: "Copied prompt",
              orderKey: timelineOrderKey({ domain: "part", time: now, id: origUserPartID }),
            },
          ],
        },
        {
          info: {
            id: origAssistantID,
            sessionID: origSessionID,
            role: "assistant",
            author: "assistant",
            parentID: origUserID,
            acceptedInputMessageIDs: [origUserID],
            modelID: "mock",
            providerID: "mock",
            mode: "work",
            agent: "work",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: now + 1, completed: now + 2 },
            finish: "error",
            failureOccurrence: {
              occurrence_id: "occ_cq01",
              session_id: origSessionID,
              assistant_message_id: origAssistantID,
              category: "provider",
              retryable: false,
              code: "provider_error",
              message: "upstream failed",
              recorded_at: now + 2,
            },
            copySources: [
              {
                partID: origToolPartID,
                sources: [
                  {
                    sessionID: "ses_origin",
                    messageID: "msg_origin_asst",
                    partID: provenancePartID,
                    sha256: fakeSha,
                  },
                ],
              },
              {
                partID: origTextPartID,
                sources: [
                  {
                    sessionID: "ses_origin",
                    messageID: "msg_origin_asst",
                    partID: provenancePartID,
                    sha256: fakeSha,
                  },
                ],
              },
              {
                field: "diagnostics",
                sources: [
                  {
                    sessionID: "ses_origin",
                    messageID: "msg_origin_asst",
                    parentID: "msg_origin_user",
                    sha256: fakeSha,
                  },
                ],
              },
            ],
            orderKey: timelineOrderKey({ domain: "message", time: now + 1, id: origAssistantID }),
          },
          parts: [
            {
              id: origToolPartID,
              sessionID: origSessionID,
              messageID: origAssistantID,
              type: "tool",
              callID: "call_cq01",
              tool: "read",
              state: {
                status: "completed",
                input: { filePath: "a.txt" },
                output: "hello",
                title: "read a.txt",
                metadata: {},
                time: { start: now + 1, end: now + 2 },
              },
              orderKey: timelineOrderKey({ domain: "part", time: now + 1, id: origToolPartID }),
            },
            {
              id: origTextPartID,
              sessionID: origSessionID,
              messageID: origAssistantID,
              type: "text",
              text: "Copied reply",
              orderKey: timelineOrderKey({ domain: "part", time: now + 2, id: origTextPartID }),
            },
          ],
        },
        {
          info: {
            id: origFollowupID,
            sessionID: origSessionID,
            role: "user",
            author: "hook",
            time: { created: now + 3 },
            agent: "work",
            model: { providerID: "mock", modelID: "mock" },
            extra: {
              stop_hook: {
                origin_user_message_id: origUserID,
                blocked_message_id: origAssistantID,
                attempt: 1,
                hook_name: "check",
                reason: "verify",
              },
            },
            orderKey: timelineOrderKey({ domain: "message", time: now + 3, id: origFollowupID }),
          },
          parts: [
            {
              id: origFollowupPartID,
              sessionID: origSessionID,
              messageID: origFollowupID,
              type: "text",
              text: "Hook follow-up",
              orderKey: timelineOrderKey({ domain: "part", time: now + 3, id: origFollowupPartID }),
            },
          ],
        },
      ],
    } as any)

    const [u1, a1, u2] = remapped.messages
    expect(remapped.info.id).not.toBe(origSessionID)
    expect(u1!.info.copySources).toEqual([
      {
        partID: u1!.parts[0]!.id,
        sources: [
          {
            sessionID: "ses_origin",
            messageID: "msg_origin",
            partID: provenancePartID,
            sha256: fakeSha,
          },
        ],
      },
    ])
    expect(a1!.info.role).toBe("assistant")
    if (a1!.info.role === "assistant") {
      expect(a1!.info.failureOccurrence?.session_id).toBe(remapped.info.id)
      expect(a1!.info.failureOccurrence?.assistant_message_id).toBe(a1!.info.id)
      expect(a1!.info.copySources).toEqual([
        {
          partID: a1!.parts[0]!.id,
          sources: [
            {
              sessionID: "ses_origin",
              messageID: "msg_origin_asst",
              partID: provenancePartID,
              sha256: fakeSha,
            },
          ],
        },
        {
          partID: a1!.parts[1]!.id,
          sources: [
            {
              sessionID: "ses_origin",
              messageID: "msg_origin_asst",
              partID: provenancePartID,
              sha256: fakeSha,
            },
          ],
        },
        {
          field: "diagnostics",
          sources: [
            {
              sessionID: "ses_origin",
              messageID: "msg_origin_asst",
              parentID: "msg_origin_user",
              sha256: fakeSha,
            },
          ],
        },
      ])
    }
    expect((u2!.info as any).extra?.stop_hook).toMatchObject({
      origin_user_message_id: u1!.info.id,
      blocked_message_id: a1!.info.id,
    })

    // End-to-end DB round trip: fork (creates real copySources) -> snapshot -> remap --new-id -> importSnapshot -> rollout export -> rollout import
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Instance.ensureRegistered()
        const base = await Session.create({ kind: "assistant", title: "CQ-01 base" })
        const userMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: base.id,
          role: "user",
          author: "user",
          time: { created: Date.now() },
          agent: "work",
          model: { providerID: "mock", modelID: "mock" },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: base.id,
          messageID: userMsg.id,
          type: "text",
          text: "Original user message",
        })
        const asstBase = {
          id: Identifier.ascending("message"),
          sessionID: base.id,
          role: "assistant" as const,
          author: "assistant" as const,
          parentID: userMsg.id,
          acceptedInputMessageIDs: [userMsg.id],
          modelID: "mock",
          providerID: "mock",
          mode: "work",
          agent: "work",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 10, input: 5, output: 5, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() + 1 },
        }
        const asstMsg = await Session.updateMessage(asstBase)
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: base.id,
          messageID: asstMsg.id,
          type: "text",
          text: "Original assistant reply",
        })
        await Session.updateMessage({
          ...asstBase,
          time: { created: asstBase.time.created, completed: asstBase.time.created + 1 },
          finish: "stop",
        })

        const forked = await Session.fork({ sessionID: base.id })
        const forkedInfo = await Session.get(forked.id)
        const forkedMessages = await Session.messages({ sessionID: forked.id })
        expect(forkedMessages.some((m) => (m.info.copySources?.length ?? 0) > 0)).toBe(true)

        const remappedFork = remapSessionSnapshotIDs({
          schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
          info: forkedInfo,
          messages: forkedMessages,
        } as any)
        await Session.importSnapshot(remappedFork as any)

        // Rollout export & replay into a brand-new empty session MUST succeed cleanly
        const jsonl = await SessionEventLog.exportJsonl(remappedFork.info.id)
        expect(jsonl.trim().length).toBeGreaterThan(0)
        const target = await Session.create({ kind: "assistant", title: "CQ-01 replay target" })
        const replayed = await SessionEventLog.importJsonl(target.id, jsonl)
        expect(replayed.length).toBeGreaterThan(0)
        const targetMessages = await Session.messages({ sessionID: target.id })
        expect(targetMessages.length).toBe(forkedMessages.length)

        // Admission guard: a snapshot with stale copySources[].partID is rejected directly by Session.importSnapshot
        const corrupt = remapSessionSnapshotIDs({
          schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
          info: forkedInfo,
          messages: forkedMessages,
        } as any)
        const firstCopyMsg = corrupt.messages.find((m: any) =>
          m.info.copySources?.some((s: any) => "partID" in s),
        )!
        const stalePartID = Identifier.ascending("part")
        ;(firstCopyMsg.info.copySources as any[])[0].partID = stalePartID
        expect(() => Session.importSnapshot(corrupt as any)).toThrow(
          `Copied Part ${stalePartID} does not belong to message ${firstCopyMsg.info.id}`,
        )
      },
    })
    } finally {
      await Instance.disposeAll()
      await fs.rm(projectDir, { recursive: true, force: true })
    }
  }, 30_000)

  test("CQ-02: ImportDeletedSessionFencedError recommends --new-id and rollout transfer without false 'has no remap option' claim", async () => {
    const projectDir = await createTempGitWorkspace("cq02-deleted")
    const project = { path: projectDir }
    try {
    const snapshotFile = path.join(project.path, "cq02-deleted.json")
    let deletedSessionID = ""

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "assistant", title: "CQ-02 deleted session" })
        deletedSessionID = session.id
        const snapshot = {
          schemaVersion: Session.SNAPSHOT_SCHEMA_VERSION,
          info: await Session.get(session.id),
          messages: [],
        }
        await fs.writeFile(snapshotFile, JSON.stringify(snapshot, null, 2), "utf8")
        const archived = await Session.setArchived({ sessionID: session.id, time: Date.now() })
        const delRes = await Server.App().request(
          `http://127.0.0.1/session/${encodeURIComponent(session.id)}?directory=${encodeURIComponent(project.path)}&expectedArchivedAt=${archived.time.archived}`,
          { method: "DELETE" },
        )
        expect(delRes.status).toBe(200)
      },
    })

    let caught: unknown
    try {
      await importSessionFromFile(snapshotFile, project.path)
    } catch (error) {
      caught = error
    }
    expect(ImportDeletedSessionFencedError.isInstance(caught)).toBe(true)
    expect((caught as Error).cause).toBeInstanceOf(SessionDeletionFenceError)
    const formatted = FormatError(caught)
    expect(formatted).toContain(deletedSessionID)
    expect(formatted).toContain("--new-id")
    expect(formatted).toContain("opencorvus session rollout")
    expect(formatted).toContain("opencorvus session import-rollout")

    // Re-importing the exact same deleted snapshot with --new-id succeeds cleanly
    const reimportedID = await importSessionFromFile(snapshotFile, project.path, { newID: true })
    expect(reimportedID).not.toBe(deletedSessionID)
    expect(reimportedID.startsWith("ses_")).toBe(true)
    } finally {
      await Instance.disposeAll()
      await fs.rm(projectDir, { recursive: true, force: true })
    }
  }, 30_000)

  test("CQ-03: embedded TypeScript code_intel supports cross-file references (without tsconfig.json) and document_symbols with 1-based ranges", async () => {
    const root = await createTempGitWorkspace("cq03-lsp")
    try {
      await fs.writeFile(
        path.join(root, "math.ts"),
        [
          "export function harvest(count: number): number {",
          "  return count * 2",
          "}",
          "",
          "export class Orchard {",
          "  pick(): number {",
          "    return harvest(1)",
          "  }",
          "}",
          "",
        ].join("\n"),
        "utf8",
      )
      await fs.writeFile(
        path.join(root, "use.ts"),
        ['import { harvest } from "./math"', 'export const total = "🍐" + String(harvest(3))', ""].join("\n"),
        "utf8",
      )

      await Instance.provide({
        directory: root,
        fn: async () => {
          await Instance.ensureRegistered()
          const session = await Session.create({ kind: "assistant", title: "CQ-03 LSP" })
          const tool = await CodeIntelTool.init()
          const ctx = {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            agent: "work",
            abort: new AbortController().signal,
            messages: [],
            metadata: () => undefined,
            ask: async () => undefined,
            executionAuthority: {
              kind: "conversation" as const,
              sessionID: session.id,
              projectID: Instance.project.id,
              directory: root,
            },
          }

          // Line 2 of use.ts: `export const total = "🍐" + String(harvest(3))`
          // UTF-16 column of `harvest` (1-based): `"🍐"` is 4 UTF-16 units -> `harvest` starts at col 36
          const line2 = 'export const total = "🍐" + String(harvest(3))'
          const harvestCol = line2.indexOf("harvest") + 1
          const refsResult = await tool.execute(
            { action: "references", filePath: "use.ts", line: 2, character: harvestCol },
            ctx as any,
          )
          expect(refsResult.metadata.serverID).toBe("ts")
          expect(refsResult.output).toContain("LSP server: ts")
          expect(refsResult.output).toContain("Action: references (1-based coordinates)")
          const refsJson = JSON.parse(refsResult.output.split("\n\n").slice(1).join("\n\n")) as Array<{
            file: string
            range: { start: { line: number; character: number } }
          }>
          expect(refsJson.some((item) => item.file === "math.ts" && item.range.start.line === 1)).toBe(true)
          expect(refsJson.some((item) => item.file === "math.ts" && item.range.start.line === 7)).toBe(true)
          expect(refsJson.some((item) => item.file === "use.ts" && item.range.start.line === 2)).toBe(true)

          const docSymbolsResult = await tool.execute(
            { action: "document_symbols", filePath: "math.ts" },
            ctx as any,
          )
          expect(docSymbolsResult.metadata.serverID).toBe("ts")
          expect(docSymbolsResult.output).toContain("LSP server: ts")
          expect(docSymbolsResult.output).toContain("Action: document_symbols (1-based coordinates)")
          const symbolsJson = JSON.parse(docSymbolsResult.output.split("\n\n").slice(1).join("\n\n")) as Array<{
            name: string
            range: { start: { line: number } }
            children?: Array<{ name: string; range: { start: { line: number } } }>
          }>
          const harvestSym = symbolsJson.find((sym) => sym.name === "harvest")
          const orchardSym = symbolsJson.find((sym) => sym.name === "Orchard")
          expect(harvestSym?.range.start.line).toBe(1)
          expect(orchardSym?.range.start.line).toBe(5)
          expect(orchardSym?.children?.some((child) => child.name === "pick" && child.range.start.line === 6)).toBe(true)
        },
      })
    } finally {
      await Instance.disposeAll()
      await fs.rm(root, { recursive: true, force: true })
    }
  }, 30_000)
})
