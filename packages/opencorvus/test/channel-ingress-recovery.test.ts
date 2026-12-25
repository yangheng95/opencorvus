import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { ChannelIngress, ChannelIngressConflict, ChannelIngressOwnerConflictError, ChannelIngressProcessingError } from "@/channel/ingress"
import { ChannelIngressAcceptedTable, ChannelIngressOutcomeTable } from "@/channel/channel.sql"
import { Bus } from "@/bus"
import { BusPublicationOutboxTable } from "@/bus/bus.sql"
import { Config } from "@/config/config"
import {
  ControlLeaseFenceLostError,
  acquireControlLeaseInTransaction,
  currentControlLeaseInTransaction,
  releaseControlLeaseInTransaction,
} from "@/engine/control-lease"
import { findInteractionByExternal } from "@/engine/store"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import { readPermissionRequestFacts } from "@/permission/ledger-facts"
import { Instance } from "@/project/instance"
import { Project } from "@/project/project"
import { deleteProject } from "@/project/delete"
import { Question } from "@/question"
import { Session } from "@/session"
import { SessionPrompt } from "@/session/prompt"
import { SessionLoop } from "@/session/loop"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { PartTable, SessionTable } from "@/session/session.sql"
import { configurePermissionProject, startControlledStreamingProvider } from "./fixture/controlled-streaming-provider"
import { Database, eq } from "@/storage/db"
import { EngineService } from "@/task-api"
import { withTimeout } from "@/util/await-with-timeout"
import { ControlMessage } from "@/control/message"
import { PanelMessageStreamEvent } from "@/control/message-schema"
import { PanelRoutes } from "@/server/routes/panel"
import { SSEStreamingApi, type SSEMessage } from "hono/streaming"
import { Message } from "@/session/message"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { persistEstablishedTask } from "./fixture/engine-task"
import { insertEngineInteractionRequest } from "@/engine/interaction-request"
import fs from "node:fs/promises"
import path from "node:path"
import { createManagedTemporaryDirectory, removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"

const channel = { platform: "slack" as const, channel: "recovery-channel", thread: "recovery-thread" }

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function taskFixture() {
  EngineService.init()
  const revision = {
    scope: "built_in" as const,
    projectID: null,
    namespace: "builtin",
    id: "channel-recovery",
    version: "2026.10.24.1",
    packageDigest: "a".repeat(64),
  }
  const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Channel recovery" })
  const taskID = Identifier.ascending("task"),
    now = Date.now()
  persistEstablishedTask({
    taskID,
    rootSession: root,
    now,
    title: "Channel recovery",
    request: "Original Channel request",
    productPillar: "work",
    source: "test",
    priority: "normal",
    metadata: {},
    channelBinding: channel,
    projectID: Instance.project.id,
    packageRevision: revision,
    executionCapsuleBinding: await prepareTaskProcessBinding({
      mode: "native",
      taskID,
      projectID: Instance.project.id,
      rootDirectory: Instance.directory,
      packageRevisionSHA256: revision.packageDigest,
      timeCreated: now,
    }),
  })
  return { root, taskID }
}

async function waitForPending(requestID: string) {
  const deadline = Date.now() + 10_000
  while (findInteractionByExternal(requestID)?.status !== "pending") {
    if (Date.now() > deadline) throw new Error("Original Asked projection timed out")
    await Bun.sleep(10)
  }
}

async function waitForControlFollowUp(
  provider: ReturnType<typeof startControlledStreamingProvider>, run: Promise<unknown>, signal: AbortSignal,
) {
  const followup = async () => {
    while (provider.promptRequests().length < 2) {
      signal.throwIfAborted()
      provider.promptRequests()[0]?.release()
      await Bun.sleep(20)
    }
    return provider.promptRequests()[1]!
  }
  return withTimeout(Promise.race([
    followup(),
    run.then(() => { throw new Error("Control finished before the follow-up request") }),
  ]), 30_000, "Control follow-up")
}

describe("Channel original effect recovery", () => {
  test("a direct Task activity acknowledgement recovers its actual immutable Interaction outcome", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { root, taskID } = await taskFixture()
        // Only the durable gate is prepared here. This verifies the production
        // acknowledgement and receipt, not an actual unknown Provider activity.
        const interactionID = Database.immediateTransaction((db) =>
          insertEngineInteractionRequest(db, {
            taskID,
            sessionID: root.id,
            externalID: "direct-activity-reconciliation",
            requestType: "question",
            title: "Actual activity acknowledgement",
            body: "Confirm unknown result",
            payload: {
              activity_reconciliation: {
                ingress_id: "fixture-ingress",
                request_id: "fixture-request",
                assistant_message_id: "fixture-message",
              },
            },
            eventSource: "task-control.activity-reconciliation",
            eventSummary: "Prepare direct acknowledgement gate",
          }),
        )
        const input = {
          ...channel,
          text: "acknowledge_unknown",
          request_id: "direct-activity-gap",
          allow_create: false,
        }
        using hook = ChannelIngress.TestHooks.replaceAfterEffectBeforeOutcome(() => {
          throw new Error("actual direct acknowledgement receipt gap")
        })
        const interrupted = await ChannelIngress.message(input).catch((error) => error)
        expect(interrupted).toBeInstanceOf(Error)
        expect((interrupted as Error).message).toBe("actual direct acknowledgement receipt gap")
        hook[Symbol.dispose]()
        const original = Database.allFinalized("SELECT rowid AS __rowid,* FROM engine_interaction_outcome")
        expect(findInteractionByExternal("direct-activity-reconciliation")).toMatchObject({
          id: interactionID,
          status: "answered",
          response: {
            answers: [["acknowledge_unknown"]],
            user_input: { surface: "channel.question", text: input.text, structured: { message: input.text } },
          },
        })
        const result = await ChannelIngress.message(input)
        expect(result).toEqual({
          kind: "interaction",
          message: "Answer recorded.",
          task_id: taskID,
          interaction_id: interactionID,
        })
        expect(Database.allFinalized("SELECT rowid AS __rowid,* FROM engine_interaction_outcome")).toEqual(original)
        expect(Database.use((db) => db.select().from(ChannelIngressOutcomeTable).get())!.result).toEqual(result)
      },
    })
  })

  test("a real older process context returns explicit ownership errors after formal Project recreation", async () => {
    await using project = await memoryProject("channel-real-stale-context")
    const root = await createManagedTemporaryDirectory(process.env.OPENCORVUS_TEST_PROCESS_ROOT!, "channel-generation-")
    const child = Bun.spawn(
      [process.execPath, path.join(import.meta.dir, "fixture/channel-generation-child.ts"), project.path, root],
      {
        cwd: path.join(import.meta.dir, ".."),
        env: process.env,
        stdout: "pipe",
        stderr: "pipe",
      },
    )
    const stdout = new Response(child.stdout).text(),
      stderr = new Response(child.stderr).text()
    try {
      const deadline = Date.now() + 30_000
      while (
        !(await fs.stat(path.join(root, "ready.json")).then(
          () => true,
          () => false,
        ))
      ) {
        if (Date.now() > deadline || child.exitCode !== null)
          throw new Error("Older process did not reach the original context barrier")
        await Bun.sleep(10)
      }
      const original = JSON.parse(await fs.readFile(path.join(root, "ready.json"), "utf8"))
      const deletion = await deleteProject(Project.get(original.projectID)!, {
        actor: "user",
        source: "project.delete",
        surface: "api",
        requestID: "delete-channel-original-context",
        reason: "Isolated cross-process occurrence contract",
      })
      expect(deletion.status).toBe("committed")
      let current!: string
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          current = Instance.projectGeneration
          const result = await ChannelIngress.message({
            platform: "slack",
            channel: "stale-context",
            thread: "stale-context",
            text: "status",
            request_id: "new-context-source",
            allow_create: false,
          })
          expect(result.kind).toBe("panel_response")
        },
      })
      await fs.writeFile(path.join(root, "release"), "formal recreation and current source committed")
      const [exit, output, errors] = await Promise.all([child.exited, stdout, stderr])
      expect(exit, errors).toBe(0)
      const observed = JSON.parse(output.trim().split(/\r?\n/).at(-1)!)
      expect(observed.replay).toMatchObject({
        status: "error",
        error: { name: "ChannelIngressOwnerConflictError", data: { code: "CHANNEL_INGRESS_OWNER_CONFLICT" } },
      })
      expect(observed.fresh).toMatchObject({
        status: "error",
        error: {
          name: "ChannelIngressProjectContextConflictError",
          data: {
            code: "CHANNEL_INGRESS_PROJECT_CONTEXT_CONFLICT",
            projectID: original.projectID,
            contextGeneration: original.generation,
            currentGeneration: current,
          },
        },
      })
      expect(observed.accepted).toEqual([
        { request_id: "new-context-source", project_generation: current },
        { request_id: "old-context-source", project_generation: original.generation },
      ])
      expect(new Set([current, original.generation]).size).toBe(2)
    } finally {
      if (child.exitCode === null) child.kill()
      await child.exited
      await removeManagedDirectoryTree(root)
    }
  }, 60_000)

  test("a real Question reply recovers its receipt from its exact source after interruption", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { root, taskID } = await taskFixture()
        const requestID = Identifier.ascending("question")
        const waiting = Question.ask({
          sessionID: root.id,
          requestID,
          questions: [{ header: "Recovery", question: "Choose", options: [] }],
        })
        await waitForPending(requestID)
        const interaction = findInteractionByExternal(requestID)!
        const input = {
          ...channel,
          text: "literal original answer",
          request_id: "question-effect-gap",
          allow_create: false,
        }
        using hook = ChannelIngress.TestHooks.replaceAfterEffectBeforeOutcome(() => {
          throw new Error("actual Channel post-effect interruption")
        })
        const interrupted = await ChannelIngress.message(input).catch((error) => error)
        expect(interrupted).toBeInstanceOf(Error)
        expect((interrupted as Error).message).toBe("actual Channel post-effect interruption")
        hook[Symbol.dispose]()
        await expect(waiting).resolves.toEqual([[input.text]])
        const accepted = Database.use((db) => db.select().from(ChannelIngressAcceptedTable).get())!
        const terminal = Database.use((db) =>
          db
            .select()
            .from(BusPublicationOutboxTable)
            .where(eq(BusPublicationOutboxTable.event_type, "question.replied"))
            .get(),
        )!
        expect({ effect: accepted.effect, causation: terminal.causation }).toEqual({
          effect: {
            kind: "interaction",
            interactionID: interaction.id,
            taskID,
            sessionID: root.id,
            requestID,
            type: "question",
          },
          causation: { source: "channel.ingress", occurrenceID: accepted.id },
        })
        const result = {
          kind: "interaction" as const,
          message: "Answer recorded.",
          task_id: taskID,
          interaction_id: interaction.id,
        }
        await expect(ChannelIngress.message(input)).resolves.toEqual(result)
        await expect(ChannelIngress.recover({ platform: "slack", requestID: input.request_id })).resolves.toEqual(
          result,
        )
        const outcome = Database.use((db) => db.select().from(ChannelIngressOutcomeTable).get())!
        expect({
          id: outcome.request_id,
          result: outcome.result,
          original: Database.use((db) => db.select().from(ChannelIngressAcceptedTable).get()),
        }).toEqual({ id: accepted.id, result, original: accepted })
        expect(
          Database.use((db) => currentControlLeaseInTransaction(db, "effect", accepted.id))!.expires_at,
        ).toBeLessThanOrEqual(Date.now())
      },
    })
  })

  test("Permission original execution remains once while the Channel receipt recovers", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const { root, taskID } = await taskFixture()
        const asked = Promise.withResolvers<PermissionAuthority.Request>()
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, (event) => {
          asked.resolve(event.properties)
        })
        let executions = 0
        const execution = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: root.id,
            messageID: Identifier.ascending("message"),
            toolCallID: Identifier.ascending("part"),
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "webfetch",
            args: { url: "https://example.invalid/channel-recovery" },
          },
          async () => {
            executions++
            return "actual local callback"
          },
        )
        void execution.catch(() => undefined)
        try {
          const request = await withTimeout(asked.promise, 10_000, "Permission Asked")
          const input = { ...channel, text: "allow", request_id: "permission-effect-gap", allow_create: false }
          using hook = ChannelIngress.TestHooks.replaceAfterEffectBeforeOutcome(() => {
            throw new Error("actual Permission Channel gap")
          })
          const interrupted = await ChannelIngress.message(input).catch((error) => error)
          expect(interrupted).toBeInstanceOf(Error)
          expect((interrupted as Error).message).toBe("actual Permission Channel gap")
          hook[Symbol.dispose]()
          await expect(execution).resolves.toBe("actual local callback")
          const originalFacts = Database.use((db) => readPermissionRequestFacts(db, request.id))!
          const interaction = findInteractionByExternal(request.id)!
          await expect(ChannelIngress.message(input)).resolves.toEqual({
            kind: "interaction",
            message: "Permission granted (once).",
            task_id: taskID,
            interaction_id: interaction.id,
          })
          expect({ executions, facts: Database.use((db) => readPermissionRequestFacts(db, request.id))!.rows }).toEqual(
            { executions: 1, facts: originalFacts.rows },
          )
        } finally {
          stop()
          await PermissionAuthority.cancelPendingForSession(root.id, "Probe cleanup")
          await Promise.allSettled([execution])
        }
      },
    })
  })

  test("a completed effect obtains a current settlement lease after its unchanged original lease expires", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { root } = await taskFixture()
        const requestID = Identifier.ascending("question")
        const waiting = Question.ask({
          sessionID: root.id,
          requestID,
          questions: [{ header: "Lease", question: "Choose", options: [] }],
        })
        await waitForPending(requestID)
        let originalLeaseID!: string
        let restoreClock: (() => void) | undefined
        using hook = ChannelIngress.TestHooks.replaceAfterEffectBeforeOutcome(() => {
          Database.use((db) => {
            const accepted = db.select().from(ChannelIngressAcceptedTable).get()!
            const lease = currentControlLeaseInTransaction(db, "effect", accepted.id)!
            originalLeaseID = lease.id
            const clock = spyOn(Date, "now").mockReturnValue(lease.expires_at + 1)
            restoreClock = () => clock.mockRestore()
          })
        })
        let result: Awaited<ReturnType<typeof ChannelIngress.message>>
        try {
          result = await ChannelIngress.message({
            ...channel,
            text: "actual completed answer",
            request_id: "ended-original-lease",
            allow_create: false,
          })
        } finally {
          restoreClock?.()
        }
        await expect(waiting).resolves.toEqual([["actual completed answer"]])
        const accepted = Database.use((db) => db.select().from(ChannelIngressAcceptedTable).get())!
        const current = Database.use((db) => currentControlLeaseInTransaction(db, "effect", accepted.id))!
        expect({
          result: Database.use((db) => db.select().from(ChannelIngressOutcomeTable).get())!.result,
          admitted: current.time_activated >= accepted.time_created,
          prior: originalLeaseID,
        }).toEqual({ result, admitted: true, prior: expect.any(String) })
        const history = Database.allFinalized<{ id: string; target_id: string }>(
          "SELECT id,target_id FROM engine_control_activation_lease ORDER BY rowid",
        )
          .filter((row) => row.target_id === accepted.id)
          .map((row) => row.id)
        expect({ history, releasedAt: current.expires_at }).toEqual({
          history: [originalLeaseID, current.id],
          releasedAt: Database.use((db) => db.select().from(ChannelIngressOutcomeTable).get())!.time_created,
        })
      },
    })
  })

  test("a live original process owns its in-flight receipt until its actual callback settles", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { root } = await taskFixture()
        const requestID = Identifier.ascending("question")
        const waiting = Question.ask({
          sessionID: root.id,
          requestID,
          questions: [{ header: "Concurrent", question: "Choose", options: [] }],
        })
        await waitForPending(requestID)
        const input = { ...channel, text: "one answer", request_id: "live-effect-owner", allow_create: false }
        const first = ChannelIngress.message(input)
        const second = await ChannelIngress.message(input).catch((error) => error)
        expect(second).toBeInstanceOf(ChannelIngressProcessingError)
        expect(second.toObject()).toMatchObject({
          data: { code: "CHANNEL_INGRESS_PROCESSING", diagnostic: { owner: "current", requestID: input.request_id } },
        })
        const result = await first
        const { ChannelRoutes } = await import("@/server/routes/channel")
        const { serverErrorResponse } = await import("@/server/error-handler")
        const { Hono } = await import("hono")
        const app = new Hono().onError(serverErrorResponse).route("/channel", ChannelRoutes())
        const replay = await app.request("/channel/message", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify({ ...input, text: "changed answer" }),
        })
        expect(replay.status).toBe(409)
        const conflict = ChannelIngressConflict.parse(await replay.json())
        expect(conflict).toMatchObject({
          name: "ChannelIngressPayloadConflictError",
          data: { code: "CHANNEL_INGRESS_PAYLOAD_CONFLICT", requestID: input.request_id },
        })
        const accepted = Database.use(db => db.select().from(ChannelIngressAcceptedTable)
          .where(eq(ChannelIngressAcceptedTable.request_id, input.request_id)).get())
        expect(accepted).toMatchObject({ input: { text: input.text } })
        expect(conflict.data).toMatchObject({ acceptedID: accepted!.id })
        await expect(waiting).resolves.toEqual([[input.text]])
        await expect(ChannelIngress.message(input)).resolves.toEqual(result)
      },
    })
  })

  test("ordinary replay observes a live process even when its original grant deadline has passed", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { root } = await taskFixture()
        const requestID = Identifier.ascending("question")
        const waiting = Question.ask({
          sessionID: root.id,
          requestID,
          questions: [{ header: "Physical owner", question: "Choose", options: [] }],
        })
        await waitForPending(requestID)
        const input = {
          ...channel,
          text: "the only actual answer",
          request_id: "live-expired-grant",
          allow_create: false,
        }
        using before = ChannelIngress.TestHooks.replaceBeforeEffect(async () => {
          const accepted = Database.use((db) => db.select().from(ChannelIngressAcceptedTable).get())!
          const lease = Database.use((db) => currentControlLeaseInTransaction(db, "effect", accepted.id))!
          using clock = spyOn(Date, "now").mockReturnValue(lease.expires_at + 1)
          using statements = spyOn(Database.Client().$client, "prepare")
          const result = await ChannelIngress.message(input).catch((error) => error)
          const reads = statements.mock.calls.filter(([query]) => query.includes("engine_control_activation_lease"))
          expect(reads).toHaveLength(4) // Caller, effect with grant, original process and current diagnostic.
          expect(result).toBeInstanceOf(ChannelIngressProcessingError)
          expect(result.toObject()).toMatchObject({
            data: {
              code: "CHANNEL_INGRESS_PROCESSING",
              diagnostic: { lease: { id: lease.id, owner_occurrence_id: lease.owner_occurrence_id } },
            },
          })
        })
        const result = await ChannelIngress.message(input)
        await expect(waiting).resolves.toEqual([[input.text]])
        expect(Database.use((db) => db.select().from(ChannelIngressOutcomeTable).get())!.result).toEqual(result)
      },
    })
  })

  test("a superseded original writer receives the typed fence contract and the current owner recovers the true result", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const { root, taskID } = await taskFixture()
        const requestID = Identifier.ascending("question")
        const waiting = Question.ask({
          sessionID: root.id,
          requestID,
          questions: [{ header: "Fence", question: "Choose", options: [] }],
        })
        await waitForPending(requestID)
        let replacement!: { id: string; owner_occurrence_id: string }
        using after = ChannelIngress.TestHooks.replaceAfterEffectBeforeOutcome(() => {
          Database.immediateTransaction((db) => {
            const accepted = db.select().from(ChannelIngressAcceptedTable).get()!
            const original = currentControlLeaseInTransaction(db, "effect", accepted.id)!
            const now = Date.now()
            releaseControlLeaseInTransaction(db, {
              target: "effect",
              targetID: accepted.id,
              leaseID: original.id,
              ownerOccurrenceID: original.owner_occurrence_id,
              now,
            })
            const claim = acquireControlLeaseInTransaction(db, {
              target: "effect",
              targetID: accepted.id,
              ownerOccurrenceID: original.owner_occurrence_id,
              now,
              leaseMilliseconds: 120_000,
            })
            if (!claim.acquired) throw new Error("Actual replacement lease was not acquired")
            replacement = claim.lease
          })
        })
        const input = {
          ...channel,
          text: "original settled answer",
          request_id: "superseded-channel-writer",
          allow_create: false,
        }
        // Await the actual operation before entering the synchronous matcher.
        // This Bun version's native rejects.toBeInstanceOf spins after the
        // preceding clock-spy case and starves the delivery commit timers.
        const fenced = await ChannelIngress.message(input).catch((error) => error)
        expect(fenced).toBeInstanceOf(ControlLeaseFenceLostError)
        after[Symbol.dispose]()
        await expect(waiting).resolves.toEqual([[input.text]])
        const accepted = Database.use((db) => db.select().from(ChannelIngressAcceptedTable).get())!
        expect(Database.use((db) => currentControlLeaseInTransaction(db, "effect", accepted.id))!.id).toBe(
          replacement.id,
        )
        Database.immediateTransaction((db) =>
          releaseControlLeaseInTransaction(db, {
            target: "effect",
            targetID: accepted.id,
            leaseID: replacement.id,
            ownerOccurrenceID: replacement.owner_occurrence_id,
            now: Date.now(),
          }),
        )
        await expect(ChannelIngress.message(input)).resolves.toEqual({
          kind: "interaction",
          message: "Answer recorded.",
          task_id: taskID,
          interaction_id: findInteractionByExternal(requestID)!.id,
        })
      },
    })
  })

  test("Permission recovery returns the real competing operator's winning decision", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ permission_mode: "ask" })
        const { root, taskID } = await taskFixture()
        const asked = Promise.withResolvers<PermissionAuthority.Request>()
        const stop = Bus.subscribe(PermissionAuthority.Event.Asked, (event) => {
          asked.resolve(event.properties)
        })
        const execution = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: root.id,
            messageID: Identifier.ascending("message"),
            toolCallID: Identifier.ascending("part"),
            providerKind: "builtin",
            providerID: "builtin",
            toolName: "webfetch",
            args: { url: "https://example.invalid/competing-channel-decision" },
          },
          async () => "authorized local callback",
        )
        void execution.catch(() => undefined)
        try {
          const request = await withTimeout(asked.promise, 10_000, "Competing Permission Asked")
          using before = ChannelIngress.TestHooks.replaceBeforeEffect(async () => {
            await PermissionAuthority.reply({
              requestID: request.id,
              decision: "deny",
              actorID: "actual-other-operator",
              autoReply: false,
            })
          })
          using after = ChannelIngress.TestHooks.replaceAfterEffectBeforeOutcome(() => {
            throw new Error("competing winner after-effect gap")
          })
          const input = { ...channel, text: "always", request_id: "channel-competing-winner", allow_create: false }
          const interrupted = await ChannelIngress.message(input).catch((error) => error)
          expect(interrupted).toBeInstanceOf(Error)
          expect((interrupted as Error).message).toBe("competing winner after-effect gap")
          before[Symbol.dispose]()
          after[Symbol.dispose]()
          const rejection = await execution.catch((error) => error)
          expect(rejection).toBeInstanceOf(PermissionAuthority.RejectedError)
          const interaction = findInteractionByExternal(request.id)!
          const facts = Database.use((db) => readPermissionRequestFacts(db, request.id))!
          expect({ status: interaction.status, winner: facts.authority!.actor_id, decision: facts.decision }).toEqual({
            status: "rejected",
            winner: "actual-other-operator",
            decision: "deny",
          })
          await expect(ChannelIngress.message(input)).resolves.toEqual({
            kind: "interaction",
            message: "Permission rejected.",
            task_id: taskID,
            interaction_id: interaction.id,
          })
        } finally {
          stop()
          await PermissionAuthority.cancelPendingForSession(root.id, "Competing probe cleanup")
          await Promise.allSettled([execution])
        }
      },
    })
  })

  test("a withdrawn Control opening leaves the retry as the first durable conversation", async () => {
    await using project = await memoryProject()
    const model = { providerID: "control-opening", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({ autoRelease: true })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      const accepted = await Instance.provide({ directory: project.path, fn: async () => {
        const submit = (text: string, caller: AbortController) => ControlMessage.handleStream({
          surface: "panel", text, model: model.providerID + "/" + model.modelID,
        }, () => {}, { signal: caller.signal })
        const cancelled = new AbortController()
        const opening = submit("Withdraw this request", cancelled)
        cancelled.abort()
        await opening
        const result = await submit("Review the invoice", new AbortController())
        if (!result) throw new Error("Expected the retry to complete")
        await SessionPrompt.release(result.control_session_id, project.path)
        return { projectID: Instance.project.id, result }
      } })
      await Instance.disposeAll()
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const conversations = Database.use(db => db.select({ id: SessionTable.id, kind: SessionTable.kind })
        .from(SessionTable).where(eq(SessionTable.project_id, accepted.projectID)).all())
      expect(conversations).toEqual([{ id: accepted.result.control_session_id, kind: "assistant" }])
      const history = await Session.messages({ sessionID: accepted.result.control_session_id })
      expect(history.map(row => row.info)).toMatchObject([
        { role: "user" }, { role: "assistant", id: accepted.result.message_id, finish: "stop" },
      ])
      expect(provider.promptRequests()).toHaveLength(1)
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test.each(["reply", "disconnect"])("a second Control stream reuses standby through %s", async action => {
    await using project = await memoryProject()
    const model = { providerID: "control-reuse", modelID: "session-prompt-owner-model" }
    const controls = { autoRelease: true }
    const provider = startControlledStreamingProvider(controls)
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Control follow-up" })
        const sessionID = session.id
        const parked = Promise.withResolvers<string>()
        using standby = SessionLoop.TestHooks.installStandbyObserver(id => parked.resolve(id))
        const submit = (text: string, caller: AbortController, onStart?: () => void) => ControlMessage.handleStream({
          surface: "panel", sessionID, text, request_id: text, model: model.providerID + "/" + model.modelID,
        }, event => { if (event.type === "start") onStart?.() }, { signal: caller.signal })
        const controller = new AbortController()
        try {
          const withdrawn = new AbortController()
          await submit("Withdraw before execution", withdrawn, () => withdrawn.abort())
          const first = await submit("First input", new AbortController())
          expect(await withTimeout(parked.promise, 10_000, "first Control standby")).toBe(sessionID)
          const generation = SessionPromptOwner.current(sessionID)!.generation
          controls.autoRelease = false
          controller.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
          const next = submit("Next input", controller)
          const second = await waitForControlFollowUp(provider, next, controller.signal)
          expect(SessionPromptOwner.current(sessionID)).toMatchObject({ generation })
          await expect(submit("Concurrent input", new AbortController())).rejects.toMatchObject({ name: "BusyError" })
          if (action === "disconnect") controller.abort()
          else second.release()
          const result = await withTimeout(next, 10_000, "second Control settlement")
          const messages = await Session.messages({ sessionID })
          expect(messages.filter(row => row.info.role === "user").map(row =>
            row.parts.find(part => part.type === "text")?.text)).toEqual(["First input", "Next input"])
          const rows = messages.map(message => message.info)
          expect(rows).toMatchObject([
            { role: "user" }, { role: "assistant", id: first!.message_id, finish: "stop", parentID: rows[0]!.id },
            { role: "user" }, action === "reply"
              ? { role: "assistant", id: result!.message_id, finish: "stop", parentID: rows[2]!.id }
              : { role: "assistant", finish: "error", parentID: rows[2]!.id, error: { name: "MessageAbortedError",
                  data: { cancellation: { source: "control.message_stream_disconnect", requestID: "Next input" } } } },
          ])
          expect(provider.promptRequests()).toHaveLength(2)
        } finally {
          controller.abort()
          for (const request of provider.requests) request.release()
          await SessionPrompt.release(sessionID, session.directory)
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test.each(["an earlier abort listener", "a rejected write"])("a disconnected panel request settles its exact executing reply across %s", async disconnect => {
    await using project = await memoryProject()
    const model = { providerID: "control-route", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider()
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: "Control route" })
        const caller = new AbortController()
        const request = new Request("http://localhost/message/stream", {
          method: "POST", signal: caller.signal, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            surface: "panel", sessionID, text: "Check the pending turn", request_id: "pending-panel-reply",
            model: model.providerID + "/" + model.modelID,
          }),
        })
        request.signal.addEventListener("abort", event => event.stopImmediatePropagation(), { once: true })
        const failWrite = Promise.withResolvers<void>()
        const write = SSEStreamingApi.prototype.writeSSE
        using failure = disconnect === "a rejected write"
          ? spyOn(SSEStreamingApi.prototype, "writeSSE").mockImplementationOnce(async function (this: SSEStreamingApi, frame: SSEMessage) {
              await write.call(this, frame)
              await failWrite.promise
              throw new Error("Panel output failed after the initial frame")
            })
          : undefined
        const response = await PanelRoutes().fetch(request)
        expect(response.status).toBe(200)
        const reader = response.body!.getReader()
        try {
          expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: {"type":"start"}\n\n')
          const deadline = AbortSignal.timeout(30_000)
          while (!provider.promptRequests().length) {
            deadline.throwIfAborted()
            await Bun.sleep(20)
          }
          const pending = (await Session.messages({ sessionID })).at(-1)!.info
          expect(pending.role).toBe("assistant")
          const finished = Promise.withResolvers<void>()
          const unsubscribe = Bus.subscribe(Message.Event.Updated, ({ properties: { info } }) => {
            if (info.id === pending.id && info.role === "assistant" && info.time.completed) finished.resolve()
          })
          try {
            if (failure) failWrite.resolve()
            else {
              caller.abort()
              expect(request.signal.aborted).toBe(true)
            }
            await withTimeout(finished.promise, 10_000, "panel request cancellation receipt")
            expect((await Session.messages({ sessionID })).at(-1)!.info).toMatchObject({
              id: pending.id, finish: "error", error: { name: "MessageAbortedError",
                data: { cancellation: { source: "control.message_stream_disconnect", requestID: "pending-panel-reply" } } },
            })
          } finally {
            unsubscribe()
          }
        } finally {
          failWrite.resolve()
          await reader.cancel()
          for (const item of provider.requests) item.release()
          await SessionPrompt.release(sessionID, directory)
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("Control retains the complete progress of repeated task queries with one ownership read per assistant", async () => {
    await using project = await memoryProject()
    const model = { providerID: "control-progress", modelID: "session-prompt-owner-model" }
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [
        { id: "list-1", name: "panel_query_task", arguments: {} },
        { id: "list-2", name: "panel_query_task", arguments: { include: ["board"] } },
      ],
    })
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      await Instance.provide({ directory: project.path, fn: async () => {
        const { id: sessionID, directory } = await Session.create({ kind: "assistant", title: "Control progress" })
        const updates: Array<{ tool: string; messageID: string }> = []
        const unsubscribe = Bus.subscribe(Message.Event.PartUpdated, event => {
          const part = event.properties.part
          if (part.sessionID === sessionID && part.type === "tool") updates.push({ tool: part.tool, messageID: part.messageID })
        })
        try {
          using statements = spyOn(Database.Client().$client, "prepare")
          const response = await PanelRoutes().request("/message/stream", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              surface: "panel", sessionID, text: "List tasks then inspect their boards.", model: model.providerID + "/" + model.modelID,
            }),
          })
          const events = (await response.text()).trimEnd().split("\n\n")
            .map(frame => PanelMessageStreamEvent.parse(JSON.parse(frame.replace(/^data: /, ""))))
          const done = events.pop()
          if (done?.type !== "done") throw new Error("Expected a completed panel reply")
          const reads = statements.mock.calls.filter(([query]) =>
            query.includes("$.acceptedInputMessageIDs") && query.includes('("message"."id" = ?)') && query.includes('("message"."session_id" = ?)'),
          )
          expect(done.result.tool_result_refs.map(ref => ref.call_id)).toEqual(["list-1", "list-2"])
          expect(events).toEqual([{ type: "start" }, ...updates.map(({ tool }) => ({ type: "tool" as const, tool }))])
          expect([...new Set(updates.map(update => update.messageID))]).toEqual(done.result.tool_result_refs.map(ref => ref.message_id))
          expect(reads).toHaveLength(2)
        } finally {
          unsubscribe()
          await SessionPrompt.release(sessionID, directory)
        }
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("a streamed Control query and its recovered receipt follow the exact input across late writes", async () => {
    await using project = await memoryProject()
    const model = { providerID: "local-control", modelID: "session-prompt-owner-model" }
    const callID = "current-query"
    const provider = startControlledStreamingProvider({
      promptToolCalls: [{ id: callID, name: "panel_query_task", arguments: {} }],
    })
    const causation = { source: "channel.ingress", occurrenceID: Identifier.ascending("call") }
    try {
      await configurePermissionProject(project.path, model, provider.apiURL)
      const live = await Instance.provide({ directory: project.path, fn: async () => {
        const session = await Bus.withCausation(causation, () => Session.create({ kind: "assistant", title: "Control query" }))
        const sessionID = session.id
        const events: string[] = []
        const controller = new AbortController()
        const run = Bus.withCausation(causation, () => ControlMessage.handleStream({
          surface: "panel", sessionID, text: "List current tasks.", model: model.providerID + "/" + model.modelID,
        }, event => {
          if (event.type === "tool") events.push(event.tool)
        }, { signal: controller.signal }))
        try {
          const second = await waitForControlFollowUp(provider, run, controller.signal)
          const query = (await Session.messages({ sessionID })).find(message =>
            message.parts.some(part => part.type === "tool" && part.callID === callID))
          if (query?.info.role !== "assistant") throw new Error("Expected the actual query owner")
          const tool = query.parts.find(part => part.type === "tool" && part.callID === callID)
          if (tool?.type !== "tool" || tool.state.status !== "completed") throw new Error("Expected a completed query")
          // A different input's result arrives while the final request is streaming.
          const created = Date.now()
          const other = await Session.updateMessage({
            id: Identifier.ascending("message"), sessionID, role: "user", author: "user", agent: "control", model,
            time: { created },
          })
          const prior = await Session.updateMessage({
            ...query.info, orderKey: undefined, id: Identifier.ascending("message"), parentID: other.id, acceptedInputMessageIDs: [other.id],
            time: { created: created + 1 }, finish: undefined,
          })
          await Session.updatePart({
            type: "tool", sessionID, id: Identifier.ascending("part"), messageID: prior.id, callID: "late-query",
            tool: "panel_query_task_artifacts",
            state: { ...tool.state, output: JSON.stringify({ kind: "progress", task_id: "other-task" }) },
          })
          if (prior.role !== "assistant") throw new Error("Expected the concurrent assistant")
          await Session.updateMessage({ ...prior, finish: "stop", time: { ...prior.time, completed: Date.now() } })
          second.release()
          const result = await withTimeout(run, 30_000, "control reply")
          expect(result?.tool_result_refs).toEqual([{
            session_id: sessionID, message_id: query.info.id, part_id: tool.id, call_id: callID, tool_name: tool.tool,
          }])
          expect([...new Set(events)]).toEqual([tool.tool])
          return result
        } finally {
          controller.abort()
          for (const request of provider.requests) request.release()
          await run.catch(() => undefined)
          await SessionPrompt.release(sessionID, session.directory)
        }
      } })
      await Instance.disposeAll()
      await Database.awaitEffectIdle(10_000)
      Database.close()
      const recovered = await Instance.provide({
        directory: project.path,
        fn: () => ControlMessage.recover({ projectID: Instance.project.id, causation }),
      })
      expect(recovered).toEqual(live)
      // Only Control turns advertise the query tool. Independent review requests
      // use the same local streaming endpoint with their own tool contract.
      const turns = provider.promptRequests().filter(({ body }) =>
        (body as { tools?: { function?: { name?: string } }[] }).tools?.some(
          (tool) => tool.function?.name === "panel_query_task",
        ),
      )
      expect(turns).toHaveLength(2)
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("Control recovery reads the exact persisted completed turn through the shared result projection", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // This is a focused persistent-fact projection contract. These authored
        // fixture messages are not claimed as a real model execution.
        const causation = { source: "channel.ingress", occurrenceID: Identifier.ascending("call") }
        let session!: Session.Info, userID!: string, replyID!: string
        await Bus.withCausation(causation, async () => {
          session = await Session.create({ kind: "assistant", title: "Original Control request" })
          userID = Identifier.ascending("message")
          replyID = Identifier.ascending("message")
          await Session.persistMessage({
            info: {
              id: userID,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "control",
              model: { providerID: "test", modelID: "control-projection" },
              time: { created: Date.now() },
            },
            parts: [{
              type: "text", id: Identifier.ascending("part"), sessionID: session.id, messageID: userID,
              text: "Review this chapter. ".repeat(8_192),
            }],
          })
          const reply: Message.Assistant = {
            id: replyID,
            sessionID: session.id,
            role: "assistant",
            author: "control",
            agent: "control",
            parentID: userID,
            modelID: "control-projection",
            providerID: "test",
            cost: 0,
            path: { cwd: project.path, root: project.path },
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: Date.now(), completed: Date.now() },
          }
          await Session.persistMessage({ info: reply, parts: [{
            type: "text", id: Identifier.ascending("part"), sessionID: session.id, messageID: reply.id, text: "Reviewed.",
          }] })
        })
        const later = Identifier.ascending("message")
        await Session.persistMessage({
          info: {
            id: later,
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "control",
            model: { providerID: "test", modelID: "control-projection" },
            time: { created: Date.now() },
          },
          parts: [],
        })
        await Session.persistMessage({
          info: {
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "assistant",
            author: "control",
            agent: "control",
            parentID: later,
            modelID: "control-projection",
            providerID: "test",
            cost: 0,
            path: { cwd: project.path, root: project.path },
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            finish: "stop",
            time: { created: Date.now(), completed: Date.now() },
          },
          parts: [],
        })
        await Database.awaitEffectIdle(10_000)
        using events = spyOn(BusPublicationOutboxTable.event_type, "mapFromDriverValue")
        using parts = spyOn(PartTable.message_id, "mapFromDriverValue")
        await expect(ControlMessage.recover({ projectID: Instance.project.id, causation })).resolves.toEqual({
          kind: "panel_response",
          message_id: replyID,
          control_session_id: session.id,
          tool_result_refs: [],
        })
        expect({
          publications: events.mock.calls.map(([type]) => type).sort(),
          partOwners: parts.mock.calls.map(([id]) => id),
        }).toEqual({
          publications: ["message.created", "message.updated", "session.created"],
          partOwners: [replyID],
        })
      },
    })
  })

  test("Project deletion retains Channel facts and a recreated generation owns fresh requests", async () => {
    await using project = await memoryProject()
    const input = { ...channel, text: "status", request_id: "old-project-request", allow_create: false }
    const { owner, original, outcome } = await Instance.provide({
      directory: project.path,
      fn: async () => {
        const owner = Project.occurrence(Instance.project.id)!
        await ChannelIngress.message(input)
        return Database.readSnapshot(db => ({
          owner,
          original: db.select().from(ChannelIngressAcceptedTable).all(),
          outcome: db.select().from(ChannelIngressOutcomeTable).all(),
        }))
      },
    })
    const deletion = await deleteProject(owner.project, {
      actor: "user",
      source: "project.delete",
      surface: "api",
      requestID: "delete-channel-history",
      reason: "Delete isolated Channel Project",
    })
    expect({
      status: deletion.status,
      accepted: Database.use((db) => db.select().from(ChannelIngressAcceptedTable).all()),
      outcome: Database.use((db) => db.select().from(ChannelIngressOutcomeTable).all()),
    }).toEqual({ status: "committed", accepted: original, outcome })
    expect(
      ChannelIngress.inspect({ projectID: owner.project.id, platform: "slack", requestID: input.request_id }),
    ).toMatchObject({
      owner: "retired",
      projectGeneration: owner.generation,
      currentProjectGeneration: null,
      outcomeRecorded: true,
    })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const current = Project.occurrence(Instance.project.id)!
        const error = await ChannelIngress.message(input).catch((error) => error)
        expect(error).toBeInstanceOf(ChannelIngressOwnerConflictError)
        expect(error.toObject()).toMatchObject({
          data: {
            code: "CHANNEL_INGRESS_OWNER_CONFLICT",
            diagnostic: {
              projectGeneration: owner.generation,
              currentProjectGeneration: current.generation,
              owner: "retired",
            },
          },
        })
        const fresh = await ChannelIngress.message({ ...input, request_id: "new-project-request" })
        const accepted = Database.use((db) =>
          db
            .select()
            .from(ChannelIngressAcceptedTable)
            .where(eq(ChannelIngressAcceptedTable.request_id, "new-project-request"))
            .get(),
        )!
        expect({ id: current.project.id, generation: accepted.project_generation, result: fresh.kind }).toEqual({
          id: owner.project.id,
          generation: current.generation,
          result: "panel_response",
        })
      },
    })
  })
})
