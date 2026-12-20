import { afterAll, beforeEach, expect, test } from "bun:test"
import { Database as SQLite } from "bun:sqlite"
import path from "node:path"
import { collectLLMText } from "../../src/llm/activity"
import { Instance } from "../../src/project/instance"
import { ProjectTable } from "../../src/project/project.sql"
import { RsiConversation as Conversation } from "../../src/rsi/conversation"
import { collectDecisionStream } from "../../src/rsi/decision-stream"
import { GatewayRsiDaemon } from "../../src/rsi/gateway-daemon"
import { GenomeRepository, createGitCommitPlumbing } from "../../src/rsi/genome-repo"
import { inspectionSnapshot, inspectionTools } from "../../src/rsi/inspection-tools"
import { scheduleGatewayCuration } from "../../src/rsi/learning-queue"
import { RsiOperationStore as Store, type Operation } from "../../src/rsi/operation-store"
import { RsiPublicationAuthority } from "../../src/rsi/publication-authority"
import { applyRsiRetention } from "../../src/rsi/retention"
import { RsiConversationMessageTable, RsiGenomeGenerationTable } from "../../src/rsi/rsi.sql"
import {
  RsiConversationListResponseSchema,
  RsiConversationSnapshotSchema,
  RsiConversationStreamEventSchema,
  RsiDomainError,
  RsiEvolveRequestSchema,
  type RsiConversationStreamEvent,
} from "../../src/rsi/types"
import { Server } from "../../src/server/server"
import { Database, eq, sql } from "../../src/storage/db"
import { SCHEMA_DDL } from "../../src/storage/ddl"
import { DATABASE_MIGRATIONS } from "../../src/storage/migrations"
import { DATABASE_APPLICATION_ID, migrateSchema } from "../../src/storage/schema-migration"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import { rsiProject } from "./project"

const scope = { scope: "global", projectID: null } as const

beforeEach(async () => {
  await GatewayRsiDaemon.stop()
  await resetMemoryDatabase()
  GenomeRepository.clearCaches()
  Store.start()
})

afterAll(async () => {
  await GatewayRsiDaemon.stop()
  await resetMemoryDatabase()
})

async function mutation() {
  const { deployment: expected } = await GenomeRepository.ensureInitialized(scope)
  return { ...scope, expected, idempotencyKey: crypto.randomUUID() }
}

function context(op: Operation) {
  return { operationID: op.id, correlationID: op.correlation_id, scopeKey: op.scope_key }
}

function start(op: Operation) {
  return Conversation.startStream({
    ...context(op),
    role: "assistant",
    participant: "curator",
    kind: "assistant_turn",
    metadata: { modelID: "curator" },
  })
}

test("upgrades a populated v21 database and keeps ordered, sanitized conversation rows across reopen", async () => {
  await using temp = await memoryDirectory()
  const databasePath = path.join(temp.path, "v21.sqlite")
  const sqlite = new SQLite(databasePath)
  try {
    sqlite.exec("PRAGMA journal_mode=WAL; BEGIN")
    for (const migration of DATABASE_MIGRATIONS.slice(0, 21)) sqlite.exec(migration.ddl ?? migration.sql!)
    sqlite.exec(`PRAGMA application_id=${DATABASE_APPLICATION_ID}; PRAGMA user_version=21;
      INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,due_ms,created_ms,updated_ms)
      VALUES('before','global','existing','before','evolve','{}','noop','noop',1,1,1); COMMIT`)
    expect(
      migrateSchema({
        sqlite,
        databasePath,
        applicationId: DATABASE_APPLICATION_ID,
        migrations: DATABASE_MIGRATIONS,
        currentDDL: SCHEMA_DDL,
        validate: () => expect(sqlite.query("pragma integrity_check").get()).toEqual({ integrity_check: "ok" }),
      }),
    ).toMatchObject({ action: "migrated", from: 21, to: DATABASE_MIGRATIONS.at(-1)!.version })
    expect(sqlite.query("SELECT id,state FROM rsi_operation").get()).toEqual({ id: "before", state: "noop" })
    expect(
      sqlite.query("SELECT name,strict FROM pragma_table_list WHERE name='rsi_conversation_message'").get(),
    ).toEqual({ name: "rsi_conversation_message", strict: 1 })
  } finally {
    sqlite.close()
  }
  const request = RsiEvolveRequestSchema.parse({ ...(await mutation()), note: "  Check exports  " })
  const { op } = Store.enqueue("evolve", request)
  expect(Store.enqueue("evolve", request).op.id).toBe(op.id)
  const turn = start(op)
  turn.appendText("token=")
  turn.appendText("sensitive")
  turn.appendReasoning("a".repeat(31_999) + "🚀")
  turn.complete({ metadata: { nested: { apiKey: "private", label: "password=example" } } })
  Database.close()
  const snapshot = Conversation.get(op.correlation_id)
  expect(snapshot.messages.map(({ seq, role, content }) => [seq, role, content])).toEqual([
    [1, "user", "Check exports"],
    [2, "assistant", "token=<redacted>"],
  ])
  expect(snapshot.messages[1].reasoning).toBe("a".repeat(31_999) + "🚀")
  expect(snapshot.messages[1].metadata).toEqual({
    modelID: "curator",
    nested: { apiKey: "[redacted]", label: "password=<redacted>" },
  })
}, 30000)

test("committed upserts, live reasoning and content, checkpoints and terminal state share one message", async () => {
  const { op } = Store.enqueue("evolve", await mutation())
  const events: RsiConversationStreamEvent[] = []
  const unsubscribe = Conversation.subscribe(op.correlation_id, (event) => events.push(event))
  try {
    const turn = start(op)
    turn.appendReasoning("Inspect")
    turn.appendText("Result")
    expect(Conversation.get(op.correlation_id).messages.at(-1)).toMatchObject({
      id: turn.id,
      status: "streaming",
      reasoning: "Inspect",
      content: "Result",
    })
    await Bun.sleep(320)
    const persisted = () =>
      Database.use((db) =>
        db.select().from(RsiConversationMessageTable).where(eq(RsiConversationMessageTable.id, turn.id)).get(),
      )
    expect(persisted()).toMatchObject({ status: "streaming", content: "Result", reasoning: "Inspect" })
    turn.appendText(" ready")
    turn.complete({ metadata: { structuredDecision: { action: "noop" } } })
    expect(persisted()).toMatchObject({
      status: "completed",
      content: "Result ready",
      reasoning: "Inspect",
      metadata: { modelID: "curator", structuredDecision: { action: "noop" } },
    })
    expect(events).toMatchObject([
      { type: "message.upsert", message: { id: turn.id, status: "streaming", content: "" } },
      { type: "message.delta", id: turn.id, field: "reasoning", delta: "Inspect" },
      { type: "message.delta", id: turn.id, field: "content", delta: "Result" },
      { type: "message.delta", id: turn.id, field: "content", delta: " ready" },
      { type: "message.upsert", message: { id: turn.id, status: "completed", content: "Result ready" } },
    ])
  } finally {
    unsubscribe()
  }
})

test("text collection forwards reasoning, and a rolled-back finish keeps the same active owner", async () => {
  const { op } = Store.enqueue("evolve", await mutation())
  const turn = start(op)
  const events: RsiConversationStreamEvent[] = []
  const unsubscribe = Conversation.subscribe(op.correlation_id, (event) => events.push(event))
  try {
    expect(() =>
      Database.immediateTransaction<void>((db) => {
        Store.finish(db, op, "failed", "operation_interrupted")
        throw new RsiDomainError("genome_conflict")
      }),
    ).toThrow("genome_conflict")
    async function* chunks() {
      yield { type: "start-step" }
      yield { type: "reasoning-delta", text: "Review" }
      yield { type: "text-delta", text: "Done" }
      yield { type: "finish-step", finishReason: "stop" }
    }
    const text = await collectLLMText({
      context: { sessionID: "curation", provider: "local", model: "test" },
      external: new AbortController().signal,
      start: () => ({ stream: chunks() }),
      onReasoningDelta: turn.appendReasoning,
      onTextDelta: turn.appendText,
    })
    expect(text).toBe("Done")
    turn.fail(new Error("password=example"), { metadata: { attempt: 1 } })
    expect(events).toMatchObject([
      { type: "message.delta", field: "reasoning", delta: "Review" },
      { type: "message.delta", field: "content", delta: "Done" },
      {
        type: "message.upsert",
        message: { id: turn.id, status: "error", metadata: { error: "password=<redacted>", attempt: 1 } },
      },
    ])
    expect(Conversation.get(op.correlation_id)).toMatchObject({ activeOperationID: op.id, messageCount: 2 })
  } finally {
    unsubscribe()
  }
})

test("proposer steps preserve inspection call order, real tool outputs and the last structured decision", async () => {
  const { op } = Store.enqueue("evolve", await mutation())
  const tools = inspectionTools(
    inspectionSnapshot({
      ...scope,
      searchParent: new Map([["prompts/system.txt", "Use source evidence."]]),
      deployed: { files: new Map(), sources: new Map() },
      allowedModules: ["prompt"],
      allowBuiltinToolEvolution: false,
      evidence: [],
    }),
  )
  const input = { view: "search_parent" } as const
  const read = { ref: "search_parent:prompts/system.txt" }
  async function* chunks() {
    yield { type: "start-step" }
    yield { type: "reasoning-delta", text: "Compare prompts" }
    yield { type: "tool-call", toolCallId: "list", toolName: "list_genome_assets", input }
    yield { type: "tool-call", toolCallId: "read", toolName: "read_genome_asset", input: read }
    yield {
      type: "tool-result",
      toolCallId: "read",
      output: await tools.read_genome_asset.execute!(read, { toolCallId: "read", messages: [], context: {} }),
    }
    yield {
      type: "tool-result",
      toolCallId: "list",
      output: await tools.list_genome_assets.execute!(input, { toolCallId: "list", messages: [], context: {} }),
    }
    yield { type: "finish-step", finishReason: "tool-calls" }
    yield { type: "start-step" }
    yield { type: "text-delta", text: '{"action":"noop"}' }
    yield { type: "finish-step", finishReason: "stop" }
  }
  const model = { providerID: "local", id: "test" }
  await Conversation.observeDecision(context(op), "proposer", model, async (observer) =>
    JSON.parse(
      await collectDecisionStream({
        ...observer,
        context: { sessionID: "decision", provider: model.providerID, model: model.id },
        maxSteps: 2,
        external: new AbortController().signal,
        start: () => ({ stream: chunks() }),
      }),
    ),
  )
  expect(Conversation.get(op.correlation_id).messages.slice(1)).toMatchObject([
    { participant: "proposer", status: "completed", reasoning: "Compare prompts" },
    {
      participant: "tool",
      kind: "tool_call",
      status: "completed",
      metadata: { toolCallID: "list", input, output: { items: [{ ref: read.ref }] } },
    },
    {
      participant: "tool",
      status: "completed",
      metadata: { toolCallID: "read", input: read, output: { lines: ["Use source evidence."] } },
    },
    { participant: "proposer", status: "completed", metadata: { structuredDecision: { action: "noop" } } },
  ])
})

test("interrupt and finish settle buffered and durable streaming rows before the Gateway outcome", async () => {
  for (const state of ["failed", "noop"] as const) {
    const { op } = Store.enqueue("evolve", await mutation())
    const turn = start(op)
    turn.appendReasoning("Partial")
    Conversation.recordToolCall({
      ...context(op),
      toolCallID: "pending",
      toolName: "inspect_evidence",
      input: { refs: ["revision"] },
    })
    Database.immediateTransaction((db) => {
      if (state === "failed") Store.interrupt(db, op, new RsiDomainError("operation_interrupted"))
      else Store.finish(db, op, state, "no_changes")
    })
    turn.complete()
    const status = state === "failed" ? "error" : "completed"
    expect(Conversation.get(op.correlation_id)).toMatchObject({
      status: state,
      activeOperationID: null,
      messages: [
        { participant: "user" },
        { id: turn.id, status, reasoning: "Partial" },
        { participant: "tool", status },
        {
          participant: "gateway",
          kind: "outcome",
          status,
          metadata: {
            state,
            reasonCode: state === "failed" ? "operation_interrupted" : "no_changes",
            costMicro: 0,
          },
        },
      ],
    })
  }
})

test("approval uses the staged deployment, and a real rollback retires the original conversation's undo action", async () => {
  const request = await mutation()
  const { op } = Store.enqueue("evolve", { ...request, note: "Keep source links" })
  const pointer = GenomeRepository.getPointerSync("global")!
  const candidateCommit = createGitCommitPlumbing({
    repoDir: pointer.repoPath,
    tree: new Map([["prompts/system.txt", "Retain source links."]]),
    parentCommits: [],
    message: "Preserve links",
  })
  const changedAssets = [
    { kind: "prompt" as const, key: "prompts/system.txt", action: "added" as const, bytesDelta: 20 },
  ]
  Database.immediateTransaction((db) => {
    db.insert(RsiGenomeGenerationTable)
      .values({
        scope_key: "global",
        scope: "global",
        commit_sha: candidateCommit,
        parent_commits: [],
        tier: 2,
        origin: "slow_evolve",
        title: "Preserve links",
        hypothesis: "Links make reviews easier",
        version_notes: "Retain source links.",
        changed_assets: changedAssets,
        status: "staged_l2",
      })
      .run()
    Store.finish(db, op, "staged", "approval_required", { commit: candidateCommit })
  })
  const staged = Conversation.get(op.correlation_id)
  expect(staged.stagedOperation).toEqual({
    operationID: op.id,
    candidateCommit,
    baseCommitSha: "factory",
    deployment: request.expected,
    title: "Preserve links",
    versionNotes: "Retain source links.",
    tier: 2,
    changedAssets,
  })
  const approve = Store.enqueue("approve", { ...(await mutation()), stagedOperationID: op.id, candidateCommit }).op
  expect(Conversation.get(op.correlation_id)).toMatchObject({
    activeOperationID: approve.id,
    messages: [
      { role: "user", content: "Keep source links" },
      { kind: "outcome", metadata: { state: "staged" } },
      {
        role: "user",
        operationID: approve.id,
        metadata: { action: "approve", stagedOperationID: op.id, candidateCommit },
      },
    ],
  })
  Database.immediateTransaction((db) => {
    Store.finish(db, Store.row(db, op.id), "promoted", "approved")
    db.run(
      sql`INSERT INTO rsi_activation VALUES(${approve.id},'global',${candidateCommit},${request.expected.activationID},NULL)`,
    )
    db.run(sql`UPDATE rsi_genome_pointer SET active_id=${approve.id},rev=rev+1 WHERE scope_key='global'`)
    Store.finish(db, approve, "activated", "promoted", { commit: candidateCommit })
  })
  const current = Conversation.get(op.correlation_id)
  const deployment = GenomeRepository.getPointerSync("global")!.deployment
  expect(current).toMatchObject({
    status: "activated",
    canRollback: true,
    activationID: approve.id,
    rollbackTarget: {
      activationID: approve.id,
      currentCommitSha: candidateCommit,
      targetCommitSha: "factory",
      targetActivationID: request.expected.activationID,
      deployment,
    },
  })
  const rollback = Store.enqueue("rollback", {
    ...(await mutation()),
    expected: current.rollbackTarget!.deployment,
    targetActivationID: current.rollbackTarget!.targetActivationID,
    reason: "Undo link policy",
  }).op
  await Store.launch(rollback, RsiPublicationAuthority.execute)
  expect(Store.get(rollback.id)).toMatchObject({ state: "activated", candidateCommit: "factory" })
  expect(Conversation.get(op.correlation_id)).toMatchObject({
    status: "activated",
    canRollback: false,
    rollbackTarget: null,
  })
  expect(Conversation.list({ scope: "global" }).conversations[0]).toMatchObject({
    activationID: approve.id,
    canRollback: false,
  })
})

test("cancellation and rejection record the user's decision on the targeted evolution", async () => {
  for (const action of ["reject", "cancel"] as const) {
    const { op } = Store.enqueue("evolve", await mutation())
    if (action === "reject") Database.immediateTransaction((db) => Store.finish(db, op, "staged", "approval_required"))
    else start(op).appendText("In progress")
    const cancel = Store.enqueue("cancel", { ...(await mutation()), operationID: op.id }).op
    await Store.launch(cancel, RsiPublicationAuthority.execute)
    const snapshot = Conversation.get(op.correlation_id)
    expect(snapshot.messages.slice(-2)).toMatchObject([
      { role: "user", kind: "request", operationID: cancel.id, metadata: { action, targetOperationID: op.id } },
      { role: "gateway", kind: "outcome", metadata: { state: action === "reject" ? "rejected" : "cancelled" } },
    ])
    if (action === "cancel") expect(snapshot.messages[1]).toMatchObject({ status: "error", content: "In progress" })
  }
})

test("scheduled project patrols record one automatic request and retention protects active conversations", async () => {
  const projectID = "patrol"
  const project = { scope: "project", projectID } as const
  Database.immediateTransaction((db) =>
    db.insert(ProjectTable).values({ id: projectID, worktree: "/patrol", sandboxes: [] }).run(),
  )
  await GenomeRepository.ensureInitialized(project)
  const now = Date.now()
  const { scheduled } = Database.immediateTransaction((db) => {
    for (let index = 0; index < 16; index++) {
      const id = "observed-" + index
      const at = now - (48 - index * 2) * 3_600_000
      db.run(sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,result,due_ms,created_ms,updated_ms)
        VALUES(${id},'project:patrol',${id},${id},'observe','{"kind":"task"}','done','observed','{"terminal":"resolved"}',${at},${at},${at})`)
    }
    return scheduleGatewayCuration(db, { ...project, now, hasPruneCandidate: true })
  })
  expect(scheduled).toMatchObject({ state: "queued", request: { automatic: true } })
  await Store.launch(scheduled!, async ({ op }) => {
    Database.immediateTransaction((db) => Store.finish(db, op, "noop", "curated_noop"))
  })
  expect(Conversation.list(project).conversations).toMatchObject([
    { correlationID: scheduled!.correlation_id, automatic: true, messageCount: 2, status: "noop" },
  ])
  expect(Conversation.get(scheduled!.correlation_id).messages[0]).toMatchObject({
    participant: "gateway",
    kind: "request",
    metadata: { automatic: true, mode: "curate" },
  })
  const { op } = Store.enqueue("evolve", await mutation())
  applyRsiRetention(now + 181 * 86_400_000)
  expect(Conversation.list().conversations.map((item) => item.correlationID)).toEqual([op.correlation_id])
})

test("publication reports actual evaluation measurements and phase transitions", async () => {
  const { op } = Store.enqueue("edit", {
    ...(await mutation()),
    title: "Improve memory guidance",
    path: "prompts/modes/memory.txt",
    content: "Keep source references.",
  })
  const phases: string[] = []
  const unsubscribe = Conversation.subscribe(op.correlation_id, (event) => {
    if (event.type === "state.updated") phases.push(event.snapshot.latestOperation!.phase)
  })
  try {
    await Store.launch(op, RsiPublicationAuthority.execute)
    const result = Store.details(op.id)
    expect(result).toMatchObject({ state: "rejected", reasonCode: "evaluation_incomplete" })
    expect(phases).toEqual(["preparing", "evaluating", "evaluating", "deciding", "rejected"])
    expect(Conversation.get(op.correlation_id).messages).toMatchObject([
      {
        role: "gateway",
        kind: "evaluation",
        metadata: {
          candidateCommit: result.candidateCommit,
          replayPlanID: result.plans[0].id,
          planState: result.plans[0].state,
          reports: result.evaluation!.reports,
        },
      },
      { role: "gateway", kind: "outcome", metadata: { state: result.state, reasonCode: result.reasonCode } },
    ])
  } finally {
    unsubscribe()
  }
}, 30000)

test("global reads and Gateway event stream deliver the snapshot, buffered deltas and committed terminal state", async () => {
  await using project = await rsiProject("conversation-http")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const app = Server.App()
      const { op } = Store.enqueue("evolve", { ...(await mutation()), note: "Review the export" })
      const base = "/global/rsi/conversations"
      const list = await app.request(base + "?scope=global&limit=1")
      expect(list.status).toBe(200)
      expect(RsiConversationListResponseSchema.parse(await list.json()).conversations).toMatchObject([
        { correlationID: op.correlation_id, status: "running", messageCount: 1 },
      ])
      const read = await app.request(base + "/" + op.correlation_id)
      expect(read.status).toBe(200)
      const snapshot = RsiConversationSnapshotSchema.parse(await read.json())
      expect(snapshot.messages[0]).toMatchObject({ role: "user", content: "Review the export" })
      for (const path of [base + "/unknown", base + "/unknown/stream", "/gateway/rsi/conversations/unknown/stream"]) {
        const missing = await app.request(path)
        expect(missing.status).toBe(404)
        expect(await missing.json()).toMatchObject({ error: { code: "operation_not_found" } })
      }
      const abort = new AbortController()
      const response = await app.request("/gateway/rsi/conversations/" + op.correlation_id + "/stream", {
        signal: abort.signal,
      })
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toStartWith("text/event-stream")
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
      let data = ""
      async function next() {
        while (true) {
          const boundary = data.indexOf("\n\n")
          if (boundary >= 0) {
            const frame = data.slice(0, boundary)
            data = data.slice(boundary + 2)
            if (frame.startsWith("data:")) return RsiConversationStreamEventSchema.parse(JSON.parse(frame.slice(5)))
          } else {
            const chunk = await reader.read()
            if (chunk.done) throw new Error("Conversation stream closed early")
            data += chunk.value
          }
        }
      }
      try {
        const turn = start(op)
        turn.appendReasoning("Compare sources")
        expect(await next()).toEqual({ type: "conversation.connected", snapshot })
        expect(await next()).toMatchObject({ type: "message.upsert", message: { id: turn.id, status: "streaming" } })
        expect(await next()).toMatchObject({ type: "message.delta", field: "reasoning", delta: "Compare sources" })
        turn.appendText("Checked")
        expect(await next()).toMatchObject({ type: "message.delta", field: "content", delta: "Checked" })
        Database.immediateTransaction((db) => Store.finish(db, op, "noop", "no_changes"))
        expect(await next()).toMatchObject({ type: "message.upsert", message: { id: turn.id, status: "completed" } })
        expect(await next()).toMatchObject({ type: "message.upsert", message: { kind: "outcome" } })
        expect(await next()).toEqual({ type: "state.updated", snapshot: Conversation.get(op.correlation_id) })
      } finally {
        abort.abort()
        await reader.cancel()
      }
    },
  })
}, 30000)
