import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { Message } from "../src/session/message"
import { MessageStore } from "../src/session/message-store"
import { Identifier } from "../src/id/id"
import { ConversationCapability } from "../src/conversation/capability"
import { settleTurnPreparationFailure } from "../src/session/loop-active-turn"
import { SessionRewind } from "../src/session/rewind"
import { FileCheckpoints } from "../src/snapshot/checkpoint"
import { ShellOutputAccumulator } from "../src/shell/output"
import { toolOutputRecoveryHint } from "../src/session/tool-output-authority"
import { MAX_TEXT_FILE_PAGE_BYTES } from "../src/tool/text-file"
import { ReadTool } from "../src/tool/read"
import { ToolRegistry } from "../src/tool/registry"
import { InvariantVerifier } from "../src/rsi/invariant-verifier"
import { RsiAssetEditRequestSchema, RsiDomainError } from "../src/rsi/types"
import { EffectiveGenome } from "../src/rsi/effective-genome"
import {
  ExpertSquadCatalogInspectionQuerySchema,
  ExpertSquadSettingsDetailQuerySchema,
} from "../src/expert-squad/catalog"
import { resolvedCatalog } from "../src/server/routes/squad-route-operations"
import { ImportFileInvalidSnapshotError, readSessionImportFile } from "../src/cli/cmd/import"
import { AgentToolPool } from "../src/agent/tool-pool-contract"
import { createToolExecutionSurface } from "../src/tool/execution-surface"
import { Database, eq } from "../src/storage/db"
import { MessageTable } from "../src/session/session.sql"

const tempDirs: string[] = []

async function makeTempDir(prefix: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await resetMemoryDatabase()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("Round 15 Phase A — Slices BI/BJ/BK positive remediation contracts", () => {
  test("BK-01: pre-admission skill-assignment error settles terminal error assistant and clears pendingDelivery", async () => {
    await using project = await memoryProject("r15-bk01-preadmission")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BK01 test" })
        const userMsgID = Identifier.ascending("message")
        const userMsg = Message.User.parse({
          id: userMsgID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "chat",
          model: { providerID: "mock", modelID: "mock-model" },
          pendingDelivery: true,
          time: { created: Date.now() },
        })
        await Session.updateMessage(userMsg)

        const beforeRow = Database.use((db) =>
          db.select({ data: MessageTable.data }).from(MessageTable).where(eq(MessageTable.id, userMsgID)).get(),
        )
        expect((beforeRow?.data as { pendingDelivery?: boolean }).pendingDelivery).toBe(true)

        const error = new ConversationCapability.InvalidAssignmentError({
          message: "chat turn references an uninstalled Skill: create-statusline",
        })
        await settleTurnPreparationFailure({
          sessionID: session.id,
          lastUser: userMsg,
          acceptedInputMessageIDs: [userMsgID],
          error,
        })

        const afterRow = Database.use((db) =>
          db.select({ data: MessageTable.data }).from(MessageTable).where(eq(MessageTable.id, userMsgID)).get(),
        )
        expect((afterRow?.data as { pendingDelivery?: boolean }).pendingDelivery).toBeUndefined()

        const messages = await Session.messages({ sessionID: session.id })
        const assistant = messages.find((m) => m.info.role === "assistant")?.info as Message.Assistant | undefined
        expect(assistant?.finish).toBe("error")
        expect(assistant?.parentID).toBe(userMsgID)
        expect(assistant?.acceptedInputMessageIDs).toEqual([userMsgID])
        expect(assistant?.error?.name).toBe("UnknownError")
        expect((assistant?.error?.data as { message?: string } | undefined)?.message).toContain(
          "chat turn references an uninstalled Skill: create-statusline",
        )
        expect(assistant?.time.completed).toBeGreaterThan(0)

        // Single-snapshot skill surface resolves against supplied installedSkills snapshot
        const surface = await ConversationCapability.resolveSkillSurface({
          agentID: "chat",
          config: {} as never,
          runtime: { options: {}, tools: AgentToolPool.assignment("chat"), permission: [] },
          scope: "session",
          availableToolNames: ["skill"],
          activeSkillNames: ["snapshot-only-skill"],
          installedSkills: [
            {
              name: "snapshot-only-skill",
              description: "Captured in occurrence catalog snapshot",
              location: path.join(project.path, "SKILL.md"),
              content: "# Snapshot skill",
              builtin: false,
              policy: "allow",
              aliases: [],
              required_tools: [],
              platforms: [],
            } as never,
          ],
        })
        expect(surface.skills.map((s) => s.name)).toEqual(["snapshot-only-skill"])
        expect(surface.skills[0]?.enabled).toBe(true)
      },
    })
  })

  test("BI-01: recreated file after prior rewind rewinds cleanly again, while manual edits are preserved", async () => {
    await using project = await memoryProject("r15-bi01-rewind")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BI01 rewind" })
        const baseMsgID = Identifier.ascending("message")
        const write1MsgID = Identifier.ascending("message")
        const write2MsgID = Identifier.ascending("message")
        const write3MsgID = Identifier.ascending("message")
        const now = Date.now()
        for (const [idx, id] of [baseMsgID, write1MsgID, write2MsgID, write3MsgID].entries()) {
          await Session.updateMessage(
            Message.User.parse({
              id,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "chat",
              model: { providerID: "mock", modelID: "mock-model" },
              time: { created: now + idx * 10 },
            }),
          )
        }

        const targetFile = path.join(project.path, "replay.txt")

        // Turn 1 creates replay.txt ("first\n")
        const firstBytes = Buffer.from("first\n", "utf8")
        await fs.writeFile(targetFile, firstBytes)
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: write1MsgID,
          tool: "write",
          files: [{ filePath: targetFile, existedBefore: false, afterBytes: firstBytes }],
        })

        const p1 = await SessionRewind.preview(session.id, baseMsgID)
        expect(p1.affectedFiles).toEqual(["replay.txt"])
        const r1 = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: baseMsgID,
          applyFiles: true,
          expectedPreviewToken: p1.previewToken,
        })
        expect(r1.completeness).toBe("complete")
        expect(r1.filesReverted).toBe(true)
        await expect(fs.stat(targetFile)).rejects.toThrow()

        // Turn 2 recreates replay.txt ("second\n") and rewinds to the SAME baseMsgID
        const secondBytes = Buffer.from("second\n", "utf8")
        await fs.writeFile(targetFile, secondBytes)
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: write2MsgID,
          tool: "write",
          files: [{ filePath: targetFile, existedBefore: false, afterBytes: secondBytes }],
        })

        const p2 = await SessionRewind.preview(session.id, baseMsgID)
        expect(p2.affectedFiles).toEqual(["replay.txt"])
        const r2 = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: baseMsgID,
          applyFiles: true,
          expectedPreviewToken: p2.previewToken,
        })
        expect(r2.completeness).toBe("complete")
        expect(r2.filesReverted).toBe(true)
        await expect(fs.stat(targetFile)).rejects.toThrow()

        // Control: Turn 3 recreates replay.txt, then an unrecorded manual edit changes it -> skipped safely
        const thirdBytes = Buffer.from("third\n", "utf8")
        await fs.writeFile(targetFile, thirdBytes)
        await FileCheckpoints.record({
          sessionID: session.id,
          messageID: write3MsgID,
          tool: "write",
          files: [{ filePath: targetFile, existedBefore: false, afterBytes: thirdBytes }],
        })
        await fs.writeFile(targetFile, "manual edit\n", "utf8")

        const p3 = await SessionRewind.preview(session.id, baseMsgID)
        const r3 = await SessionRewind.rewindAndFork({
          sessionID: session.id,
          targetMessageID: baseMsgID,
          applyFiles: true,
          expectedPreviewToken: p3.previewToken,
        })
        expect(r3.completeness).toBe("partial")
        expect(r3.skippedFiles).toEqual(["replay.txt"])
        expect(await fs.readFile(targetFile, "utf8")).toBe("manual edit\n")
      },
    })
  })

  test("BI-02: ShellOutputAccumulator spills lossless output beyond 512 KB and reports honest notice if spill limit exceeded", async () => {
    const lossless = new ShellOutputAccumulator(undefined, { maxSpillBytes: 4 * 1024 * 1024 })
    const rowPadding = "x".repeat(40)
    for (let i = 0; i < 15_000; i++) {
      lossless.append("stdout", Buffer.from(`${i} ${rowPadding}\n`, "utf8"))
    }
    lossless.end()
    const full = await lossless.readFullResult()
    expect(full.droppedBytes).toBe(0)
    const parsed = JSON.parse(full.text) as { stdout: string; stderr: string }
    expect(parsed.stdout.startsWith(`0 ${rowPadding}\n`)).toBe(true)
    expect(parsed.stdout.endsWith(`14999 ${rowPadding}\n`)).toBe(true)
    expect(toolOutputRecoveryHint("C:/tmp/out.txt")).toContain("Full output saved to: C:/tmp/out.txt")

    const capped = new ShellOutputAccumulator(1024, { maxSpillBytes: 2048 })
    capped.append("stdout", Buffer.from("A".repeat(6000), "utf8"))
    capped.end()
    const limited = await capped.readFullResult()
    expect(limited.droppedBytes).toBeGreaterThan(0)
    const hint = toolOutputRecoveryHint("C:/tmp/out.txt", { earlierDroppedBytes: limited.droppedBytes })
    expect(hint).toContain("Retained output saved to: C:/tmp/out.txt")
    expect(hint).toContain(String(limited.droppedBytes))
  })

  test("BI-04: single and batch ReadTool rendered UTF-8 output stays strictly within 50 KB cap", async () => {
    await using project = await memoryProject("r15-bi04-read-cap")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const body = Array.from({ length: 5000 }, () => "0123456789012345678901234").join("\n") + "\n"
        await fs.writeFile(path.join(project.path, "cap.txt"), body, "utf8")
        await fs.writeFile(path.join(project.path, "capB.txt"), body, "utf8")

        const read = await ToolRegistry.initialize(ReadTool, { agentID: "chat" })
        const executionSurface = createToolExecutionSurface({ toolIDs: ["read"], permission: [] })
        const sessionID = Identifier.ascending("session")
        const ctx = {
          sessionID,
          messageID: Identifier.ascending("message"),
          agent: "chat",
          abort: new AbortController().signal,
          callID: "call_bi04",
          extra: {},
          messages: [],
          metadata() {},
          ask: async () => {},
          executionSurface,
          executionAuthority: { kind: "host" as const, sessionID, projectID: Instance.project.id },
        }

        const single = await read.execute({ filePath: "cap.txt" }, ctx as never)
        const singleBytes = Buffer.byteLength(single.output, "utf8")
        expect(singleBytes).toBeLessThanOrEqual(MAX_TEXT_FILE_PAGE_BYTES)
        expect(single.metadata.truncated).toBe(true)
        expect(single.metadata.nextPages?.[0]?.offset).toBeGreaterThan(1)
        expect(single.output).toContain(`Use offset=${single.metadata.nextPages?.[0]?.offset} to continue.`)

        const batch = await read.execute({ files: ["cap.txt", "capB.txt"] }, ctx as never)
        const batchBytes = Buffer.byteLength(batch.output, "utf8")
        expect(batchBytes).toBeLessThanOrEqual(MAX_TEXT_FILE_PAGE_BYTES)
        expect(batch.metadata.truncated).toBe(true)
        expect(batch.metadata.nextPages?.[0]?.offset).toBeGreaterThan(1)
        expect(batch.metadata.nextPages?.[1]?.offset).toBeGreaterThan(1)
      },
    })
  })

  test("BJ-01: InvariantVerifier allows unrelated edit beside pre-existing factory shared block and rejects newly added duplicate", () => {
    const sharedBlock =
      "The original operator outcome and relevant authoritative facts define success across all workspace executions. " +
      Array.from({ length: 45 }, (_, i) => `criterion_${i}_verified`).join(" ")
    const before = new Map<string, string>([
      ["prompts/core/build-core.txt", `Header\n\n${sharedBlock}`],
      ["prompts/core/delegated-worker-core.txt", `Worker\n\n${sharedBlock}`],
      ["prompts/core/orchestrator-core.txt", `Orchestrator\n\n${sharedBlock}`],
    ])
    const unrelatedEdit = new Map(before)
    unrelatedEdit.set("prompts/core/build-core.txt", `Header\n\n${sharedBlock}\n\nAstra review 15.`)
    expect(Array.isArray(InvariantVerifier.checkInstructions(before, unrelatedEdit))).toBe(true)

    const addedDuplicate = new Map(before)
    addedDuplicate.set("prompts/core/explore-core.txt", `Explore\n\n${sharedBlock}`)
    let caught: unknown
    try {
      InvariantVerifier.checkInstructions(before, addedDuplicate)
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(RsiDomainError)
    expect((caught as RsiDomainError).code).toBe("duplicate_instruction_block")
  })

  test("BJ-02, BJ-03, BJ-04: canonical sessionID, RSI asset path separators, and Expert Squad IDs enforce strict validation", async () => {
    // BJ-02: empty string sessionID must fail canonical session validation instead of falling back to project scope
    await using project = await memoryProject("r15-bj02-catalog")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await expect(resolvedCatalog({ sessionID: "" })).rejects.toThrow(/Invalid canonical session identifier|Invalid sessionID/i)
      },
    })

    // BJ-03: backslash rejected consistently on both RSI asset edit schema and EffectiveGenome.readAssetContent
    const badEdit = RsiAssetEditRequestSchema.safeParse({
      scope: "global",
      projectID: null,
      expected: { scopeKey: "global", activationID: "act-1", commitSha: "factory", revision: 1 },
      idempotencyKey: "bj03-test",
      path: "prompts\\core\\build-core.txt",
      content: "hello\n",
      title: "BJ03",
    })
    expect(badEdit.success).toBe(false)
    if (!badEdit.success) {
      expect(badEdit.error.issues[0]?.path).toEqual(["path"])
    }
    let readErr: unknown
    try {
      EffectiveGenome.readAssetContent({ scope: "global", path: "prompts\\core\\build-core.txt" })
    } catch (err) {
      readErr = err
    }
    expect(readErr).toBeInstanceOf(RsiDomainError)
    expect((readErr as RsiDomainError).code).toBe("invalid_genome")

    // BJ-04: invalid non-kebab-case id / namespace fail validation on inspect & settings detail schemas
    const badInspect = ExpertSquadCatalogInspectionQuerySchema.safeParse({ id: "A Wrong ID" })
    expect(badInspect.success).toBe(false)
    if (!badInspect.success) {
      expect(badInspect.error.issues.some((issue) => issue.path[0] === "id")).toBe(true)
    }
    const badDetail = ExpertSquadSettingsDetailQuerySchema.safeParse({
      id: "base",
      installationScope: "project",
      namespace: "bad namespace",
    })
    expect(badDetail.success).toBe(false)
    if (!badDetail.success) {
      expect(badDetail.error.issues.some((issue) => issue.path[0] === "namespace")).toBe(true)
    }
  })

  test("BJ-05: CLI readSessionImportFile translates transcript exports and invalid snapshot shapes into ImportFileInvalidSnapshotError", async () => {
    const dir = await makeTempDir("oc-r15-bj05-")
    const transcriptFile = path.join(dir, "transcript.json")
    const badShapeFile = path.join(dir, "bad-shape.json")
    await fs.writeFile(transcriptFile, JSON.stringify({ session: { id: "ses_1" }, messages: [] }), "utf8")
    await fs.writeFile(badShapeFile, JSON.stringify({ schemaVersion: 1, messages: [] }), "utf8")

    let transcriptErr: unknown
    try {
      await readSessionImportFile(transcriptFile)
    } catch (err) {
      transcriptErr = err
    }
    expect(ImportFileInvalidSnapshotError.isInstance(transcriptErr)).toBe(true)
    expect((transcriptErr as { data: { message: string } }).data.message).toContain("export <sessionID> --format json")

    let badShapeErr: unknown
    try {
      await readSessionImportFile(badShapeFile)
    } catch (err) {
      badShapeErr = err
    }
    expect(ImportFileInvalidSnapshotError.isInstance(badShapeErr)).toBe(true)
    expect((badShapeErr as { data: { message: string } }).data.message).toContain("info")
  })
})
