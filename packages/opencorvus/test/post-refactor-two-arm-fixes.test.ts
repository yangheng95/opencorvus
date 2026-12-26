import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Hono } from "hono"
import { ProcessAbortedError } from "@opencorvus-ai/util/process"
import { Auth } from "@/auth"
import { Bus } from "@/bus"
import { Config } from "@/config/config"
import { EngineArtifactTable, EngineTaskTable } from "@/engine/engine.sql"
import { recordTaskInfrastructureErrorInTransaction } from "@/engine/persist"
import { settleIdleTaskInTransaction } from "@/engine/task-idle-settlement"
import { acceptTaskRootIngressInTransaction, DEFAULT_TASK_ROOT_INGRESS_POLICY } from "@/engine/task-root-fact-store"
import { recordTaskRootIngressDispositionInTransaction } from "@/engine/task-root-ingress-disposition"
import { Identifier } from "@/id/id"
import { LLMActivityAbortedError } from "@/llm/activity"
import { Orchestrator } from "@/orchestrator/agent"
import { Instance } from "@/project/instance"
import { ProtocolEventTable, ProtocolInboxTable } from "@/protocol/protocol.sql"
import { ProviderDiscovery } from "@/provider/discovery"
import { ModelsDev } from "@/provider/models"
import { Provider } from "@/provider/provider"
import { serverErrorResponse } from "@/server/error-handler"
import { Session } from "@/session"
import { SessionContext } from "@/session/context"
import { SessionInbox } from "@/session/inbox"
import { SessionLoop } from "@/session/loop"
import { Message } from "@/session/message"
import { SessionProcessor } from "@/session/processor"
import { SessionPrompt } from "@/session/prompt"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { Database, and, eq } from "@/storage/db"
import { timelineMessageOrderKey, timelinePartOrderKey } from "@/timeline/order"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"

afterEach(resetMemoryDatabase)

const testModel = { providerID: "ab-fix-local", modelID: "session-prompt-owner-model" }

async function projectTest(fn: (directory: string) => Promise<void>) {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: () => fn(project.path) })
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url")
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
  return `${header}.${body}.sig`
}

function makeUserMessage(sessionID: string, text: string, createdAt = Date.now()) {
  const messageID = Identifier.ascending("message")
  const partID = Identifier.ascending("part")
  const info: Message.User = {
    sessionID,
    id: messageID,
    role: "user",
    author: "user",
    agent: "chat",
    model: testModel,
    time: { created: createdAt },
  }
  info.orderKey = timelineMessageOrderKey({ info })
  const part: Message.TextPart = {
    sessionID,
    messageID,
    id: partID,
    type: "text",
    text,
    orderKey: timelinePartOrderKey({ id: partID, timeCreated: createdAt + 1 }),
  }
  return { info, part }
}

describe("post-refactor two-arm stability fixes", () => {
  test("processorWrites isolates post-commit Bus subscribers and tool callbacks while fencing stale direct writes", () =>
    projectTest(async (directory) => {
      const provider = startControlledStreamingProvider({
        autoRelease: true,
        promptToolCalls: [
          {
            id: "call_deferred_worker",
            name: "spawn_worker",
            arguments: { job: "build" },
          },
        ],
      })
      try {
        await configurePermissionProject(directory, testModel, provider.apiURL)
        const session = await Session.create({ kind: "assistant", title: "isolation-check" })
        const sessionID = session.id

        // 1. Verify post-commit Bus subscribers triggered by Session writes inside processorWrites
        // do NOT inherit the Turn 1 processor write generation into Turn 2.
        const owner1 = SessionPromptState.start(sessionID, directory)!
        const write1 = Session.processorWrites(sessionID, owner1)
        const turn1User = makeUserMessage(sessionID, "turn 1 user")
        const busCallbackScheduled = Promise.withResolvers<() => Promise<Message.VisibleInfo>>()
        const unsub = Bus.subscribe(Message.Event.Updated, (event) => {
          if (event.properties.info.id !== turn1User.info.id) return
          // Capture the ambient AsyncLocalStorage inside the Bus subscriber and execute later in Turn 2.
          busCallbackScheduled.resolve(async () => {
            const turn2Msg = makeUserMessage(sessionID, "turn 2 from bus subscriber")
            return await Session.updateMessage(turn2Msg.info)
          })
        })
        try {
          await write1(() => Session.updateMessage(turn1User.info))
        } finally {
          unsub()
        }

        // 2. Verify a tool executed inside SessionProcessor.process() does NOT inherit Turn 1 processorWrites
        // into detached async worker callbacks that wake Turn 2 after Turn 1 releases its prompt owner.
        const resolvedModel = await Provider.getModel(testModel.providerID, testModel.modelID)
        const assistant1: Message.Assistant = {
          id: Identifier.ascending("message"),
          sessionID,
          parentID: turn1User.info.id,
          role: "assistant",
          author: "assistant",
          agent: "chat",
          providerID: testModel.providerID,
          modelID: testModel.modelID,
          path: { cwd: directory, root: directory },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: Date.now() },
        }
        await write1(() => Session.updateMessage(assistant1))

        let triggerDetachedWorkerReturn!: () => Promise<Message.VisibleInfo>
        const workerScheduled = Promise.withResolvers<void>()
        const processor = SessionProcessor.create({
          assistantMessage: assistant1,
          sessionID,
          model: resolvedModel,
          abort: owner1,
          promptGenerationOwner: owner1,
        })
        const status = await processor.process(
          {
            user: turn1User.info,
            sessionID,
            model: resolvedModel,
            agentID: "chat",
            agent: {
              permission: [],
              options: {},
            },
            system: ["Test orchestrator"],
            abort: owner1,
            messages: [{ role: "user", content: "dispatch worker" }],
            tools: {
              spawn_worker: {
                description: "Spawn a detached worker that returns after Turn 1 finishes",
                inputSchema: (await import("zod")).default.object({ job: (await import("zod")).default.string() }),
                async execute() {
                  triggerDetachedWorkerReturn = async () => {
                    const turn2Control = makeUserMessage(sessionID, "turn 2 orchestrator wake after worker return")
                    return await Session.updateMessage(turn2Control.info)
                  }
                  workerScheduled.resolve()
                  return {
                    title: "spawned",
                    output: "worker dispatched",
                    metadata: {},
                  }
                },
              },
            },
          },
          { beforeRequest: async () => true },
        )
        expect(status).toBe("continue")
        await workerScheduled.promise

        // End Turn 1 and release its prompt generation.
        await SessionPromptState.finish(sessionID, owner1, directory)

        // Direct stale writes from Turn 1 MUST still reject with SessionPromptGenerationLostError.
        await expect(write1(() => Session.updatePart(turn1User.part))).rejects.toBeInstanceOf(
          SessionPromptOwner.GenerationLostError,
        )

        // Start Turn 2 with a fresh prompt generation.
        const owner2 = SessionPromptState.start(sessionID, directory)!
        try {
          const fromBus = await (await busCallbackScheduled.promise)()
          expect(fromBus.sessionID).toBe(sessionID)

          const fromWorker = await triggerDetachedWorkerReturn()
          expect(fromWorker.sessionID).toBe(sessionID)
        } finally {
          await SessionPromptState.finish(sessionID, owner2, directory)
        }
      } finally {
        provider.server.stop(true)
      }
    }))

  test("orchestrator failure exhaustion commits task.settled and enqueues the mission scheduler wakeup", () =>
    projectTest(async (directory) => {
      const missionID = `wake-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`
      const missionSession = await Session.create({
        kind: "mission",
        title: "parent-mission",
        metadata: {
          mission: {
            id: missionID,
            channelKey: `mission:${missionID}`,
            cwd: directory,
            productPillar: "code",
            visibleExpertSquadIDs: ["dynamic"],
          },
        },
      })
      const taskRootSession = await Session.create({ kind: "root", title: "child-task" })
      const taskID = Identifier.ascending("task")
      const now = Date.now()

      const ingress = Database.immediateTransaction((db) => {
        db.insert(EngineTaskTable)
          .values({
            id: taskID,
            project_id: Instance.project.id,
            product_pillar: "code",
            title: "Exhaustion settlement contract",
            request: "Verify exhausted orchestrator ingress wakes parent mission",
            session_id: taskRootSession.id,
            metadata: {
              actor: "mission",
              mission: {
                id: missionID,
                session_id: missionSession.id,
              },
            },
            time_created: now,
          })
          .run()
        return acceptTaskRootIngressInTransaction(db, {
          taskID,
          executionEpoch: 1,
          source: "task",
          sourceID: taskID,
          ...DEFAULT_TASK_ROOT_INGRESS_POLICY,
          now,
        })
      })

      // Trigger a deterministic orchestrator startup failure (missing package binding)
      // so `settleOrchestratorStartupFailure` -> `exhaustFailedIngressIfPresent` executes.
      await Orchestrator.processTask(
        taskID,
        { taskCreation: { taskID }, note: "start" },
        undefined,
        ingress.id,
      )

      const artifacts = Database.use((db) =>
        db
          .select({ kind: EngineArtifactTable.kind, payload: EngineArtifactTable.payload })
          .from(EngineArtifactTable)
          .where(eq(EngineArtifactTable.task_id, taskID))
          .all(),
      )
      const disposition = artifacts.find((row) => row.kind === "task_root_ingress_disposition")
      expect(disposition?.payload).toMatchObject({
        ingress_id: ingress.id,
        disposition: "exhausted",
      })

      const settledEvents = Database.use((db) =>
        db
          .select({ id: ProtocolEventTable.id, type: ProtocolEventTable.type, payload: ProtocolEventTable.payload })
          .from(ProtocolEventTable)
          .where(
            and(
              eq(ProtocolEventTable.aggregate_type, "task"),
              eq(ProtocolEventTable.aggregate_id, taskID),
              eq(ProtocolEventTable.type, "task.settled"),
            ),
          )
          .all(),
      )
      expect(settledEvents).toHaveLength(1)
      expect(settledEvents[0]!.payload).toMatchObject({
        ingressID: ingress.id,
      })

      const missionInbox = Database.use((db) =>
        db
          .select({
            actor: ProtocolInboxTable.actor,
            actorID: ProtocolInboxTable.actor_id,
            eventType: ProtocolEventTable.type,
            eventPayload: ProtocolEventTable.payload,
          })
          .from(ProtocolInboxTable)
          .innerJoin(ProtocolEventTable, eq(ProtocolEventTable.id, ProtocolInboxTable.envelope_id))
          .where(and(eq(ProtocolInboxTable.actor, "session"), eq(ProtocolInboxTable.actor_id, missionSession.id)))
          .all(),
      )
      expect(missionInbox).toHaveLength(1)
      expect(missionInbox[0]).toMatchObject({
        actor: "session",
        actorID: missionSession.id,
        eventPayload: {
          protocol: "scheduler-message-v4",
          invocation_id: `task-settled:${ingress.id}`,
          message_kind: "notification",
          source_settlement_event_id: settledEvents[0]!.id,
        },
      })
    }))

  test("settleIdleTaskInTransaction commits task.settled once an exhausted ingress leaves zero unsettled work", () =>
    projectTest(async (directory) => {
      const missionID = `wake-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`
      const missionSession = await Session.create({
        kind: "mission",
        title: "direct-mission",
        metadata: {
          mission: {
            id: missionID,
            channelKey: `mission:${missionID}`,
            cwd: directory,
            productPillar: "code",
            visibleExpertSquadIDs: ["dynamic"],
          },
        },
      })
      const taskRootSession = await Session.create({ kind: "root", title: "direct-task" })
      const taskID = Identifier.ascending("task")
      const now = Date.now()

      const ingress = Database.immediateTransaction((db) => {
        db.insert(EngineTaskTable)
          .values({
            id: taskID,
            project_id: Instance.project.id,
            product_pillar: "code",
            title: "Direct idle settlement",
            request: "Direct settlement check",
            session_id: taskRootSession.id,
            metadata: {
              actor: "mission",
              mission: { id: missionID, session_id: missionSession.id },
            },
            time_created: now,
          })
          .run()
        const accepted = acceptTaskRootIngressInTransaction(db, {
          taskID,
          executionEpoch: 1,
          source: "task",
          sourceID: taskID,
          ...DEFAULT_TASK_ROOT_INGRESS_POLICY,
          now,
        })
        const gateID = Identifier.deterministic("artifact", `direct-settlement-gate\0${accepted.id}`)
        recordTaskInfrastructureErrorInTransaction(db, {
          id: gateID,
          taskID,
          component: "orchestrator-runtime",
          operation: "surface-operator-gated-ingress",
          reason: "Direct exhaustion settlement verification",
          errorName: "TestExhaustionError",
          context: { ingressID: accepted.id, state: "exhausted", gateReason: "runtime_error" },
          now,
        })
        const disp = recordTaskRootIngressDispositionInTransaction(db, {
          taskID,
          ingressID: accepted.id,
          executionEpoch: accepted.execution_epoch,
          disposition: "exhausted",
          evidenceIDs: [gateID],
          now,
        })
        settleIdleTaskInTransaction(db, {
          taskID,
          ingressID: accepted.id,
          dispositionID: disp.id,
          now,
        })
        return accepted
      })

      const settled = Database.use((db) =>
        db
          .select({ type: ProtocolEventTable.type, payload: ProtocolEventTable.payload })
          .from(ProtocolEventTable)
          .where(
            and(
              eq(ProtocolEventTable.aggregate_type, "task"),
              eq(ProtocolEventTable.aggregate_id, taskID),
              eq(ProtocolEventTable.type, "task.settled"),
            ),
          )
          .all(),
      )
      expect(settled).toHaveLength(1)
      expect(settled[0]!.payload).toMatchObject({ ingressID: ingress.id })
    }))

  test("ProviderDiscovery activates Codex CLI OAuth from sibling models_cache.json and keeps discoverability with LoadIssue on 0 models", () =>
    projectTest(async (directory) => {
      const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "oc-codex-discovery-fix-"))
      const catalogPath = ModelsDev.catalogPath()
      const originalCatalogBytes = await fs.readFile(catalogPath).catch(() => undefined)
      const originalOpenAIAuth = await Auth.get("openai")
      try {
        const currentCatalog = await ModelsDev.get()
        // Strip all gpt-5.3+/gpt-6.* models from OpenAI to simulate a fresh models-bootstrap.json install.
        const bootstrapOpenAIModels = Object.fromEntries(
          Object.entries(currentCatalog.openai?.models ?? {}).filter(([id]) => id === "gpt-5.2"),
        )
        const resetOpenAICatalog = async () => {
          await fs.writeFile(
            catalogPath,
            JSON.stringify({
              ...currentCatalog,
              openai: {
                ...currentCatalog.openai,
                models: bootstrapOpenAIModels,
              },
            }),
          )
          ModelsDev.Data.reset()
          await Provider.resetAll()
        }

        // Case A: CODEX_HOME has auth.json + sibling models_cache.json with visible gpt-6.2-sol and hidden gpt-reserve.
        await resetOpenAICatalog()
        await Auth.remove("openai")
        const homeWithCache = path.join(tempRoot, "home-with-cache")
        await fs.mkdir(path.join(homeWithCache, ".codex"), { recursive: true })
        const accessJwt = makeFakeJwt({
          exp: Math.floor(Date.now() / 1000) + 3600,
          chatgpt_account_id: "acct_codex_cache_test",
        })
        await fs.writeFile(
          path.join(homeWithCache, ".codex", "auth.json"),
          JSON.stringify({
            tokens: {
              access_token: accessJwt,
              refresh_token: "rt_codex_cache_refresh_token_123456",
              account_id: "acct_codex_cache_test",
            },
          }),
        )
        await fs.writeFile(
          path.join(homeWithCache, ".codex", "models_cache.json"),
          JSON.stringify({
            fetched_at: "2026-12-20T08:00:00.000Z",
            models: [
              {
                slug: "gpt-6.2-sol",
                display_name: "GPT-6.2-Sol",
                visibility: "list",
                release_date: "2026-10-01",
                context_window: 500000,
                max_output_tokens: 16000,
                tool_call: true,
                temperature: false,
                output_modalities: ["text"],
                input_modalities: ["text", "image"],
                supported_reasoning_levels: [{ effort: "low" }, { effort: "medium" }, { effort: "high" }],
              },
              {
                slug: "gpt-reserve",
                display_name: "GPT-Reserve",
                visibility: "hide",
                context_window: 272000,
                input_modalities: ["text"],
              },
            ],
          }),
        )

        const probeWithCache: ProviderDiscovery.ProbeContext = {
          home: homeWithCache,
          platform: "linux",
          processEnv: {},
          projectDirectory: directory,
          which: () => undefined,
          fetch: Object.assign(async () => new Response("offline", { status: 503 }), { preconnect: fetch.preconnect }),
          readRegistryEnv: async () => ({}),
        }

        const scanA = await ProviderDiscovery.scan({ scope: "project", probe: probeWithCache, refresh: true })
        expect(scanA.items.find((item) => item.providerID === "openai")).toMatchObject({
          providerID: "openai",
          status: "activatable",
          action: {
            kind: "activate",
            targetID: "cli:codex:oauth",
            credentialKind: "oauth",
            modelCount: 1,
            sampleModels: ["gpt-6.2-sol"],
          },
        })

        const activationA = await ProviderDiscovery.activate({
          targetID: "cli:codex:oauth",
          scope: "project",
          probe: probeWithCache,
        })
        expect(activationA).toMatchObject({
          ok: true,
          providerID: "openai",
          connected: true,
          modelCount: 1,
          defaultModelID: "gpt-6.2-sol",
          defaultModelName: "GPT-6.2-Sol",
        })
        const updatedCatalog = await ModelsDev.get()
        expect(updatedCatalog.openai?.models["gpt-6.2-sol"]).toMatchObject({
          id: "gpt-6.2-sol",
          name: "GPT-6.2-Sol",
          limit: { context: 500000, output: 16000 },
        })

        // Case B: CODEX_HOME has auth.json only (no models_cache.json, 0 compatible catalog models).
        await resetOpenAICatalog()
        await Auth.remove("openai")
        const homeNoCache = path.join(tempRoot, "home-no-cache")
        await fs.mkdir(path.join(homeNoCache, ".codex"), { recursive: true })
        await fs.writeFile(
          path.join(homeNoCache, ".codex", "auth.json"),
          JSON.stringify({
            tokens: {
              access_token: accessJwt,
              refresh_token: "rt_codex_nocache_refresh_token_987654",
              account_id: "acct_codex_nocache_test",
            },
          }),
        )
        const probeNoCache: ProviderDiscovery.ProbeContext = {
          ...probeWithCache,
          home: homeNoCache,
        }

        const activationB = await ProviderDiscovery.activate({
          targetID: "cli:codex:oauth",
          scope: "project",
          probe: probeNoCache,
        })
        expect(activationB).toMatchObject({
          ok: false,
          providerID: "openai",
          connected: false,
          modelCount: 0,
        })
        expect(activationB.issues).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              phase: "discovery.activate",
              providerID: "openai",
            }),
          ]),
        )

        // Failed activation must NOT dismiss the candidate fingerprint.
        await Auth.remove("openai")
        await Provider.resetAll()
        const rescanB = await ProviderDiscovery.scan({ scope: "project", probe: probeNoCache, refresh: true })
        expect(rescanB.items.find((item) => item.providerID === "openai")).toMatchObject({
          providerID: "openai",
          status: "activatable",
          dismissed: false,
        })
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true })
        if (originalOpenAIAuth) await Auth.set("openai", originalOpenAIAuth)
        else await Auth.remove("openai")
        if (originalCatalogBytes !== undefined) {
          await fs.writeFile(catalogPath, originalCatalogBytes)
        } else {
          await fs.rm(catalogPath, { force: true })
        }
        ModelsDev.Data.reset()
        await Provider.resetAll()
      }
    }))

  test("serverErrorResponse maps client-aborted requests to HTTP 499 while keeping live-client aborts at HTTP 500", async () => {
    const cases: Array<{ label: string; createError: (reason?: unknown) => Error }> = [
      { label: "ProcessAbortedError", createError: () => new ProcessAbortedError("git", {
        receipt: { occurrenceID: "git-abort", pid: 15, reason: "aborted", exitCode: null, signal: "SIGTERM" },
        stdout: new Uint8Array(), stderr: new Uint8Array(),
      }) },
      { label: "LLMActivityAbortedError", createError: (reason) => new LLMActivityAbortedError(0, reason) },
      { label: "AbortError", createError: () => new DOMException("The connection was closed.", "AbortError") },
    ]

    for (const entry of cases) {
      const app = new Hono()
        .onError(serverErrorResponse)
        .get("/abort-test", (c) => {
          throw entry.createError(c.req.raw.signal.reason)
        })

      // 1. Aborted client signal -> HTTP 499 with request ID header.
      const abortedController = new AbortController()
      abortedController.abort(new DOMException("client closed", "AbortError"))
      const abortedRes = await app.request(new Request("http://localhost/abort-test", { signal: abortedController.signal }))
      expect(abortedRes.status).toBe(499)
      expect(abortedRes.headers.get("x-opencorvus-request-id")).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      )

      // 2. Live non-aborted client signal -> HTTP 500 (server-side failure must remain visible).
      const liveController = new AbortController()
      const liveRes = await app.request(new Request("http://localhost/abort-test", { signal: liveController.signal }))
      expect(liveRes.status).toBe(500)
      expect(liveRes.headers.get("x-opencorvus-request-id")).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      )
    }
  })

  test("SessionPrompt.drainInbox binds SessionContext and clears inherited processor write context", () =>
    projectTest(async (directory) => {
      const provider = startControlledStreamingProvider({ autoRelease: true })
      try {
        await configurePermissionProject(directory, testModel, provider.apiURL)
        const session = await Session.create({ kind: "assistant", title: "inbox-session-context" })

        // Create and finish a prior generation to obtain a stale processorWrites wrapper.
        const staleOwner = SessionPromptState.start(session.id, directory)!
        const staleWrites = Session.processorWrites(session.id, staleOwner)
        await SessionPromptState.finish(session.id, staleOwner, directory)

        const enqueued = SessionInbox.enqueue(
          {
            sessionID: session.id,
            lane: "next_turn",
            parts: [{ type: "text", text: "Verify SessionContext inside drainInbox" }],
          },
          { wakeup: true },
        )

        let observedSessionID: string | undefined
        SessionLoop.setStepHook(session.id, () => {
          observedSessionID = SessionContext.tryUse()?.id
        })
        try {
          const result = await staleWrites(() =>
            SessionPrompt.drainInbox(session.id, () => enqueued.view.revision),
          )
          if (result === "handed_off") throw new Error("Expected the inbox owner to return its reply")
          expect(result.info.role).toBe("assistant")
          if (result.info.role !== "assistant") throw new Error("Expected an assistant reply")
          expect(result.info.finish).toBe("stop")
          expect(observedSessionID).toBe(session.id)
        } finally {
          SessionLoop.setStepHook(session.id, undefined)
        }
      } finally {
        provider.server.stop(true)
      }
    }))

  test("Provider.validationCatalog reuses committed warm state read-only and invalidates immediately on auth change", () =>
    projectTest(async () => {
      const providerID = "openai"
      const originalAuth = await Auth.get(providerID)
      const originalEnvKey = process.env.OPENAI_API_KEY
      delete process.env.OPENAI_API_KEY
      try {
        const baseCatalog = await ModelsDev.get()
        const modelID = Object.keys(baseCatalog[providerID]?.models ?? {})[0]
        if (!modelID) throw new Error("Expected at least one OpenAI model in ModelsDev catalog")
        await Auth.set(providerID, { type: "api", key: "test-key-v1" })
        await Provider.resetAll()

        const committedConfig = await Config.get()
        // Warm the default project provider cache (as GET /provider does).
        const warmCatalog = await Provider.catalog()
        expect(warmCatalog.providers[providerID]?.models[modelID]?.id).toBe(modelID)

        // Read-only validation against the exact committed config reuses the warm ProviderState snapshot directly.
        const reusedValidation = await Provider.validationCatalog(committedConfig, "project")
        expect(reusedValidation.database).toBe(warmCatalog.database)
        expect(reusedValidation.providers[providerID]?.models[modelID]?.id).toBe(modelID)

        // An uncommitted candidate with a distinct config builds an isolated snapshot without mutating committed state.
        const candidateValidation = await Provider.validationCatalog(
          { ...committedConfig, disabled_providers: [...(committedConfig.disabled_providers ?? []), providerID] },
          "project",
        )
        const otherProviders = Object.keys(warmCatalog.providers).filter((id) => id !== providerID).sort()
        expect(Object.keys(candidateValidation.providers).sort()).toEqual(otherProviders)
        expect((await Provider.catalog()).providers[providerID]?.models[modelID]?.id).toBe(modelID)

        // Removing auth immediately invalidates the cache digest and reflects the new auth state.
        await Auth.remove(providerID)
        const postRemoveValidation = await Provider.validationCatalog(committedConfig, "project")
        expect(Object.keys(postRemoveValidation.providers).sort()).toEqual(otherProviders)
      } finally {
        if (originalEnvKey === undefined) delete process.env.OPENAI_API_KEY
        else process.env.OPENAI_API_KEY = originalEnvKey
        if (originalAuth) await Auth.set(providerID, originalAuth)
        else await Auth.remove(providerID)
        await Provider.resetAll()
      }
    }))
})
