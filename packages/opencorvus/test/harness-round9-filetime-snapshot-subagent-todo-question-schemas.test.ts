import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { asSchema } from "ai"
import { createAgentContextToolFactory, prefetchContext } from "@/agent/context-tools"
import { Config } from "@/config/config"
import { FileTime } from "@/file/time"
import { Identifier } from "@/id/id"
import { Memory } from "@/memory"
import { Instance } from "@/project/instance"
import { Question } from "@/question"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { Session } from "@/session"
import { SessionCompaction } from "@/session/compaction"
import { TodoStore } from "@/session/todo-store"
import { Snapshot } from "@/snapshot"
import { Database, DatabaseEffectAdmissionClosedError } from "@/storage/db"
import { BashTool } from "@/tool/bash"
import { CapabilitySearchTool } from "@/tool/capability-search"
import { EditTool } from "@/tool/edit"
import { SearchCodeTool } from "@/tool/grep"
import { QuestionTool } from "@/tool/question"
import { ReadTool } from "@/tool/read"
import { RunScriptTool } from "@/tool/run-script"
import { SkillTool } from "@/tool/skill"
import { TodoTool } from "@/tool/todo"
import { Tool } from "@/tool/tool"
import { hostGit } from "@/util/git"
import { Process } from "@/util/process"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Harness Round 9: Bounded FileTime LRU, Snapshot Bounds/Atomic Exclude, Subagent Recovery, Context-Tools, Todo Redaction, Question & Tool Schema Slimming", () => {
  test("R9-1: FileTime uses true LRU across >256 ephemeral sessions and clears entries via clearSession", async () => {
    await using project = await memoryProject("r9-filetime-lru")
    const target = path.join(project.path, "hot.ts")
    const bytes = Buffer.from("export const hot = true\n")
    await fs.writeFile(target, bytes)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const hotSession = "ses_r9_hot"
        const revision = FileTime.read(hotSession, target, bytes)
        expect(FileTime.get(hotSession, target)).toBe(revision)

        for (let i = 0; i < 300; i += 1) {
          FileTime.read(`ses_r9_ephemeral_${i}`, target, bytes)
          if (i % 100 === 0) {
            FileTime.assert(hotSession, target, bytes)
          }
        }
        expect(FileTime.get(hotSession, target)).toBe(revision)
        expect(FileTime.state().read.size).toBe(FileTime.MAX_FILE_TIME_SESSIONS)
        FileTime.clearSession(hotSession)
        expect(FileTime.state().read.size).toBe(FileTime.MAX_FILE_TIME_SESSIONS - 1)
        expect(() => FileTime.assert(hotSession, target, bytes)).toThrow("You must read file")
      },
    })
  })

  test("file revision checks promote active files before per-session eviction", async () => {
    await using project = await memoryProject("filetime-file-bound")
    await Instance.provide({ directory: project.path, fn: async () => {
      const owner = Identifier.ascending("session")
      const bytes = Buffer.from("local revision")
      const target = (n: number) => path.join(project.path, `entry-${n}.txt`)
      const active = FileTime.read(owner, target(0), bytes)
      for (let n = 1; n < FileTime.MAX_FILES_PER_SESSION; n++) FileTime.read(owner, target(n), bytes)
      FileTime.assertUnmodifiedIfObserved(owner, target(0), bytes)
      const last = FileTime.read(owner, target(FileTime.MAX_FILES_PER_SESSION), bytes)
      expect(FileTime.state().read.get(owner)?.size).toBe(FileTime.MAX_FILES_PER_SESSION)
      expect(FileTime.get(owner, target(0))).toBe(active)
      expect(FileTime.get(owner, target(FileTime.MAX_FILES_PER_SESSION))).toBe(last)
      expect(() => FileTime.assert(owner, target(1), bytes)).toThrow("You must read file")
    } })
  }, 30_000)

  test("forking the oldest session preserves the observation budget and independent revisions", async () => {
    await using project = await memoryProject("filetime-fork-bound")
    await Instance.provide({ directory: project.path, fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "Read versions" })
      const file = path.join(project.path, "notes.txt")
      const bytes = Buffer.from("revision one")
      await fs.writeFile(file, bytes)
      const revision = FileTime.read(source.id, file, bytes)
      for (let index = 1; index < FileTime.MAX_FILE_TIME_SESSIONS; index++) {
        FileTime.read(`ses_old_${index}`, file, bytes)
      }
      const children: Session.Info[] = []
      for (let index = 0; index < 3; index++) children.push(await Session.fork({ sessionID: source.id }))
      expect(FileTime.state().read.size).toBe(FileTime.MAX_FILE_TIME_SESSIONS)
      expect(children.map((child) => FileTime.get(child.id, file))).toEqual([revision, revision, revision])
      const next = Buffer.from("revision two")
      await fs.writeFile(file, next)
      const changed = FileTime.read(children[0]!.id, file, next)
      expect(FileTime.get(children[0]!.id, file)).toBe(changed)
      expect(FileTime.get(source.id, file)).toBe(revision)
      expect(() => FileTime.assert("ses_old_1", file, bytes)).toThrow("You must read file")
      expect(FileTime.get("ses_old_4", file)).toBe(revision)
    } })
  }, 30_000)

  test("R9-2: Process.readBytes enforces maxBytes and Snapshot handles binary blobs + repeated atomic exclude sync", async () => {
    // 1. Process.readBytes enforces maxBytes bound while streaming chunks.
    const smallStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]))
        controller.close()
      },
    })
    const small = await Process.readBytes(smallStream, { maxBytes: 10, label: "small" })
    expect(small.byteLength).toBe(4)

    const largeStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(64))
        controller.enqueue(new Uint8Array(64))
        controller.close()
      },
    })
    await expect(Process.readBytes(largeStream, { maxBytes: 100, label: "bounded-proc" })).rejects.toThrow(
      /bounded-proc exceeded 100 byte limit/i,
    )

    // 2. Snapshot track + diffFull across repeated tracks with both text and binary files.
    await using project = await memoryProject("r9-snapshot-binary-exclude")
    await fs.writeFile(path.join(project.path, "app.ts"), "export const v = 1\n", "utf8")
    const addRes = await hostGit(["add", "app.ts"], { cwd: project.path })
    expect(addRes.exitCode).toBe(0)
    const commitRes = await hostGit(
      ["-c", "user.name=Test", "-c", "user.email=test@opencorvus.local", "commit", "-m", "init"],
      { cwd: project.path },
    )
    expect(commitRes.exitCode).toBe(0)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ snapshot: true })
        const firstHash = await Snapshot.trackRequired()
        expect(firstHash.length).toBeGreaterThan(10)

        await fs.writeFile(path.join(project.path, "app.ts"), "export const v = 2\n", "utf8")
        await fs.writeFile(path.join(project.path, "blob.bin"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]))
        const secondHash = await Snapshot.trackRequired()
        expect(secondHash).toMatch(/^[0-9a-f]{40}$/)

        const diffs = await Snapshot.diffFull(firstHash, secondHash)
        const textDiff = diffs.find((d) => d.file === "app.ts")
        expect(textDiff).toBeDefined()
        expect(textDiff!.before).toContain("v = 1")
        expect(textDiff!.after).toContain("v = 2")
        // Binary files should not carry garbled decoded binary payloads.
        const binDiff = diffs.find((d) => d.file === "blob.bin")
        if (binDiff) {
          expect(binDiff.after).toBe("")
        }
      },
    })
  })

  test("R9-3: delegated recovery follows the latest input across completed and interrupted resumes", async () => {
    await using project = await memoryProject("r9-subagent-recovery")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const parent = await Session.create({ kind: "assistant", title: "Parent session" })
        const child = await Session.create({
          kind: "assistant",
          parentID: parent.id,
          title: "Resumed child",
          metadata: {
            delegation: {
              kind: "session-local",
              parentAgent: "coding",
              readOnly: true,
              forked: false,
            },
          },
        })

        let latestAssistantID = ""
        const baseTs = Date.now() - 10_000
        for (let turn = 1; turn <= 3; turn += 1) {
          const userID = Identifier.ascending("message")
          const assistantID = Identifier.ascending("message")
          latestAssistantID = assistantID
          await Session.persistMessage({
            info: {
              id: userID,
              sessionID: child.id,
              role: "user",
              author: "user",
              time: { created: baseTs + turn * 100 },
              agent: "coding",
              model: { providerID: "openai", modelID: "gpt-5.4" },
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: child.id,
                messageID: userID,
                type: "text",
                text: `User turn ${turn}`,
              },
            ],
          })
          await Session.persistMessage({
            info: {
              id: assistantID,
              sessionID: child.id,
              role: "assistant",
              author: "assistant",
              parentID: userID,
              time: { created: baseTs + turn * 100 + 10, completed: baseTs + turn * 100 + 20 },
              agent: "coding",
              providerID: "openai",
              modelID: "gpt-5.4",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { input: 10, output: 5, reasoning: 0, total: 15, cache: { read: 0, write: 0 } },
              finish: "stop",
            },
            parts: [
              {
                id: Identifier.ascending("part"),
                sessionID: child.id,
                messageID: assistantID,
                type: "text",
                text: `FINAL_HANDOFF_TURN_${turn}`,
              },
            ],
          })
        }

        const sibling = await Session.create({
          kind: "assistant", parentID: parent.id, title: "Queued child", metadata: child.metadata,
        })
        const other = await Session.create({ kind: "assistant", title: "Other owner" })
        const peer = await Session.create({
          kind: "assistant", parentID: other.id, title: "Resumed child", metadata: child.metadata,
        })
        const ledger = () => SessionCompaction.extractDeterministicExecutionLedger({ sessionID: parent.id, selectedHead: [] })
        {
          using settlement = await Database.acquireEffectSettlementGate(5_000)
          const queries = [
            () => SubagentRuntime.listManagedRuns(parent.id),
            () => SubagentRuntime.getManagedRun(parent.id, child.id),
            () => SubagentRuntime.waitManagedRuns({ parentSessionID: parent.id, sessionIDs: [child.id, sibling.id], waitMs: 0 }),
            () => SubagentRuntime.cancelManagedRun({ parentSessionID: parent.id, sessionID: child.id }),
            ledger,
          ]
          const observed = await Promise.allSettled(queries.map(async (read) => read()))
          expect(observed).toEqual(queries.map(() => ({
            status: "rejected", reason: expect.any(DatabaseEffectAdmissionClosedError),
          })))
        }
        expect(ledger().managedSubagents.map(run => [run.sessionID, run.status])).toEqual([
          [sibling.id, "aborted"], [child.id, "completed"],
        ])
        const listed = SubagentRuntime.listManagedRuns(parent.id)
        expect(listed.map((run) => run.sessionID)).toEqual([sibling.id, child.id])
        expect(SubagentRuntime.listManagedRuns(other.id).map((run) => run.sessionID)).toEqual([peer.id])
        const waited = await SubagentRuntime.waitManagedRuns({
          parentSessionID: parent.id, sessionIDs: [child.id, sibling.id, child.id], waitMs: 0,
        })
        expect(waited).toEqual({ allSettled: true, timedOut: false, snapshots: [listed[1], listed[0]] })
        expect(listed[1]).toMatchObject({
          sessionID: child.id,
          parentSessionID: parent.id,
          status: "completed",
          startedAt: baseTs + 300,
          endedAt: baseTs + 320,
          finalMessageID: latestAssistantID,
          handoff: "FINAL_HANDOFF_TURN_3",
          readOnly: true,
        })
        const id = Identifier.ascending("message")
        const model = { providerID: "local", modelID: "reviewer" }
        await Session.persistMessage({
          info: {
            id, sessionID: child.id, role: "user", author: "user",
            agent: "chat", model, time: { created: baseTs + 400 },
          },
          parts: [{ id: Identifier.ascending("part"), sessionID: child.id, messageID: id, type: "text", text: "Check again." }],
        })
        const resumed = SubagentRuntime.getManagedRun(parent.id, child.id)!
        expect(resumed).toMatchObject({
          sessionID: child.id, status: "aborted", agent: "chat", model, startedAt: baseTs + 400,
          error: "Subagent run interrupted before completion",
        })
        expect(await SubagentRuntime.cancelManagedRun({ parentSessionID: parent.id, sessionID: child.id }))
          .toEqual({ snapshot: resumed, cancelled: false })
      },
    })
  })

  test("R9-4: context-tools memory schema coerces string numbers and prefetchContext filters stopwords", async () => {
    await using project = await memoryProject("r9-context-tools")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        Memory.writeFile({
          projectId: Instance.project.id,
          source: "agent",
          kind: "note",
          key: "quantum-cache-rule",
          title: "Quantum Cache Invariant",
          content: "Always invalidate quantum cache on checkpoint.",
        })
        const factory = createAgentContextToolFactory(project.path)
        const memTool = factory.materializeExact("memory")
        expect(memTool).toBeDefined()
        const parsed = (memTool!.inputSchema as any).parse({
          action: "search",
          query: "Quantum Cache",
          maxResults: "4",
          minScore: "0.05",
        })
        expect(parsed).toEqual({
          action: "search",
          query: "Quantum Cache",
          maxResults: 4,
          minScore: 0.05,
        })
        const prefetched = prefetchContext("the and of Quantum", "the Cache invariant")
        expect(prefetched).toContain("Quantum Cache Invariant")
      },
    })
  })

  test("R9-5: TodoStore.update redacts inline base64 and TodoTool returns canonical checklist without re-reading", async () => {
    await using project = await memoryProject("r9-todo-redaction")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Todo redaction check" })
        const fakePng = "data:image/png;base64," + "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJ".repeat(4)
        const tool = await TodoTool.init()
        const ctx: Tool.Context = {
          executionSurface: Tool.executionSurface(["todo"], []),
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("part"),
          agent: "coding",
          messages: [],
          abort: new AbortController().signal,
          metadata() {},
        }
        const written = await tool.execute(
          {
            action: "write",
            todos: [{ content: `Inspect screenshot ${fakePng} now`, status: "in_progress", priority: "high" }],
          },
          ctx,
        )
        expect(written.title).toBe("0/1")
        expect(written.output).toContain("inline_binary_omitted(kind=data_url")
        const persisted = TodoStore.get(session.id)
        expect(persisted).toHaveLength(1)
        expect(persisted[0]!.content).toContain("inline_binary_omitted(kind=data_url")
      },
    })
  })

  test("R9-6 & R9-7: Slimmed built-in tools stay compact while preserving all tested description contracts", async () => {
    await using project = await memoryProject("r9-tool-schemas")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const [bash, read, edit, grep, runScript, capSearch, question, skill] = await Promise.all([
          BashTool.init(),
          ReadTool.init(),
          EditTool.init(),
          SearchCodeTool.init(),
          RunScriptTool.init(),
          CapabilitySearchTool.init(),
          QuestionTool.init(),
          SkillTool.init({
            skillSurface: {
              family: "production",
              tool_id: "skill",
              agent: "coding",
              base_role: "coding",
              scope: "project",
              tool_available: true,
              unmounted_pool_count: 0,
              skills: [],
            },
          }),
        ])

        // Verify tested contracts stay intact.
        expect(skill.description).toStartWith("Load an exact")
        expect(skill.description).toContain("exact Skill name is already visible in the request")
        expect(runScript.description).toContain("at most 100 total host-tool calls across all concurrent branches")
        expect(bash.description).toContain(project.path)

        // Verify compact size targets across all slimmed tools.
        expect(bash.description.length).toBeLessThan(1_850)
        expect(read.description.length).toBeLessThan(1_350)
        expect(edit.description.length).toBeLessThan(700)
        expect(grep.description.length).toBeLessThan(900)
        expect(runScript.description.length).toBeLessThan(1_350)
        expect(question.description.length).toBeLessThan(500)
        expect(JSON.stringify(asSchema(capSearch.parameters).jsonSchema).length).toBeLessThan(1_700)

        // Verify Question.publicationHistory composite key lookup runs cleanly on empty session set.
        expect(Question.publicationHistory({ projectID: Instance.project.id, sessionIDs: [] })).toEqual([])
      },
    })
  })
})
