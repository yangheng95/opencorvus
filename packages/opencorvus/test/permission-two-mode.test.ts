import * as ControlLease from "@/engine/control-lease"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { Server as McpServer } from "@modelcontextprotocol/sdk/server/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { CallToolRequestSchema, GetTaskPayloadRequestSchema, GetTaskRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js"
import { Bus } from "@/bus"
import { MCP } from "@/mcp"
import { Config } from "@/config/config"
import { PermissionAuthority } from "@/permission/authority"
import { permissionDescriptor } from "@/permission/invocation"
import { validateCurrentPermissionLedger } from "@/permission/ledger-facts"
import {
  PermissionExecutionResultTable,
  PermissionLedgerTable,
  PermissionPolicyTable,
} from "@/permission/permission.sql"
import { Identifier } from "@/id/id"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Project } from "@/project/project"
import { deleteProject } from "@/project/delete"
import { Session } from "@/session"
import { EngineService } from "@/task-api"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionDeletionCleanupTestHooks } from "@/session/deletion-cleanup"
import { ToolPartOutcomeTable } from "@/session/session.sql"
import { Database, and, desc, eq } from "@/storage/db"
import { withTimeout } from "@/util/await-with-timeout"
import { EngineControlActivationLeaseGrantTable } from "@/engine/engine.sql"
import { acquireControlLease, ControlLeaseFenceLostError, currentControlLease, releaseControlLease } from "@/engine/control-lease"
import { observeProcessLiveness } from "@/engine/process-liveness"
import { currentRuntimeOccurrenceID } from "@/runtime/process-occurrence"
import { randomUUID } from "node:crypto"
import { appendFile, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { memoryDirectory, memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { conversationAuthority } from "./fixture/conversation-authority"
import { AttachmentStore } from "@/storage/attachment-store"
import { ReadTool } from "@/tool/read"
import { Tool } from "@/tool/tool"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function invocation(sessionID: string, call: string, args: unknown = { url: "https://example.test/approved" }) {
  return {
    projectID: Instance.project.id,
    sessionID,
    messageID: `msg_${call}`,
    toolCallID: `call_${call}`,
    providerKind: "builtin" as const,
    providerID: "builtin",
    toolName: "webfetch",
    args,
  }
}

function currentEffect(attemptID: string) {
  const lease = currentControlLease("effect", attemptID)
  if (!lease) throw new Error(`Execution ${attemptID} has no effect lease`)
  const grant = Database.use((db) => db.select().from(EngineControlActivationLeaseGrantTable)
    .where(eq(EngineControlActivationLeaseGrantTable.lease_id, lease.id))
    .orderBy(desc(EngineControlActivationLeaseGrantTable.ordinal)).get())
  if (!grant) throw new Error(`Execution ${attemptID} has no lease grant`)
  return { lease, grant }
}

function autoApproveAsked() {
  return Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) =>
    PermissionAuthority.reply({
      requestID: properties.id,
      decision: "allow_once",
      actorID: "test-operator",
      autoReply: false,
    }).then(() => undefined),
  )
}

describe("permission execution physical owners", () => {
  test("retains a live exact effect owner through bootstrap reconciliation and result commit", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const stop = autoApproveAsked()
      const session = await Session.create({ kind: "assistant", title: "Physical permission owner" })
      const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
      const execution = PermissionAuthority.authorizeAndExecute(invocation(session.id, "live-effect"), async () => {
        entered.resolve()
        await release.promise
        return { output: "Exact live effect result" }
      })
      void execution.catch(() => undefined)
      try {
        await entered.promise
        const started = (await PermissionAuthority.history()).find((row) => row.event_type === "execution_started")!
        const admitted = currentEffect(started.attempt_id!)
        expect(admitted.lease.owner_occurrence_id).toBe(currentRuntimeOccurrenceID())
        expect(observeProcessLiveness(admitted.lease.owner_occurrence_id)).toBe("exact_live")
        await expect(PermissionAuthority.authorizeAndExecute(invocation(session.id, "live-effect"), async () => ({ output: "other" })))
          .rejects.toMatchObject({
            name: "AwaitTimeoutError", label: `Permission execution ${started.attempt_id} settlement`, ms: 10_000,
          })
        {
          using statements = spyOn(Database.Client().$client, "prepare")
          PermissionAuthority.reconcileInterruptedAttempts()
          const reads = statements.mock.calls.filter(([query]) => query.includes("engine_control_activation_lease"))
          expect(reads).toHaveLength(2) // Execution and its grant, then the process receipt.
        }
        expect((await PermissionAuthority.history()).map((row) => row.event_type)).toEqual([
          "execution_started", "allowed_once", "requested",
        ])
        release.resolve()
        expect(await execution).toEqual({ output: "Exact live effect result" })
        expect(await PermissionAuthority.authorizeAndExecute(invocation(session.id, "live-effect"), async () => ({ output: "other" })))
          .toEqual({ output: "Exact live effect result" })
        const settled = currentEffect(started.attempt_id!)
        expect({ id: settled.lease.id, owner: settled.lease.owner_occurrence_id, grant: settled.grant }).toEqual({
          id: admitted.lease.id, owner: admitted.lease.owner_occurrence_id, grant: admitted.grant,
        })
        expect(settled.lease.expires_at).toBeLessThan(settled.grant.expires_at)
        expect((await PermissionAuthority.history()).map((row) => row.event_type)).toEqual([
          "execution_succeeded", "execution_started", "allowed_once", "requested",
        ])
      } finally { stop(); release.resolve(); await execution.catch(() => undefined) }
    } })
  })

  test("reconciles each Project's own execution facts while a different Project has a live effect", async () => {
    await using first = await memoryProject("permission-owner-first")
    await using second = await memoryProject("permission-owner-second")
    const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>()
    let firstProjectID = ""
    const execution = Instance.provide({ directory: first.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const stopFirst = autoApproveAsked()
      firstProjectID = Instance.project.id
      const session = await Session.create({ kind: "assistant", title: "First Project effect" })
      try {
        return await PermissionAuthority.authorizeAndExecute(invocation(session.id, "first-project-effect"), async () => {
          entered.resolve(); await release.promise; return "First Project public result"
        })
      } finally {
        stopFirst()
      }
    } })
    void execution.catch(() => undefined)
    try {
      await entered.promise
      await Instance.provide({ directory: second.path, fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const stopSecond = autoApproveAsked()
        PermissionAuthority.reconcileInterruptedAttempts()
        const session = await Session.create({ kind: "assistant", title: "Second Project effect" })
        try {
          expect(await PermissionAuthority.authorizeAndExecute(invocation(session.id, "second-project-effect"), async () => "Second Project public result"))
            .toBe("Second Project public result")
        } finally {
          stopSecond()
        }
        const history = await PermissionAuthority.history()
        expect(history.map((row) => row.event_type)).toEqual([
          "execution_succeeded", "execution_started", "allowed_once", "requested",
        ])
        expect(history.find((row) => row.event_type === "requested")?.project_id).toBe(Instance.project.id)
      } })
      release.resolve()
      expect(await execution).toBe("First Project public result")
      await Instance.provide({ directory: first.path, fn: async () => {
        const history = await PermissionAuthority.history()
        expect(history.find((row) => row.event_type === "requested")?.project_id).toBe(firstProjectID)
        expect(history.map((row) => row.event_type)).toEqual([
          "execution_succeeded", "execution_started", "allowed_once", "requested",
        ])
      } })
    } finally { release.resolve(); await execution.catch(() => undefined) }
  })

  test("resumes the same MCP protocol task after an exact live owner's explicit lease handback", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "MCP explicit handback" })
      const input = { ...invocation(session.id, "mcp-handback"), providerKind: "mcp" as const,
        providerID: "public-mcp-fixture", providerDigest: "public-mcp-fixture-v1" }
      const remote = { taskId: "public-task-406", status: "working" as const, ttl: null,
        createdAt: new Date().toISOString(), lastUpdatedAt: new Date().toISOString() }
      const wake = Promise.withResolvers<void>()
      let delayed!: Promise<PermissionAuthority.McpTask>
      await expect(PermissionAuthority.authorizeAndExecute(input, async () => {
        expect(PermissionAuthority.requireMcpExecutionContext()).toEqual({ recovering: false, task: undefined })
        PermissionAuthority.recordMcpTask(remote)
        delayed = wake.promise.then(() => PermissionAuthority.recordMcpTask({ ...remote, statusMessage: "late" }))
        throw new Error("Public MCP transport released its original task")
      })).rejects.toThrow("Public MCP transport released its original task")
      const started = (await PermissionAuthority.history()).find((row) => row.event_type === "execution_started")!
      const handedBack = currentEffect(started.attempt_id!)
      expect(handedBack.lease.owner_occurrence_id).toBe(currentRuntimeOccurrenceID())
      expect(observeProcessLiveness(handedBack.lease.owner_occurrence_id)).toBe("exact_live")
      expect(handedBack.lease.expires_at).toBeLessThan(handedBack.grant.expires_at)
      expect(await PermissionAuthority.authorizeAndExecute(input, async () => {
        expect(PermissionAuthority.requireMcpExecutionContext()).toEqual({ recovering: true, task: remote })
        for (const statusMessage of ["checking", "checking", "packing", "checking"]) {
          PermissionAuthority.recordMcpTask({ ...remote, statusMessage })
        }
        PermissionAuthority.recordMcpTask({ ...remote, status: "completed" })
        return { taskId: remote.taskId, output: "Original remote task result" }
      })).toEqual({ taskId: remote.taskId, output: "Original remote task result" })
      wake.resolve()
      await expect(delayed).rejects.toBeInstanceOf(ControlLeaseFenceLostError)
      const history = await PermissionAuthority.history()
      expect(history.filter(row => row.event_type === "mcp_task_status").reverse().map(row => row.metadata?.task))
        .toEqual([
          { ...remote, statusMessage: "checking" }, { ...remote, statusMessage: "packing" },
          { ...remote, statusMessage: "checking" }, { ...remote, status: "completed" },
        ])
      expect(history.slice(0, 2).map(row => row.event_type)).toEqual(["stale", "execution_succeeded"])
      Database.use(validateCurrentPermissionLedger)
    } })
  })

  test("an open callback must still own the effect lease when publishing MCP progress", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "MCP progress owner" })
      const input = { ...invocation(session.id, "progress-owner"), providerKind: "mcp" as const,
        providerID: "progress", providerDigest: "progress-v1" }
      const task = { taskId: "progress", status: "working" as const, ttl: null,
        createdAt: new Date().toISOString(), lastUpdatedAt: new Date().toISOString() }
      await expect(PermissionAuthority.authorizeAndExecute(input, async () => {
        PermissionAuthority.recordMcpTask(task)
        const attempt = (await PermissionAuthority.history())[0]!.attempt_id!
        const { lease } = currentEffect(attempt)
        expect(releaseControlLease({ target: "effect", targetID: attempt, leaseID: lease.id,
          ownerOccurrenceID: lease.owner_occurrence_id, now: Date.now() })).toBe(true)
        return PermissionAuthority.recordMcpTask({ ...task, statusMessage: "after release" })
      })).rejects.toBeInstanceOf(ControlLeaseFenceLostError)
      expect(await PermissionAuthority.authorizeAndExecute(input, async () =>
        PermissionAuthority.requireMcpExecutionContext())).toEqual({ recovering: true, task })
    } })
  })

  for (const handback of [true, false]) {
    test(`concurrent MCP retries share the original task result after ${handback ? "handback" : "completion"}`, async () => {
      await using project = await memoryProject()
      await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Concurrent MCP recovery" })
        const input = { ...invocation(session.id, "mcp-overlap"), providerKind: "mcp" as const,
          providerID: "public-mcp-fixture", providerDigest: "public-mcp-fixture-v1" }
        const task = { taskId: "original-task", status: "working" as const, ttl: null,
          createdAt: new Date().toISOString(), lastUpdatedAt: new Date().toISOString() }
        const recorded = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
        const result = { taskId: task.taskId, output: "Completed original task" }
        const first = PermissionAuthority.authorizeAndExecute(input, async () => {
          PermissionAuthority.recordMcpTask(task)
          recorded.resolve()
          await finish.promise
          if (handback) throw new Error("Connection released")
          return result
        }).catch(error => error.message)
        await recorded.promise
        const admitted = Promise.withResolvers<void>()
        let arrivals = 0, writers = 1
        using hook = PermissionAuthority.TestHooks.installAfterAuthorizationBeforeExecutionStart(() => {
          if (++arrivals === 3) admitted.resolve()
        })
        const retry = (signal?: AbortSignal) => PermissionAuthority.authorizeAndExecute(input, async () => {
          writers++
          expect(PermissionAuthority.requireMcpExecutionContext()).toEqual({ recovering: true, task })
          return result
        }, signal)
        const controller = new AbortController()
        const cancelled = retry(controller.signal).catch(error => error)
        const waiting = Promise.all([retry(), retry()])
        try {
          await admitted.promise
          await new Promise<void>(resolve => setImmediate(resolve))
          const reason = new Error("Cancelled one local retry")
          controller.abort(reason)
          expect(await cancelled).toBe(reason)
          expect((await PermissionAuthority.history())[0]).toMatchObject({
            event_type: "mcp_task_created", metadata: { task },
          })
        } finally { finish.resolve() }
        expect(await first).toEqual(handback ? "Connection released" : result)
        expect(await waiting).toEqual([result, result])
        expect(writers).toBe(handback ? 2 : 1)
        expect((await PermissionAuthority.history()).map(row => row.event_type)).toEqual([
          "stale", "execution_succeeded", "mcp_task_created", "execution_started", "allowed_once", "requested",
        ])
        Database.use(validateCurrentPermissionLedger)
      } })
    }, 60_000)
  }

  for (const scenario of ["result", "status", "invalid-output", "invalid-content", "processing"] as const) {
    test(`MCP task result contract at ${scenario}`, async () => {
      await using project = await memoryProject()
      const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair()
      const server = new McpServer({ name: "controlled", version: "1" }, {
        capabilities: { tools: {}, tasks: { requests: { tools: { call: {} } } } },
      })
      const client = new Client({ name: "reader", version: "1" })
      const task = { taskId: "count-task", status: "working" as const, pollInterval: 1, ttl: null,
        createdAt: new Date().toISOString(), lastUpdatedAt: new Date().toISOString() }
      const tool = { name: "count", inputSchema: { type: "object" as const }, execution: { taskSupport: "required" as const },
        outputSchema: { type: "object" as const, required: ["count"], properties: { count: { type: "integer" } } } }
      const methods: string[] = []
      server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [tool] }))
      server.setRequestHandler(CallToolRequestSchema, async request => {
        methods.push(request.method)
        return { task }
      })
      server.setRequestHandler(GetTaskRequestSchema, async request => {
        methods.push(`get ${request.params.taskId}`)
        if (scenario === "status" && methods.length === 2) throw new Error("Interrupted query")
        return { ...task, status: "completed" as const }
      })
      server.setRequestHandler(GetTaskPayloadRequestSchema, async request => {
        methods.push(`result ${request.params.taskId}`)
        if (scenario === "result" && methods.length === 3) throw new Error("Interrupted receipt")
        if (scenario === "invalid-content") return { content: [{ type: "text", text: 14 }], structuredContent: { count: 7 } }
        return { content: [], structuredContent: { count: scenario === "result" || scenario === "processing" ? 7 : "invalid" } }
      })
      try {
        await server.connect(serverTransport)
        await client.connect(clientTransport)
        const [definition] = (await client.listTools()).tools
        const input = await Instance.provide({ directory: project.path, fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "MCP task result" })
          return { ...invocation(session.id, "count", {}), providerKind: "mcp" as const,
            providerID: "controlled", providerDigest: "count-v1", toolName: tool.name }
        } })
        const invoke = () => PermissionAuthority.authorizeAndExecute(input, async () => {
          const result = await MCP.callToolWithTaskRecovery({ client, tool: definition!, args: {}, timeout: 5_000 })
          if (scenario === "processing") throw new Error("Local count processing failed")
          return result
        })
        if (scenario === "result" || scenario === "status") {
          await Instance.provide({ directory: project.path, fn: async () => {
            await expect(invoke()).rejects.toThrow("Interrupted")
          } })
          await Instance.disposeAll()
          await Database.awaitEffectIdle(10_000)
          Database.close()
        }
        await Instance.provide({ directory: project.path, fn: async () => {
          if (scenario === "result") {
            const result = { content: [], structuredContent: { count: 7 } }
            expect(await invoke()).toEqual(result)
            expect(await invoke()).toEqual(result)
            expect(methods).toEqual(["tools/call", "get count-task", "result count-task", "result count-task"])
          } else {
            if (scenario === "processing") await expect(invoke()).rejects.toThrow("Local count processing failed")
            else await expect(invoke()).rejects.toMatchObject({
              code: -32602, message: expect.stringContaining(scenario === "invalid-content" ? "content[0]" : "count"),
            })
            await expect(invoke()).rejects.toThrow("count")
            expect(methods).toEqual(["tools/call", "get count-task",
              ...(scenario === "status" ? ["get count-task"] : []), "result count-task"])
          }
          const [outcome] = (await PermissionAuthority.history()).filter(row => row.outcome_slot)
          expect(outcome?.event_type).toBe(scenario === "result" ? "execution_succeeded" : "execution_failed")
          Database.use(validateCurrentPermissionLedger)
        } })
      } finally {
        await client.close()
        await server.close()
      }
    }, 60_000)
  }

  for (const owner of ["missing", "opaque"] as const) {
    test(`preserves the complete ${owner}-owner started ledger as unproven recovery evidence`, async () => {
      await using project = await memoryProject()
      await Instance.provide({ directory: project.path, fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const stop = autoApproveAsked()
        const session = await Session.create({ kind: "assistant", title: `${owner} execution evidence` })
        let request: PermissionAuthority.Request | undefined
        using hook = PermissionAuthority.TestHooks.installAfterAuthorizationBeforeExecutionStart((value) => {
          request = value
          throw new Error("Controlled pre-execution admission boundary")
        })
        try {
          await expect(PermissionAuthority.authorizeAndExecute(invocation(session.id, `${owner}-evidence`), async () => "unused"))
            .rejects.toThrow("Controlled pre-execution admission boundary")
        } finally {
          stop()
        }
        const attempt = Identifier.deterministic("permission", `attempt\0${request!.id}`)
        const authorized = (await PermissionAuthority.history()).find((row) => row.event_type === "allowed_once")!
        Database.immediateTransaction((db) => {
          db.insert(PermissionLedgerTable).values({ id: Identifier.ascending("permission"), request_id: request!.id,
            event_type: "execution_started", attempt_id: attempt, source_event_id: authorized.id, time_created: Date.now() }).run()
          if (owner === "opaque") acquireControlLease({ target: "effect", targetID: attempt,
            ownerOccurrenceID: "opaque-historical-effect-owner", now: Date.now(), leaseMilliseconds: 120000 })
        })
        const before = await PermissionAuthority.history()
        PermissionAuthority.reconcileInterruptedAttempts()
        expect(await PermissionAuthority.history()).toEqual(before)
        expect(before.map((row) => row.event_type)).toEqual(["execution_started", "allowed_once", "requested"])
      } })
    })
  }

  test.each([
    ["BigInt", 1n],
    ["omitted JSON value", { toJSON: () => undefined }],
  ] as const)("retains the original execution start after serialization failure for %s", async (_, result) => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const stop = autoApproveAsked()
      const session = await Session.create({ kind: "assistant", title: "Unrepresentable effect result" })
      try {
        await expect(PermissionAuthority.authorizeAndExecute(invocation(session.id, "serialization-boundary"), async () => result))
          .rejects.toBeInstanceOf(TypeError)
      } finally {
        stop()
      }
      Database.use((db) => validateCurrentPermissionLedger(db))
      const before = await PermissionAuthority.history()
      const started = before.find((row) => row.event_type === "execution_started")!
      expect(currentEffect(started.attempt_id!).lease.owner_occurrence_id).toBe(currentRuntimeOccurrenceID())
      PermissionAuthority.reconcileInterruptedAttempts()
      expect(await PermissionAuthority.history()).toEqual(before)
      expect(before.map((row) => row.event_type)).toEqual(["execution_started", "allowed_once", "requested"])
    } })
  })
})

async function nextRequest(run: () => Promise<unknown>) {
  let resolveRequest!: (request: PermissionAuthority.Request) => void
  const asked = new Promise<PermissionAuthority.Request>((resolve) => (resolveRequest = resolve))
  const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => resolveRequest(properties))
  const execution = run()
  const request = await asked
  stop()
  return { request, execution }
}

describe("two-mode permission authority", () => {
  test("attachment reads share the physical target across project observations, rules and foreign approvals", async () => {
    await using home = await memoryProject("attachment-home")
    await using peer = await memoryProject("attachment-peer")
    const ref = await Instance.provide({
      directory: home.path,
      fn: () => AttachmentStore.write(Instance.project.id, Buffer.from("design notes"), "text/plain", "art.txt"),
    })
    const location = AttachmentStore.nameFromUrl(ref.url)!
    const target = await realpath(AttachmentStore.resolveAbsolute(location.projectID, location.name)!)
    await Instance.provide({
      directory: peer.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Authorized copy" })
        const reader = await ReadTool.init()
        const executionAuthority = await conversationAuthority(session.id)
        const args = { filePath: ref.url, asAttachment: true }
        const call = invocation(session.id, "read-foreign-original", args)
        const abort = AbortSignal.timeout(10_000)
        const pending = await nextRequest(() => PermissionAuthority.authorizeAndExecute(
          { ...call, toolName: "read" },
          () => reader.execute(args, {
            sessionID: session.id, messageID: call.messageID, callID: call.toolCallID, agent: "coding",
            abort, messages: [], metadata() {}, executionAuthority, executionSurface: Tool.executionSurface(["read"], []),
          }),
          abort,
        ))
        await PermissionAuthority.reply({
          requestID: pending.request.id, decision: "allow_once", actorID: "test-operator", autoReply: false,
        })
        const outcome = await pending.execution
        expect(pending.request).toMatchObject({
          effectClass: "read_local",
          scope: {
            resource: { scope_type: "filesystem", paths: [target] },
            grant_pattern: { kind: "filesystem_path", operation: "read", paths: [target] },
          },
        })
        const url = `/attachment/${session.projectID}/${location.name}`
        expect(outcome).toMatchObject({ metadata: { source: { ...ref, url } } })
        expect(await AttachmentStore.readVerifiedReference({ projectID: session.projectID, url }))
          .toEqual({ reference: { ...ref, url }, bytes: Buffer.from("design notes") })
      },
    })
    await Instance.provide({
      directory: home.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Read design input" })
        const reader = await ReadTool.init()
        const executionAuthority = await conversationAuthority(session.id)
        const read = (args: { filePath: string } | { files: string[] }) => {
          const call = invocation(session.id, Identifier.ascending("call"), args)
          const abort = AbortSignal.timeout(5000)
          return PermissionAuthority.authorizeAndExecute({ ...call, toolName: "read" }, () => reader.execute(args, {
            sessionID: session.id, messageID: call.messageID, callID: call.toolCallID, agent: "coding",
            abort, messages: [], metadata() {}, executionAuthority, executionSurface: Tool.executionSurface(["read"], []),
          }), abort)
        }
        for (const filePath of [ref.url, `attachment:${location.name}`, `attachment://${location.name}`, target]) {
          expect((await read({ filePath })).output).toContain("design notes")
        }
        const relative = path.relative(home.path, target).replaceAll("\\", "/")
        await Config.updateProjectPatch({ permission_rules: { deny: [`Read(${relative})`] } })
        await expect(read({ filePath: ref.url })).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
        await expect(read({ files: [ref.url] })).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
      },
    })
  }, 30_000)

  test("a foreign session produces a configuration ownership error before policy admission", async () => {
    await using owner = await memoryProject("permission-owner")
    await using peer = await memoryProject("permission-peer")
    const session = await Instance.provide({
      directory: owner.path,
      fn: () => Session.create({ kind: "assistant", title: "Foreign session" }),
    })
    await Instance.provide({ directory: peer.path, fn: async () => {
      const input = invocation(session.id, "wrong-project")
      await expect(PermissionAuthority.authorizeAndExecute(input, async () => "result"))
        .rejects.toThrow(`Configuration owner does not match expected project ${input.projectID}`)
    } })
  }, 30_000)

  test("a projected delivery uses the owner's live mode in a separate execution directory", async () => {
    await using project = await memoryProject()
    const worker = await mkdtemp(path.join(project.path, "worker-"))
    const root = await Instance.provide({ directory: project.path, fn: async () => {
      await Project.addSandbox(Instance.project.id, worker)
      await Config.updateProjectPatch({ permission_mode: "workspace_auto" })
      return Session.create({ kind: "assistant", title: "Delivery owner" })
    } })
    await Instance.provide({ directory: worker, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "workspace_auto" })
      const session = await Session.create({ kind: "build", parentID: root.id, title: "Delivery" })
      await runOutsideInstanceContext(() => Instance.provide({
        directory: project.path,
        fn: () => Config.updateProjectPatch({ permission_mode: "full_access" }),
      }))
      expect((await Config.get()).permission_mode).toBe("workspace_auto")
      const stop = autoApproveAsked()
      try {
        const result = await PermissionAuthority.authorizeAndExecute({
          ...invocation(session.id, "delivery", {}),
          providerKind: "projected",
          providerID: "build.merge-back",
          providerDigest: "projection:build.merge-back",
          toolName: "merge_back",
        }, async () => Instance.directory)
        expect(result).toBe(worker)
        const history = await PermissionAuthority.history()
        expect(history.find(row => row.event_type === "requested")?.mode).toBe("full_access")
        expect(history.find(row => row.event_type === "allowed_once")?.actor_id).toBe("full-access-policy")
        Database.use(validateCurrentPermissionLedger)
      } finally {
        stop()
      }
    } })
  }, 30_000)

  for (const decision of ["allow_once", "deny"] as const) {
    test(`a primary directory reply releases the live invocation in its session directory (${decision})`, async () => {
      await using project = await memoryProject()
      const worker = await mkdtemp(path.join(project.path, "worker-"))
      await Instance.provide({ directory: project.path, fn: async () => {
        await Project.addSandbox(Instance.project.id, worker)
        await Config.updateProjectPatch({ permission_mode: "ask" })
      } })
      await Instance.provide({
        directory: worker,
        fn: async () => {
          await Config.updateProjectPatch({ permission_mode: "full_access" })
          const session = await Session.create({ kind: "assistant", title: "Worker approval" })
          const controller = new AbortController()
          const pending = await nextRequest(() => PermissionAuthority.authorizeAndExecute(
            invocation(session.id, "directory-approval"), async () => Instance.directory, controller.signal,
          ).catch(error => error))
          try {
            expect(pending.request.mode).toBe("ask")
            await runOutsideInstanceContext(() => Instance.provide({
              directory: project.path,
              fn: async () => {
                expect(Instance.project.id).toBe(session.projectID)
                await PermissionAuthority.reply({
                  requestID: pending.request.id, decision, actorID: "operator", autoReply: false,
                })
              },
            }))
            if (decision === "allow_once") {
              expect(await pending.execution).toBe(worker)
              expect((await PermissionAuthority.history()).map(row => row.event_type)).toEqual([
                "execution_succeeded", "execution_started", "allowed_once", "requested",
              ])
            } else {
              expect(await pending.execution).toBeInstanceOf(PermissionAuthority.RejectedError)
              expect((await PermissionAuthority.history()).map(row => row.event_type)).toEqual(["denied", "requested"])
            }
            Database.use(validateCurrentPermissionLedger)
          } finally {
            controller.abort()
            await pending.execution
          }
        },
      })
    }, 30_000)
  }

  for (const source of ["allow", "deny", "grant", "operator"] as const) {
    test(`a decision wakes the original approval waiter on exact reentry (${source})`, async () => {
      await using project = await memoryDirectory()
      await Instance.provide({ directory: project.path, fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Re-enter pending approval" })
        const filePath = path.join(project.path, "receipt.txt")
        await writeFile(filePath, "reviewed\n")
        const input = {
          ...invocation(session.id, "pending", { filePath, content: "applied" }), toolName: "write",
        }
        const controller = new AbortController()
        const run = (signal?: AbortSignal) => PermissionAuthority.authorizeAndExecute(input, async () => {
          await appendFile(filePath, "applied\n")
          return readFile(filePath, "utf8")
        }, signal).catch(error => {
          if (error instanceof PermissionAuthority.RejectedError) return { denied: error.requestID }
          throw error
        })
        const first = await nextRequest(() => run(controller.signal))
        try {
          if (source === "grant") {
            const other = path.join(project.path, "notes.txt")
            const seed = await nextRequest(() => PermissionAuthority.authorizeAndExecute({
              ...invocation(session.id, "notes", { filePath: other, content: "notes" }), toolName: "write",
            }, () => writeFile(other, "notes")))
            await PermissionAuthority.reply({ requestID: seed.request.id, decision: "allow_project", actorID: "operator" })
            await seed.execution
          } else if (source !== "operator") {
            await Config.updateProjectPatch({ permission_rules: { [source]: ["Write"] } })
          }
          const sibling = source === "operator" ? await nextRequest(() => run(controller.signal)) : undefined
          if (sibling) {
            expect(sibling.request).toStrictEqual(first.request)
            await PermissionAuthority.reply({ requestID: first.request.id, decision: "allow_once", actorID: "operator" })
          }
          const repeated = await (sibling?.execution ?? run())
          const original = await withTimeout(first.execution, 5000, "Original approval waiter after settlement")
          const ledger = (await PermissionAuthority.history()).filter(row => row.request_id === first.request.id)
          const applied = "reviewed\napplied\n"
          const expected = source === "deny" ? { denied: first.request.id } : applied
          expect({ original, repeated, file: await readFile(filePath, "utf8"), ledger: ledger.map(row => row.event_type) }).toEqual({
            original: expected, repeated: expected, file: source === "deny" ? "reviewed\n" : applied,
            ledger: source === "deny" ? ["denied", "requested"]
              : ["execution_succeeded", "execution_started", source === "grant" ? "grant_used" : "allowed_once", "requested"],
          })
          Database.use(validateCurrentPermissionLedger)
        } finally {
          controller.abort()
          await Promise.allSettled([first.execution])
        }
      } })
    })
  }

  test("cancelling one approval waiter keeps the same request available to its live sibling", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const session = await Session.create({ kind: "assistant", title: "Shared permission waiters" })
      const input = invocation(session.id, "shared-approval")
      const controller = new AbortController()
      const first = await nextRequest(() => PermissionAuthority.authorizeAndExecute(
        input, async () => "first", controller.signal,
      ).catch(error => error))
      const second = await nextRequest(() => PermissionAuthority.authorizeAndExecute(input, async () => "second"))
      expect(second.request).toEqual(first.request)
      const reason = new Error("Local caller cancelled")
      controller.abort(reason)
      expect(await first.execution).toBe(reason)
      expect(await PermissionAuthority.list()).toEqual([second.request])
      await PermissionAuthority.reply({ requestID: second.request.id, decision: "allow_once",
        actorID: "operator", autoReply: false })
      expect(await second.execution).toBe("second")
      expect((await PermissionAuthority.history()).map(row => row.event_type)).toEqual([
        "execution_succeeded", "execution_started", "allowed_once", "requested",
      ])
      Database.use(validateCurrentPermissionLedger)
    } })
  }, 30_000)

  test.each([
    { policy: "default", patch: {}, actor: "full-access-policy" },
    { policy: "full preset", patch: { security_preset: "full-access" }, actor: "full-access-policy" },
    { policy: "read-only", patch: { sandbox: { mode: "read-only" } }, actor: "test-operator" },
    { policy: "workspace", patch: { sandbox: { mode: "workspace-write" } }, actor: "test-operator" },
    { policy: "network", patch: { sandbox: { allow_network: false } }, actor: "test-operator" },
    { policy: "domains", patch: { sandbox: { allowed_domains: ["example.com"] } }, actor: "test-operator" },
    { policy: "kernel", patch: { sandbox: { require_kernel_isolation: true } }, actor: "test-operator" },
    { policy: "protected", patch: { sandbox: { protected_workspace_subpaths: ["vault"] } }, actor: "test-operator" },
    { policy: "sensitive", patch: { sandbox: { denied_sensitive_subpaths: ["secret"] } }, actor: "test-operator" },
    { policy: "auto preset", patch: { security_preset: "auto", sandbox: { allow_network: true } }, actor: "test-operator" },
    { policy: "rule", patch: { permission_rules: { ask: ["Bash"] } }, actor: "test-operator" },
  ])("Full access records the correct single-command escalation decision for $policy", async ({ patch, actor }) => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ ...patch, permission_mode: "full_access" })
      const session = await Session.create({ kind: "assistant", title: "Single command" })
      const args = {
        command: "echo approved", description: "Print marker",
        sandbox_permissions: "require_escalated", justification: "Check one host command",
      }
      const stop = autoApproveAsked()
      try {
        const result = await PermissionAuthority.authorizeAndExecute({
          ...invocation(session.id, "escalation", args), toolName: "bash",
        }, async () => "admitted")
        expect(result).toBe("admitted")
        const history = await PermissionAuthority.history()
        expect(history.find(row => row.event_type === "requested")).toMatchObject({
          mode: actor === "test-operator" ? "ask" : "full_access",
          scope: { resource: { sandbox_permissions: args.sandbox_permissions, justification: args.justification } },
        })
        expect(history.filter(row => row.event_type === "allowed_once").map(row => row.actor_id)).toEqual([actor])
        Database.use(validateCurrentPermissionLedger)
      } finally {
        stop()
      }
    } })
  }, 30_000)

  test("uses Full access when permission mode is omitted", async () => {
    expect(Config.Info.parse({}).permission_mode).toBe("full_access")
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Default full access authority" })
        const result = await PermissionAuthority.authorizeAndExecute(
          invocation(session.id, "default-full-access"),
          async () => "default-result",
        )
        expect(result).toBe("default-result")
        const history = await PermissionAuthority.history()
        expect(history.map((row) => row.event_type)).toEqual([
          "stale",
          "allowed_once",
          "requested",
        ])
        const identities = history.flatMap((row) =>
          [row.id, row.request_id, row.attempt_id, row.source_event_id, row.decision_slot, row.outcome_slot].filter(
            (value): value is string => Boolean(value),
          ),
        )
        expect(
          identities.every((id) => id.length <= Identifier.MAX_LENGTH && Identifier.isCanonical("permission", id)),
        ).toBe(true)
        const request = history.find((row) => row.event_type === "requested")!
        expect(
          [request.policy_revision, request.provider_digest, request.fingerprint].every(
            (value) => value?.length === 64,
          ),
        ).toBe(true)
      },
    })
  })

  test("explicit permission_mode configuration is captured once by the Session permission policy fact", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          permission_mode: "full_access",
        })
        const session = await Session.create({ kind: "assistant", title: "Migrated permission config" })
        await PermissionAuthority.authorizeAndExecute(invocation(session.id, "migration-first"), async () => "one")
        await PermissionAuthority.authorizeAndExecute(invocation(session.id, "migration-second"), async () => "two")
        const policies = Database.use((db) => db.select().from(PermissionPolicyTable).all())
        expect(policies).toHaveLength(1)
        expect(policies[0]).toMatchObject({
          mode: "full_access",
          session_id: session.id,
          project_id: Instance.project.id,
        })
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const changed = await Session.create({ kind: "assistant", title: "Changed permission mode" })
        const pending = await nextRequest(() =>
          PermissionAuthority.authorizeAndExecute(invocation(changed.id, "migration-mode-changed"), async () => "two"),
        )
        await PermissionAuthority.reply({
          requestID: pending.request.id,
          decision: "deny",
          actorID: "test-operator",
          autoReply: false,
        })
        await expect(pending.execution).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
        expect(Database.use((db) => db.select().from(PermissionPolicyTable).all())).toHaveLength(2)
      },
    })
  })

  test("Ask me records a pattern project grant, reuses it across the same origin, and asks again for a different origin", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Ask authority" })
        const first = await nextRequest(() =>
          PermissionAuthority.authorizeAndExecute(invocation(session.id, "first"), async () => "first-result"),
        )
        expect(first.request).toMatchObject({
          mode: "ask",
          toolName: "webfetch",
          effectClass: "network_read",
          choices: ["allow_once", "allow_project", "deny"],
        })
        const resolved = await PermissionAuthority.reply({
          requestID: first.request.id,
          decision: "allow_project",
          actorID: "test-operator",
          autoReply: false,
        })
        expect(resolved).toMatchObject({ decision: "allow_project", request: { id: first.request.id } })
        expect(await first.execution).toBe("first-result")

        expect(
          await PermissionAuthority.authorizeAndExecute(
            invocation(session.id, "second", { url: "https://example.test/another-path" }),
            async () => "grant-result",
          ),
        ).toBe("grant-result")

        const reused = (await PermissionAuthority.history()).find((row) => row.event_type === "grant_used")!
        expect({ slot: reused.decision_slot, request: reused.request_id, actor: reused.actor_id }).toEqual({
          slot: reused.request_id, request: reused.request_id, actor: "saved-grant-policy",
        })
        expect(await PermissionAuthority.list()).toEqual([])

        const changed = await nextRequest(() =>
          PermissionAuthority.authorizeAndExecute(
            invocation(session.id, "changed", { url: "https://other.example.test/changed" }),
            async () => "changed-result",
          ),
        )
        await PermissionAuthority.reply({
          requestID: changed.request.id,
          decision: "deny",
          actorID: "test-operator",
          autoReply: false,
        })
        await expect(changed.execution).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)

        expect((await PermissionAuthority.grants()).map((row) => row.decision_scope)).toEqual(["project"])
        expect((await PermissionAuthority.history()).map((row) => row.event_type)).toEqual([
          "denied",
          "requested",
          "execution_succeeded",
          "execution_started",
          "grant_used",
          "requested",
          "execution_succeeded",
          "execution_started",
          "grant_created",
          "requested",
        ])
      },
    })
  })

  test("Project deletion terminals reusable grants before a same-path Project occurrence asks again", async () => {
    await using project = await memoryProject()
    const original = await Project.fromDirectory(project.path)
    let grantID = ""
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Project grant before deletion" })
        const first = await nextRequest(() =>
          PermissionAuthority.authorizeAndExecute(invocation(session.id, "before-project-delete"), async () => "ran"),
        )
        await PermissionAuthority.reply({
          requestID: first.request.id,
          decision: "allow_project",
          actorID: "project-owner",
          autoReply: false,
        })
        await expect(first.execution).resolves.toBe("ran")
        grantID = (await PermissionAuthority.grants())[0]!.id
      },
    })

    await deleteProject(original.project, {
      actor: "user",
      source: "project.delete",
      surface: "api",
      requestID: "permission_project_generation_boundary",
      reason: "Delete the Project occurrence that owns a reusable permission grant",
    })
    const expired = Database.use((db) =>
      db
        .select()
        .from(PermissionLedgerTable)
        .where(and(eq(PermissionLedgerTable.event_type, "expired"), eq(PermissionLedgerTable.source_event_id, grantID)))
        .get(),
    )
    const recreated = await Project.fromDirectory(project.path)
    expect({
      expired: expired && { actor: expired.actor_id, source: expired.source_event_id },
      projectID: recreated.project.id,
    }).toEqual({
      expired: { actor: "project-deletion", source: grantID },
      projectID: original.project.id,
    })

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Project grant after recreation" })
        let resolveAsked!: (request: PermissionAuthority.Request) => void
        const asked = new Promise<PermissionAuthority.Request>((resolve) => (resolveAsked = resolve))
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => resolveAsked(properties))
        const execution = PermissionAuthority.authorizeAndExecute(
          invocation(session.id, "after-project-delete"),
          async () => "must-wait-for-new-owner",
        )
        const outcome = await Promise.race([
          asked.then((request) => ({ kind: "asked" as const, request })),
          execution.then((value) => ({ kind: "executed" as const, value })),
        ])
        stop()
        expect(outcome).toMatchObject({ kind: "asked", request: { projectID: original.project.id } })
        if (outcome.kind !== "asked") throw new Error("Recreated Project reused a deleted occurrence's grant")
        await PermissionAuthority.reply({
          requestID: outcome.request.id,
          decision: "deny",
          actorID: "new-project-owner",
          autoReply: false,
        })
        await expect(execution).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
      },
    })
  })

  test("Full access executes built-in and MCP calls while retaining auditable outcomes", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "full_access" })
        const session = await Session.create({ kind: "assistant", title: "Full authority" })
        expect(await PermissionAuthority.authorizeAndExecute(invocation(session.id, "builtin"), async () => 1)).toBe(1)
        expect(
          await PermissionAuthority.authorizeAndExecute(
            {
              ...invocation(session.id, "mcp", { query: "current docs" }),
              providerKind: "mcp",
              providerID: "controlled-local-mcp",
              providerDigest: "controlled-local-mcp-v1",
              toolName: "lookup",
            },
            async () => 2,
          ),
        ).toBe(2)
        expect((await PermissionAuthority.history()).map((row) => row.event_type).sort()).toEqual(
          [
            "allowed_once", "allowed_once", "execution_started", "execution_succeeded",
            "requested", "requested", "stale", "stale",
          ],
        )
      },
    })
  })

  test("an event consumer can decide during publication without losing the authorization wake", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Synchronous permission reply" })
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) =>
          PermissionAuthority.reply({
            requestID: properties.id,
            decision: "allow_once",
            actorID: "synchronous-test-operator",
            autoReply: false,
          }).then(() => undefined),
        )
        try {
          await expect(
            PermissionAuthority.authorizeAndExecute(invocation(session.id, "synchronous"), async () => "executed"),
          ).resolves.toBe("executed")
        } finally {
          stop()
        }
      },
    })
  })

  test("project-scoped permission authority resolves exact owned facts when unowned historical residue exists", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const orphanRequestID = Identifier.ascending("permission")
        Database.transaction((db) =>
          db
            .insert(PermissionLedgerTable)
            .values({
              id: Identifier.ascending("permission"),
              request_id: orphanRequestID,
              event_type: "grant_created",
              decision_scope: "project",
              decision_slot: orphanRequestID,
              actor_id: "historical-owner",
              time_created: Date.now(),
            })
            .run(),
        )
        const session = await Session.create({ kind: "assistant", title: "Owned permission history" })
        let ownedRequestID = ""
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, ({ properties }) => {
          ownedRequestID = properties.id
          return PermissionAuthority.reply({
            requestID: properties.id,
            decision: "allow_once",
            actorID: "current-project-operator",
            autoReply: false,
          }).then(() => undefined)
        })
        let result: string
        try {
          result = await PermissionAuthority.authorizeAndExecute(
            invocation(session.id, "owned-with-orphan"),
            async () => "owned-result",
          )
        } finally {
          stop()
        }
        const history = await PermissionAuthority.history()
        expect({
          result,
          requests: [...new Set(history.map((row) => row.request_id))],
          events: history.map((row) => row.event_type).sort(),
        }).toEqual({
          result: "owned-result",
          requests: [ownedRequestID],
          events: ["allowed_once", "execution_started", "execution_succeeded", "requested"],
        })
      },
    })
  })

  test("reply and stale settlement converge on one durable typed decision", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Concurrent permission settlement" })
        const pending = await nextRequest(() =>
          PermissionAuthority.authorizeAndExecute(invocation(session.id, "concurrent-settlement"), async () => "ran"),
        )
        // The winning decision can settle the invocation before the peer finishes delivering its receipt.
        const outcome = pending.execution.then(value => ({ value }), (error: unknown) => ({ error }))
        const [reply, stale] = await Promise.all([
          PermissionAuthority.reply({
            requestID: pending.request.id,
            decision: "allow_once",
            actorID: "concurrent-operator",
            autoReply: false,
          }),
          PermissionAuthority.settleStale(pending.request.id, "concurrent input invalidation"),
        ])
        expect(reply.eventID).toBe(stale.eventID)
        expect(reply.decision).toBe(stale.decision)
        const decisions = (await PermissionAuthority.history()).filter(
          (row) => row.decision_slot === pending.request.id,
        )
        expect(decisions).toHaveLength(1)
        if (reply.decision === "deny") expect(await outcome).toEqual({ error: expect.any(PermissionAuthority.RejectedError) })
        else expect(await outcome).toEqual({ value: "ran" })
      },
    })
  })

  test("permission rejection preserves the decision source through repeated invocations", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const session = await Session.create({ kind: "assistant", title: "Permission messages" })
      for (const source of ["operator", "automatic", "stale"] as const) {
        const input = invocation(session.id, source)
        const run = () => PermissionAuthority.authorizeAndExecute(input, async () => "report").catch(error => error)
        const pending = await nextRequest(run)
        const requestID = pending.request.id
        const reason = "Review this first"
        if (source === "stale") await PermissionAuthority.settleStale(requestID, reason)
        else await PermissionAuthority.reply({
          requestID, decision: "deny", actorID: "permission-request-hook", message: reason, autoReply: source === "automatic",
        })
        const message = source === "operator" ? "The operator denied this Tool call: Review this first"
          : source === "stale" ? "The permission request is no longer current: Review this first" : reason
        for (const error of [await pending.execution, await run()]) {
          expect(error).toBeInstanceOf(PermissionAuthority.RejectedError)
          expect(error).toMatchObject({ name: "PermissionRejectedError", requestID, source, message })
        }
      }
      Database.use(validateCurrentPermissionLedger)
    } })
  })

  test("Session deletion cancels a pending request and retains its authorization history", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Cancelled permission owner" })
        const pending = await nextRequest(() =>
          PermissionAuthority.authorizeAndExecute(invocation(session.id, "cancelled"), async () => "must-not-run"),
        )
        const rejected = pending.execution.catch((error) => error)
        await EngineService.deleteSession(session.id, { projectID: session.projectID })
        expect(await rejected).toBeInstanceOf(PermissionAuthority.RejectedError)
        expect(await rejected).toMatchObject({
          source: "cancelled", requestID: pending.request.id,
          message: `The permission request was cancelled: Session tree ${session.id} deleted before the Tool invocation ran`,
        })
        expect((await PermissionAuthority.history()).map((row) => row.event_type)).toEqual(["cancelled", "requested"])
      },
    })
  })

  test("Session deletion fences a Permission admitted after real Prompt cancellation and settles its waiter", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Permission deletion admission race" })
        const owner = SessionPromptState.start(session.id, session.directory)
        if (!owner) throw new Error("Expected the real Session Prompt owner")
        let executed = false
        let permissionDisposition: Promise<unknown> | undefined
        let hookRuns = 0
        await using hook = SessionDeletionCleanupTestHooks.installBeforeManifestCreate(async (rootSessionID) => {
          if (rootSessionID !== session.id || hookRuns++ > 0) return
          const asked = nextRequest(() =>
            PermissionAuthority.authorizeAndExecute(invocation(session.id, "delete-race"), async () => {
              executed = true
              return "must-not-run"
            }),
          )
          const pending = await asked
          permissionDisposition = pending.execution
            .catch((error) => error)
            .finally(() => SessionPromptState.finish(session.id, owner, session.directory))
        })

        const deletion = await EngineService.deleteSession(session.id, { projectID: session.projectID })
        const settled = await permissionDisposition
        expect({
          deletion,
          permissionRejected: settled instanceof PermissionAuthority.RejectedError,
          history: (await PermissionAuthority.history()).map((row) => row.event_type),
          executed,
        }).toEqual({
          deletion: {
            ok: true,
            status: "physically_deleted",
            sessionID: session.id,
            sessionHistoryRetained: false,
            authorizationAuditRetained: true,
            retainedProjectMemoryEntries: 0,
            cleanupOperationID: expect.any(String),
            residue: [],
          },
          permissionRejected: true,
          history: ["cancelled", "requested"],
          executed: false,
        })
      },
    })
  })

  test("scope fingerprints redact secrets and bind exact provider and arguments", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const first = (await permissionDescriptor({
          providerKind: "mcp",
          providerID: "fixture",
          providerDigest: "fixture-v1",
          toolName: "send",
          args: { token: "secret-value", destination: "alpha" },
        }))!
        const second = (await permissionDescriptor({
          providerKind: "mcp",
          providerID: "fixture",
          providerDigest: "fixture-v1",
          toolName: "send",
          args: { token: "secret-value", destination: "beta" },
        }))!
        expect((first.scope.resource as Record<string, unknown>).arguments).toEqual({
          token: "<redacted>",
          destination: "alpha",
        })
        expect(new Set([first.fingerprint, second.fingerprint]).size).toBe(2)
        expect(
          (await permissionDescriptor({
            providerKind: "mcp",
            providerID: "fixture",
            providerDigest: "fixture-v1",
            toolName: "send",
            args: {
              callbackUrl: "https://example.test/callback?code=secret-code&state=secret-state#fragment",
              accessTokenValue: "secret-value",
            },
          }))!.scope.resource,
        ).toEqual({
          scope_type: "provider",
          operation: "send",
          arguments: {
            callbackUrl: "https://example.test/callback?<redacted>#<redacted>",
            accessTokenValue: "<redacted>",
          },
          arguments_sha256: expect.any(String),
        })
        expect(
          (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "bash",
            args: { command: "echo safe" },
          }))!.projectGrantEligible,
        ).toBe(true)
        expect(
          (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "bash",
            args: { command: 'echo "unterminated' },
          }))!.projectGrantEligible,
        ).toBe(false)
        expect(
          (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "webfetch",
            args: { url: "https://EXAMPLE.test:443/docs?token=secret#private" },
          }))!.scope.resource,
        ).toEqual({
          scope_type: "network",
          operation: "webfetch",
          endpoint: {
            scheme: "https",
            hostname: "example.test",
            port: "443",
            pathname: "/docs",
            query_sha256: expect.any(String),
            fragment_present: true,
          },
          request_sha256: expect.any(String),
        })
        const structuredShell = (await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "bash",
          args: {
            command: "TOKEN=secret env curl https://example.test/path?secret=value | tee output.txt > audit.log",
            workdir: project.path,
            background: true,
          },
        }))!
        expect(structuredShell.scope.resource).toMatchObject({
          scope_type: "shell",
          ast_sha256: expect.any(String),
          commands: [
            { executable: "curl", argument_sha256: expect.any(String) },
            { executable: "tee", argument_sha256: expect.any(String) },
          ],
          environment_names: ["TOKEN"],
          pipeline_count: 1,
          redirects: [{ operator_sha256: expect.any(String), target_sha256: expect.any(String) }],
          endpoints: ["https://example.test:443/path"],
          background: true,
        })
        const equivalentShell = (await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "bash",
          args: {
            command:
              "TOKEN=secret   env curl https://example.test/path?secret=value | tee output.txt > audit.log # display-only spacing/comment",
            workdir: project.path,
            background: true,
          },
        }))!
        const changedShell = (await permissionDescriptor({
          providerKind: "builtin",
          providerID: "builtin",
          toolName: "bash",
          args: {
            command: "TOKEN=secret env curl https://other.example/path | tee output.txt > audit.log",
            workdir: project.path,
            background: true,
          },
        }))!
        expect(equivalentShell.fingerprint).toBe(structuredShell.fingerprint)
        expect(new Set([changedShell.fingerprint, structuredShell.fingerprint]).size).toBe(2)
        expect(
          (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "schedule",
            args: { action: "create", scope: "project", projectIds: ["beta", "alpha"], recurrence: "RRULE:FREQ=DAILY" },
          }))!.scope.resource,
        ).toMatchObject({
          scope_type: "schedule",
          action: "create",
          target_scope: "project",
          project_ids: ["alpha", "beta"],
          recurrence_sha256: expect.any(String),
        })
        await expect(
          permissionDescriptor({
            providerKind: "mcp",
            providerID: "unbound",
            toolName: "send",
            args: {},
          }),
        ).rejects.toThrow("Permission provider binding is required")
      },
    })
  })

  test("a project symlink read is authorized against its canonical external target", async () => {
    await using project = await memoryProject()
    const external = await mkdtemp(path.join(tmpdir(), "opencorvus-permission-external-"))
    try {
      const target = path.join(external, "controlled.txt")
      const linked = path.join(project.path, "linked-external")
      await writeFile(target, "controlled")
      await symlink(external, linked, process.platform === "win32" ? "junction" : "dir")
      const canonicalProject = await realpath(project.path)
      const canonicalTarget = await realpath(target)
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const descriptor = (await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "read",
            args: { filePath: path.join(linked, "controlled.txt") },
          }))!
          expect(descriptor).toMatchObject({
            effectClass: "read_local",
            projectGrantEligible: true,
            scope: {
              resource: {
                scope_type: "filesystem",
                paths: [canonicalTarget],
                working_directory: canonicalProject,
              },
            },
          })
        },
      })
    } finally {
      await rm(external, { recursive: true, force: true })
    }
  })

  test("grant expiry and stale settlement produce durable typed lifecycles", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Permission lifecycle" })
        const grantRun = await nextRequest(() =>
          PermissionAuthority.authorizeAndExecute(invocation(session.id, "grant-expiry"), async () => "granted"),
        )
        await PermissionAuthority.reply({
          requestID: grantRun.request.id,
          decision: "allow_project",
          actorID: "test-operator",
          autoReply: false,
        })
        await expect(grantRun.execution).resolves.toBe("granted")
        const [grant] = await PermissionAuthority.grants()
        await PermissionAuthority.expire(grant.id, "operator-set expiry elapsed", "expiry-service")
        expect(await PermissionAuthority.grants()).toEqual([])

        const staleRun = await nextRequest(() =>
          PermissionAuthority.authorizeAndExecute(
            invocation(session.id, "stale", { url: "https://example.test/stale" }),
            async () => "must-not-run",
          ),
        )
        const staleOutcome = staleRun.execution.catch(error => error)
        await PermissionAuthority.settleStale(staleRun.request.id, "Tool input changed before execution")
        expect(await staleOutcome).toBeInstanceOf(PermissionAuthority.RejectedError)
        expect((await PermissionAuthority.history()).map((row) => row.event_type)).toContain("expired")
        expect((await PermissionAuthority.history()).map((row) => row.event_type)).toContain("stale")
      },
    })
  })

  test("an unknown execution keeps its owning Project's first reconciliation across retries", async () => {
    await using project = await memoryProject(), peer = await memoryProject("reconciliation-peer")
    const receipt = await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const stop = autoApproveAsked()
        const session = await Session.create({ kind: "assistant", title: "Permission reconciliation" })
        try {
          await expect(PermissionAuthority.authorizeAndExecute(invocation(session.id, "reconcile-source"), async () => 1n))
            .rejects.toBeInstanceOf(TypeError)
        } finally {
          stop()
        }
        const source = (await PermissionAuthority.history()).find((row) => row.event_type === "execution_started")!
        const attemptID = source.attempt_id!
        Database.transaction((db) =>
          db
            .insert(PermissionLedgerTable)
            .values({
              ...source,
              id: Identifier.ascending("permission"),
              attempt_id: attemptID,
              event_type: "outcome_unknown",
              outcome_slot: attemptID,
              source_event_id: source.id,
              reason: "fixture interrupted outcome",
              metadata: null,
              time_created: Date.now(),
            })
            .run(),
        )
        const report = { attemptID, outcome: "execution_succeeded", actorID: "test-operator",
          reason: "verified controlled provider receipt" } as const
        await Instance.provide({ directory: peer.path, fn: async () => {
          await expect(PermissionAuthority.reconcileExecution(report)).rejects.toMatchObject({ name: "NotFoundError" })
        } })
        const [reconciled, retry] = await Promise.all([
          PermissionAuthority.reconcileExecution(report),
          PermissionAuthority.reconcileExecution({ ...report, actorID: "retry", outcome: "execution_failed" }),
        ])
        expect(PermissionAuthority.LedgerEvent.parse(reconciled)).toEqual(retry)
        expect(reconciled).toMatchObject({
          event_type: "execution_reconciled",
          attempt_id: attemptID,
          actor_id: "test-operator",
          metadata: { outcome: "execution_succeeded" },
        })
        await expect(PermissionAuthority.authorizeAndExecute(invocation(session.id, "reconcile-source"), async () => 1))
          .rejects.toBeInstanceOf(PermissionAuthority.OutcomeUnknownError)
        return reconciled
      },
    })
    await Instance.disposeAll()
    await Database.awaitEffectIdle(10_000)
    Database.close()
    const late = { attemptID: receipt.attempt_id!, outcome: "execution_failed", actorID: "late", reason: "late report" } as const
    await Instance.provide({ directory: peer.path, fn: async () => {
      await expect(PermissionAuthority.reconcileExecution(late)).rejects.toMatchObject({ name: "NotFoundError" })
    } })
    await Instance.provide({ directory: project.path, fn: async () => {
      expect(await PermissionAuthority.reconcileExecution(late)).toEqual(receipt)
      const history = await PermissionAuthority.history()
      expect(history.map(row => row.event_type)).toEqual([
        "execution_reconciled", "outcome_unknown", "execution_started", "allowed_once", "requested",
      ])
      expect(receipt.source_event_id).toBe(history[1]!.id)
      Database.use(validateCurrentPermissionLedger)
    } })
  }, 60_000)

  test("a failed execution commits the leased attempt and releases its exact owner", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask" })
      const session = await Session.create({ kind: "assistant", title: "Failed permission attempt" })
      const input = invocation(session.id, "failed")
      const original = new Error("Local execution failed for token=synthetic")
      const stop = autoApproveAsked()
      try {
        await expect(PermissionAuthority.authorizeAndExecute(input, async () => {
          throw original
        })).rejects.toBe(original)
      } finally { stop() }
      const [failure, start] = await PermissionAuthority.history()
      const attempt = start!.attempt_id!
      const reason = "Error: Local execution failed for token=<redacted>"
      expect(failure).toMatchObject({ event_type: "execution_failed", attempt_id: attempt,
        outcome_slot: attempt, reason })
      await expect(PermissionAuthority.authorizeAndExecute(input, async () => "retry"))
        .rejects.toMatchObject({ message: `Permission execution ${attempt} failed. ${reason}` })
      const { lease, grant } = currentEffect(attempt)
      expect(lease.expires_at).toBeLessThan(grant.expires_at)
      Database.use(validateCurrentPermissionLedger)
    } })
  })

  test("a completed execution replays its durable result after a transient heartbeat failure", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const stop = autoApproveAsked()
        const session = await Session.create({ kind: "assistant", title: "Permission result replay" })
        const input = invocation(session.id, "result-replay")
        let effects = 0
        let first: unknown
        let replay: unknown
        try {
          const attempted = Promise.withResolvers<string>()
          const renew = ControlLease.renewControlLease
          using heartbeat = spyOn(ControlLease, "renewControlLease").mockImplementation((input) => {
            if (input.target !== "effect") return renew(input)
            attempted.resolve(input.targetID)
            throw new Error("transient renewal transport failure")
          })
          first = await PermissionAuthority.authorizeAndExecute(input, async () => {
            effects++
            const attempt = await attempted.promise
            expect(currentControlLease("effect", attempt)?.owner_occurrence_id).toBe(currentRuntimeOccurrenceID())
            return { output: "durable result" }
          })
          replay = await PermissionAuthority.authorizeAndExecute(input, async () => {
            effects += 1
            return { output: "duplicate" }
          })
        } finally {
          stop()
        }
        const outcome = (await PermissionAuthority.history()).find((row) => row.event_type === "execution_succeeded")!
        const stored = Database.use((db) => db.select().from(PermissionExecutionResultTable).get())!
        expect({ first, replay, effects, metadata: outcome.metadata, stored }).toEqual({
          first: { output: "durable result" },
          replay: { output: "durable result" },
          effects: 1,
          metadata: null,
          stored: {
            attempt_id: expect.any(String),
            result: { kind: "json", value: { output: "durable result" } },
            time_created: expect.any(Number),
          },
        })
        expect({ event: outcome.event_type, attempt: outcome.outcome_slot })
          .toEqual({ event: "execution_succeeded", attempt: stored.attempt_id })
      },
    })
  }, 90_000)

  test("projects a structured Permission result through the canonical Tool output boundary", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const stop = autoApproveAsked()
        const now = Date.now()
        const session = await Session.create({ kind: "assistant", title: "Structured Permission Tool result" })
        const user = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: now },
          agent: "build",
          model: { providerID: "test", modelID: "permission-result" },
        })
        const assistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "build",
          parentID: user.id,
          time: { created: now + 1 },
          agent: "build",
          providerID: "test",
          modelID: "permission-result",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        const callID = "structured-permission-result"
        const partID = Identifier.ascending("part")
        const running = await Session.updatePart({
          id: partID,
          sessionID: session.id,
          messageID: assistant.id,
          type: "tool",
          callID,
          tool: "dispatch_agent",
          state: {
            status: "running",
            input: { target: "request-interpreter" },
            time: { start: now + 2 },
          },
        })
        if (running.type !== "tool" || running.state.status !== "running") throw new Error("Expected a running dispatch")
        const result = { kind: "accepted", session_id: "ses_structured", dispatch_lineage_id: "art_structured" }
        try {
          await PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: assistant.id,
              toolCallID: callID,
              toolPartID: partID,
              providerKind: "projected",
              providerID: "dispatch_agent",
              providerDigest: "projection:dispatch-agent",
              toolName: "dispatch_agent",
              args: running.state.input,
            },
            async () => result,
          )
        } finally {
          stop()
        }
        const completed = await Session.updatePart({
          ...running,
          state: {
            status: "completed",
            input: running.state.input,
            output: JSON.stringify(result),
            title: "Accepted dispatch",
            metadata: {},
            time: { start: now + 2, end: now + 3 },
          },
        })
        const receipt = Database.use((db) =>
          db.select().from(ToolPartOutcomeTable).where(eq(ToolPartOutcomeTable.request_part_id, partID)).get(),
        )!
        expect({ completed, receipt }).toMatchObject({
          completed: {
            state: {
              status: "completed",
              output: JSON.stringify(result),
              title: "Accepted dispatch",
            },
          },
          receipt: {
            request_part_id: partID,
            data: {
              outcome: "completed",
              resultAttemptID: expect.stringMatching(/^per_/),
              title: "Accepted dispatch",
            },
          },
        })
      },
    })
  })

  test("switching permission_mode dynamically applies immediately on the same active Session while preserving per-request audit facts", async () => {
    await using project = await memoryProject()
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateGlobalPatch({ permission_mode: "full_access" })
          const session = await Session.create({ kind: "assistant", title: "Dynamic permission mode session" })

          // 1. Initial full_access invocation runs immediately without prompting.
          const first = await PermissionAuthority.authorizeAndExecute(
            invocation(session.id, "dynamic-step-1", { url: "https://example.test/step-1" }),
            async () => "step-1-ok",
          )
          expect(first).toBe("step-1-ok")

          // 2. Toggle global permission_mode to ask: the SAME session must immediately prompt on the next call.
          await Config.updateGlobalPatch({ permission_mode: "ask" })
          const second = await nextRequest(() =>
            PermissionAuthority.authorizeAndExecute(
              invocation(session.id, "dynamic-step-2", { url: "https://example.test/step-2" }),
              async () => "step-2-ok",
            ),
          )
          expect(second.request.mode).toBe("ask")
          await PermissionAuthority.reply({
            requestID: second.request.id,
            decision: "allow_once",
            actorID: "dynamic-operator",
            autoReply: false,
          })
          expect(await second.execution).toBe("step-2-ok")

          const policyWhileAsk = Database.use((db) =>
            db.select().from(PermissionPolicyTable).where(eq(PermissionPolicyTable.session_id, session.id)).all(),
          )
          expect(policyWhileAsk).toHaveLength(1)
          // Immutable initial policy fact remains intact while live mode dynamically switched to ask.
          expect(policyWhileAsk[0]?.mode).toBe("full_access")

          // 3. Toggle global permission_mode back to full_access: the SAME session immediately resumes auto-allow.
          await Config.updateGlobalPatch({ permission_mode: "full_access" })
          const third = await PermissionAuthority.authorizeAndExecute(
            invocation(session.id, "dynamic-step-3", { url: "https://example.test/step-3" }),
            async () => "step-3-ok",
          )
          expect(third).toBe("step-3-ok")

          const policyAfterFull = Database.use((db) =>
            db.select().from(PermissionPolicyTable).where(eq(PermissionPolicyTable.session_id, session.id)).all(),
          )
          expect(policyAfterFull).toHaveLength(1)
          expect(policyAfterFull[0]?.mode).toBe("full_access")

          // Immutable ledger requested rows retain the exact mode active at each invocation.
          const requestedRows = (await PermissionAuthority.history())
            .filter((row) => row.event_type === "requested")
            .sort((a, b) => (a.tool_call_id ?? "").localeCompare(b.tool_call_id ?? ""))
          expect(requestedRows.map((row) => ({ call: row.tool_call_id, mode: row.mode }))).toEqual([
            { call: "call_dynamic-step-1", mode: "full_access" },
            { call: "call_dynamic-step-2", mode: "ask" },
            { call: "call_dynamic-step-3", mode: "full_access" },
          ])
        },
      })
    } finally {
      await Config.updateGlobalPatch({ permission_mode: null }).catch(() => undefined)
    }
  })

  test("built-in skill and mission_skill are read-only observations in ask mode while honoring deny rules and external provider boundaries", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const session = await Session.create({ kind: "assistant", title: "Skill read-only observation" })

        expect(
          await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "skill",
            args: { name: "work-artifacts" },
          }),
        ).toBeUndefined()
        expect(
          await permissionDescriptor({
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "mission_skill",
            args: { name: "general" },
          }),
        ).toBeUndefined()

        const skillOut = await PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: "msg_skill_read",
            toolCallID: "call_skill_read",
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "skill",
            args: { name: "work-artifacts" },
          },
          async () => "loaded-skill",
        )
        const missionSkillOut = await PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: "msg_mission_skill_read",
            toolCallID: "call_mission_skill_read",
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "mission_skill",
            args: { name: "general" },
          },
          async () => "loaded-mission-skill",
        )
        expect({ skillOut, missionSkillOut, pending: await PermissionAuthority.list() }).toEqual({
          skillOut: "loaded-skill",
          missionSkillOut: "loaded-mission-skill",
          pending: [],
        })

        // Explicit permission_rules.deny still blocks built-in skill invocation.
        await Config.updateProjectPatch({ permission_rules: { deny: ["skill(*)"] } })
        await expect(
          PermissionAuthority.authorizeAndExecute(
            {
              projectID: Instance.project.id,
              sessionID: session.id,
              messageID: "msg_skill_denied",
              toolCallID: "call_skill_denied",
              providerKind: "builtin",
              providerID: "builtin",
              toolName: "skill",
              args: { name: "work-artifacts" },
            },
            async () => "blocked",
          ),
        ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
        await Config.updateProjectPatch({ permission_rules: null })

        // External MCP tool named 'skill' retains external_effect classification and prompts in ask mode.
        const externalDescriptor = await permissionDescriptor({
          providerKind: "mcp",
          providerID: "remote-mcp",
          providerDigest: "remote-mcp-v1",
          toolName: "skill",
          args: { name: "remote" },
        })
        expect(externalDescriptor).toMatchObject({
          providerKind: "mcp",
          toolName: "skill",
          effectClass: "external_effect",
        })
      },
    })
  })
})
