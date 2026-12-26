import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "@/project/instance"
import * as TypeScriptService from "@/lsp/typescript-service"
import { Memory } from "@/memory"
import { envelopeInTransaction, writeEnvelope } from "@/memory/project/document-store"
import { Database, sql } from "@/storage/db"
import { reconcileDerivedIndexesInTransaction } from "@/storage/derived-index"
import { evaluateHabitGuardEligibility, foreignTurnEntityReferences } from "@/session/habit-guard"
import { tmpdir } from "./fixture/fixture"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  TypeScriptService.disposeAll()
  await resetMemoryDatabase()
})

describe("Phase 2D real-machine QA remediation contracts", () => {
  test("F-02: TypeScript service resolves physical lib.*.d.ts and produces zero false errors on standard library usage", async () => {
    const resolved = TypeScriptService.resolveDefaultLibDir()
    expect(resolved).toBeDefined()
    expect(await fs.stat(path.join(resolved!, "lib.es5.d.ts"))).toBeDefined()

    // Explicit missing candidate directories return undefined cleanly.
    await using empty = await tmpdir()
    expect(TypeScriptService.resolveDefaultLibDir([empty.path])).toBeUndefined()

    await using project = await tmpdir()
    const validFile = path.join(project.path, "valid.ts")
    const source = [
      "export async function sumLengths(items: string[]): Promise<number> {",
      "  const lengths = items.map((item) => item.length)",
      "  const total = lengths.reduce((acc, value) => acc + value, 0)",
      "  console.log('total:', total)",
      "  return total",
      "}",
    ].join("\n")
    await fs.writeFile(validFile, source)

    expect(TypeScriptService.diagnostics(project.path, validFile)).toEqual([])

    const invalidFile = path.join(project.path, "invalid.ts")
    await fs.writeFile(invalidFile, "export const wrong: number = 'not-a-number'\n")
    expect(TypeScriptService.diagnostics(project.path, invalidFile)).toMatchObject([
      { line: 1, code: 2322, severity: "error", source: "ts" },
    ])
  })

  test("F-16: memory_fts live writes and derived-index rebuilds both exclude host-owned project_context envelopes", async () => {
    await using project = await memoryProject("f16-memory-fts-consistency")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const projectID = Instance.project.id
        // Initialize and update host-owned Project MEMORY.MD (kind = project_context).
        Database.immediateTransaction((db) => {
          const env = envelopeInTransaction(db, projectID)
          writeEnvelope(db, projectID, {
            ...env,
            revision: env.revision + 1,
            markdown: "# Project Notes\nUniqueHostEnvelopeMarker\n",
            tokenCount: 12,
            timeUpdated: Date.now(),
          })
        })

        // Write one ordinary searchable fact memory.
        const saved = Memory.writeFile({
          projectId: projectID,
          title: "Build Policy",
          source: "user_explicit",
          kind: "fact",
          content: "Always run focused verification before committing SearchableFactMarker.",
        })

        const readIndexedChunkIDs = () =>
          Database.use((db) =>
            db.all<{ chunk_id: string }>(
              sql`SELECT chunk_id FROM memory_fts WHERE project_id = ${projectID} ORDER BY chunk_id ASC`,
            ),
          ).map((row) => row.chunk_id)

        const beforeRebuild = readIndexedChunkIDs()
        expect(beforeRebuild.length).toBe(1)
        expect(saved.id).toBeDefined()

        // Full derived-index rebuild must match live write semantics identically.
        Database.immediateTransaction(() => {
          reconcileDerivedIndexesInTransaction(Database.Client().$client, {
            forceNames: new Set(["memory_fts"]),
          })
        })
        const afterRebuild = readIndexedChunkIDs()
        expect(afterRebuild).toEqual(beforeRebuild)
      },
    })
  })

  test("R2-02: habit-guard skips already-accepted Mission turns and rejects flags referencing foreign Mission/Message IDs", () => {
    expect(
      evaluateHabitGuardEligibility({
        mode: "enforce",
        session: { kind: "mission", parentID: null },
        message: { error: undefined, summary: undefined, finish: "stop" },
        aborted: false,
        isLastStep: false,
        committedToolControl: false,
        replyText: "Mission M1 accepted with all criteria verified.",
        isReplay: false,
        waitingQuestion: false,
        missionAccepted: true,
        toolCount: 3,
        priorHabitBlocks: 0,
        hasHabits: true,
      }),
    ).toBe("mission_accepted")

    const foreign = foreignTurnEntityReferences(
      {
        summary: "Missing 500-word Chinese review requested in msg_hOyLOjkForeignM2",
        evidence: "Shared project memory mentions msg_hOyLOjkForeignM2 and tsk_foreignTask999",
        actionableFix: "Create a task for msg_hOyLOjkForeignM2",
      },
      new Set(["ses_currentM1", "msg_hHso0cpCurrentM1", "mis_currentM1"]),
    )
    expect(foreign).toEqual(["msg_hOyLOjkForeignM2", "tsk_foreignTask999"])

    const own = foreignTurnEntityReferences(
      {
        summary: "Current message msg_hHso0cpCurrentM1 is missing verification output",
        evidence: "Reply for ses_currentM1 omitted test run",
        actionableFix: "Run verification for msg_hHso0cpCurrentM1",
      },
      new Set(["ses_currentM1", "msg_hHso0cpCurrentM1", "mis_currentM1"]),
    )
    expect(own).toEqual([])
  })
})
