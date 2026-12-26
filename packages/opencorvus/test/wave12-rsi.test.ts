import { completedToolOutcomeOutputs } from "@/session/tool-outcome-facts"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { afterEach, expect, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { completedReadResult, resultRecoveryModel } from "./fixture/completed-read-result"
import { Instance } from "@/project/instance"
import { deleteProject } from "@/project/delete"
import { Database, sql } from "@/storage/db"
import { Session } from "@/session"
import { Identifier } from "@/id/id"
import { Config } from "@/config/config"
import { ConfigMarkdown } from "@/config/markdown"
import { PromptCatalog } from "@/config/prompt-catalog"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { HelperAgentRegistry } from "@/agent/helper-agent-registry"
import { SystemPrompt } from "@/session/system"
import { EffectiveGenome } from "@/rsi/effective-genome"
import { GenomeTreeCache } from "@/rsi/tree-cache"
import { buildStructuredSkillMarkdown } from "@/rsi/skill-crystallizer"
import { RsiOperationStore as Store } from "@/rsi/operation-store"
import { RsiRecovery } from "@/rsi/recovery"
import { RsiOperationTable, RsiFrictionEventTable } from "@/rsi/rsi.sql"
import { SkillAttribution } from "@/rsi/skill-attribution"
import { settleOccurrence } from "@/rsi/occurrence"
import { FileCheckpoints } from "@/snapshot/checkpoint"

afterEach(resetMemoryDatabase)

test("terminal session, task and mission observations preserve malformed arguments and permission-backed repeats", async () => {
  await using dir = await memoryDirectory()
  await using external = await memoryDirectory()
  const filePath = path.join(external.path, "input.txt")
  await fs.writeFile(filePath, "Stable observation.\n")
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const first = await completedReadResult({ mode: "ask", filePath })
      const { session, assistant } = first
      const owner = { sessionID: session.id, messageID: assistant.id }
      const reads: string[] = []
      for (let i = 0; i < 3; i++) {
        const read = i === 0 ? first : await completedReadResult({ mode: "ask", filePath, session, message: assistant })
        await read.processor.completeRecoveredToolPart({
          toolCallID: read.callID,
          toolInput: read.args,
          output: read.result,
        })
        reads.push(read.part.id)
      }
      const failed: string[] = []
      for (const [tool, input, metadata] of [
        ["bash", { command: "invalid", workdir: 42 }, { exit: 0 }],
        ["bash", "{", {}],
        ["apply_patch", {}, { files: {} }],
        ["apply_patch", {}, { files: [null, { filePath: 1 }] }],
      ] as const) {
        const id = Identifier.ascending("part")
        failed.push(id)
        await Session.updatePart({
          ...owner,
          id,
          type: "tool",
          tool,
          callID: id,
          state: {
            status: "error",
            input,
            metadata,
            failure: toolFailureCauseFromUnknown({
              error: new Error("invalid arguments"),
              originSite: "validation",
              classification: "tool-execution",
            }),
            time: { start: 2, end: 3 },
          },
        })
      }
      await Session.updateMessage({ ...assistant, finish: "stop", time: { ...assistant.time, completed: Date.now() } })
      const shared = { projectID: session.projectID, sessionID: session.id }
      Database.immediateTransaction((db) => {
        settleOccurrence(db, {
          ...shared,
          kind: "task",
          taskID: "t",
          ingressID: "i",
          dispositionID: "d",
          terminal: "failed",
        })
        settleOccurrence(db, {
          ...shared,
          kind: "mission",
          missionID: "m",
          closureOperationID: "finish",
          terminal: "accepted",
        })
      })
      const facts = Database.use((db) =>
        db
          .select()
          .from(RsiOperationTable)
          .where(sql`kind='observe'`)
          .all(),
      )
      expect(facts.map((op) => [op.request.kind, op.state, op.result?.terminal, op.result?.failed])).toEqual([
        ["session", "done", "completed", failed],
        ["task", "done", "failed", failed],
        ["mission", "done", "accepted", failed],
      ])
      expect(
        Database.use((db) =>
          db.all(
            sql`SELECT count(*) n FROM tool_part_outcome WHERE json_extract(data,'$.resultAttemptID') IS NOT NULL`,
          ),
        ),
      ).toEqual([{ n: 3 }])
      const repeats = Database.use((db) =>
        db
          .select()
          .from(RsiFrictionEventTable)
          .where(sql`kind='repeat_execution'`)
          .all(),
      )
      expect(repeats.map((r) => r.evidence.parts)).toEqual([reads, reads, reads])
    },
  })
})

function operation(scope_key: string, state: string, kind = "evolve") {
  const id = crypto.randomUUID()
  Database.use((db) =>
    db
      .insert(RsiOperationTable)
      .values({
        id,
        scope_key,
        state,
        kind,
        phase: state,
        correlation_id: id,
        idem: id,
        request: { automatic: true },
        due_ms: 1,
        created_ms: 1,
        updated_ms: 1,
      })
      .run(),
  )
  return id
}

function activate(projectID: string, directory: string) {
  const key = "project:" + projectID
  const id = operation(key, "activated", "import")
  Database.immediateTransaction((db) => {
    db.run(sql`INSERT INTO rsi_activation(id,scope_key,commit_sha) VALUES(${id},${key},'factory')`)
    db.run(sql`INSERT INTO rsi_genome_pointer(scope_key,project_id,repo_path,active_id,rev,policy,daily_micro)
      VALUES(${key},${projectID},${directory},${id},1,'{}',0)`)
  })
  return { key, id }
}

test("project deletion releases automatic capacity and retains operation and cancel audit history", async () => {
  await using dir = await memoryDirectory()
  const project = await Instance.provide({
    directory: dir.path,
    fn: async () => {
      await Session.create({ kind: "assistant" })
      return Instance.project
    },
  })
  const { key } = activate(project.id, dir.path)
  const capacity = () => Database.use((db) => Store.automaticCapacity(db, true))
  const available = capacity()
  const jobs = ["running", "queued", "staged", "cancelling", "reconciling"].map((state) => operation(key, state))
  const cancellation = operation(key, "queued", "cancel")
  Database.immediateTransaction((db) => Store.finish(db, Store.row(db, cancellation), "done", "cancelled"))
  expect(capacity()).toBe(available - 3)
  const broken = spyOn(FileCheckpoints, "clearSession").mockRejectedValue(new Error("checkpoint busy"))
  try {
    const result = await deleteProject(project, {
      actor: "user",
      source: "project.delete",
      surface: "api",
      requestID: "delete-wave12",
      reason: "Delete project",
    })
    expect(result).toMatchObject({ status: "committed_with_residue", residue: [{ message: "checkpoint busy" }] })
  } finally {
    broken.mockRestore()
  }
  expect(jobs.map((id) => Store.get(id).state)).toEqual(jobs.map(() => "cancelled"))
  expect(capacity()).toBe(available)
  expect(
    Database.use((db) =>
      db.all(sql`SELECT action,count(*) n FROM rsi_audit_log WHERE scope_key=${key} GROUP BY action`),
    ),
  ).toEqual([{ action: "cancel", n: 6 }])
})

test("a detached permission output reports its exact unavailable receipt while other outputs retain their values", () => {
  const failures: string[] = []
  const data = { outcome: "completed" as const, metadata: {}, title: "read", time: { end: 2 } }
  const outputs = Database.use((db) =>
    completedToolOutcomeOutputs(
      db,
      [
        { id: "broken", data: { ...data, resultAttemptID: "missing-receipt" } },
        { id: "inline", data: { ...data, output: "visible output" } },
      ],
      (id, error) => failures.push(id + ": " + String(error)),
    ),
  )
  expect(failures).toEqual([
    "broken: Error: Tool outcome Part broken references missing Permission result missing-receipt",
  ])
  expect(outputs.get("inline")).toBe("visible output")
})

test("a detached live owner is cancelled while another project's queued work retains its capacity", async () => {
  await using first = await memoryDirectory()
  await using second = await memoryDirectory()
  const open = (directory: string) =>
    Instance.provide({ directory, fn: async () => activate(Instance.project.id, directory) })
  const a = await open(first.path)
  const b = await open(second.path)
  const capacity = () => Database.use((db) => Store.automaticCapacity(db, true))
  const initial = capacity()
  const op = operation(a.key, "queued")
  Store.start()
  const started = Promise.withResolvers<void>()
  const owner = Store.launch(
    Database.use((db) => Store.row(db, op)),
    async ({ signal }) => {
      started.resolve()
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
    },
  )
  try {
    await started.promise
    const other = operation(b.key, "queued")
    expect(capacity()).toBe(initial - 2)
    Database.immediateTransaction((db) => db.run(sql`DELETE FROM rsi_genome_pointer WHERE scope_key=${a.key}`))
    expect(capacity()).toBe(initial - 1)
    Database.immediateTransaction((db) => Store.settleUnavailableScopes(db))
    await owner
    expect(Store.get(op)).toMatchObject({ state: "cancelled", reasonCode: "genome_unavailable" })
    expect(Store.get(other)).toMatchObject({ state: "queued", scopeKey: b.key })
  } finally {
    await Store.stop()
    Store.start()
  }
})

test("recovery settles orphaned queued and staged operations exactly once across scans", async () => {
  const before = Database.use((db) => Store.automaticCapacity(db, true))
  const jobs = ["queued", "running", "staged"].map((state) => operation("project:removed", state))
  expect(Database.use((db) => Store.automaticCapacity(db, true))).toBe(before)
  await RsiRecovery.collectRecoverable()
  await RsiRecovery.collectRecoverable()
  for (const id of jobs)
    expect(Store.get(id)).toMatchObject({
      state: "cancelled",
      reasonCode: "project_deleted",
      auditID: expect.any(String),
    })
  expect(Database.use((db) => db.get<{ n: number }>(sql`SELECT count(*) n FROM rsi_event`))).toEqual({ n: 3 })
})

test("refinement changes only request text and attribution uses verification after the entire tool set", async () => {
  const detect = {
    files: ["*.png"],
    deps: ["sharp"],
    task_signals: { has_attachment_image: true, request_contains_url: true },
  }
  const refined = buildStructuredSkillMarkdown({
    skillName: "example",
    description: "Review",
    triggerSignature: "Trigger",
    requestTextAny: ["inspect"],
    markdownBody: "Review",
    existingSkillMarkdown: ConfigMarkdown.stringify("Old body", { auto_detect: detect }),
  })
  expect(ConfigMarkdown.parseText(refined, "result").data.auto_detect).toEqual({
    ...detect,
    task_signals: { ...detect.task_signals, request_text_any: ["inspect"] },
  })
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const { key, id } = activate(Instance.project.id, dir.path)
      Database.immediateTransaction((db) => {
        db.run(
          sql`INSERT INTO rsi_skill_usage_event VALUES('session','load','initial',${key},${id},'bundle','example',1,'{"required":["read","write"]}')`,
        )
        const links = SkillAttribution.associate(
          db,
          "session",
          "turn",
          ["skill", "read", "check", "write", "check"].map((tool, i) => ({
            seq: i + 1,
            part: ["load", "r", "early", "w", "verified"][i],
            tool,
            ok: true,
            target: "",
            result: "",
            verification: tool === "check" ? "accepted" : undefined,
          })),
        )
        expect(links.map((l) => [l.use, l.verification])).toEqual([
          ["r", "verified"],
          ["w", "verified"],
        ])
      })
    },
  })
})

test("catalog and actual registries resolve the same project prompts and preserve an explicit empty system header", async () => {
  await using dir = await memoryDirectory()
  await Instance.provide({
    directory: dir.path,
    fn: async () => {
      const tree = new Map([
        ["prompts/system.txt", "Project system"],
        ["prompts/modes/title.txt", "Project title"],
        ["prompts/modes/coding.txt", "Project coding"],
      ])
      const pin = {
        projectID: Instance.project.id,
        factoryRevision: GenomeTreeCache.factoryRevision(),
        globalCommit: "factory",
        projectCommit: "a".repeat(40),
        modelFamily: "general",
      }
      const read = spyOn(GenomeTreeCache, "readTreeSync").mockImplementation(({ scope }) =>
        scope === "project" ? tree : new Map(),
      )
      try {
        await GenomeTreeCache.providePin(pin, async () => {
          const config = Config.Info.parse({})
          const entries = await PromptCatalog.list({ config })
          const entry = (key: string) => entries.find((e) => e.key === key)!
          expect(entry("core_header")).toMatchObject({
            source: "project",
            effective_prompt: EffectiveGenome.resolvePrompt("prompts/system.txt"),
          })
          expect(entry("coding").effective_prompt).toBe(
            (await PrimaryAssistantRegistry.get("coding", { config })).prompt!,
          )
          expect(entry("coding").effective_prompt).toStartWith("Project coding")
          expect(entry("title").effective_prompt).toBe((await HelperAgentRegistry.get("title", { config })).prompt!)
          expect(entry("title").effective_prompt).toBe("Project title")
          await Config.updateProjectPatch({ prompt: { core_header: "" } })
          expect((await PromptCatalog.list()).find((e) => e.key === "core_header")).toMatchObject({
            genome_prompt: "Project system",
            source: "config",
            editable_prompt: "",
            effective_prompt: "",
          })
          expect(await SystemPrompt.instructions()).toBe("")
          expect(await SystemPrompt.provider(resultRecoveryModel)).toEqual([""])
        })
      } finally {
        read.mockRestore()
      }
    },
  })
})
