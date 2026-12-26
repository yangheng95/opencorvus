import z from "zod"
import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { asSchema } from "ai"
import { DispatchOutcome } from "@/agent/dispatch-outcome"
import { Identifier } from "@/id/id"
import { DispatchAgentsToolTestHooks } from "@/orchestrator/dispatch-agents-tool"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionLoop } from "@/session/loop"
import { MessageStore } from "@/session/message-store"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { DispatchCollectionMemberResultSchema, DispatchCollectionTeamMemberSchema, DispatchJoinModeSchema, PersistedDispatchCollectionMemberInputSchema as childSchema } from "@/engine/dispatch-collection-contract"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

function frontierInput(targets: readonly string[], continuation?: number) {
  return {
    team: targets.map((target, index) => ({
      name: `member-${index + 1}`,
      target,
      responsibility: `Own the bounded ${target} responsibility`,
      boundary: `Operate only on the ${target} partition`,
      expected_result: `Return the evidenced ${target} result`,
      depends_on: [],
    })),
    dispatches: targets.map((target, index) => ({
      dispatch: {
        target,
        work_scope: { kind: "task" as const },
        turn: index === continuation ? {
          kind: "continuation" as const,
          authority: { kind: "prior_dispatch" as const, continuation_dispatch_id: Identifier.ascending("artifact") },
          guidance: "Finish the prior assignment",
          evidence_locators: [],
        } : {
          kind: "initial" as const,
          workflow_subject: { kind: "direct" as const },
          use_worktree: false,
          input: {},
        },
      },
    })),
  }
}

async function persistedOuter(input: ReturnType<typeof frontierInput>) {
  const session = await Session.create({ kind: "orchestrator", title: "Canonical dispatch collection" })
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: session.id,
    role: "user",
    author: "user",
    agent: "orchestrator",
    model: { providerID: "test", modelID: "test" },
    time: { created: Date.now() },
  })
  const messageID = Identifier.ascending("message")
  await Session.updateMessage({
    id: messageID,
    parentID: user.id,
    sessionID: session.id,
    role: "assistant",
    author: "orchestrator",
    agent: "orchestrator",
    providerID: "test",
    modelID: "test",
    path: { cwd: Instance.directory, root: Instance.directory },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
    time: { created: Date.now() },
  })
  const partID = Identifier.ascending("part")
  const callID = Identifier.ascending("call")
  await Session.updatePart({
    id: partID,
    sessionID: session.id,
    messageID,
    type: "tool",
    callID,
    tool: "dispatch_agents",
    state: { status: "running", input, time: { start: Date.now() } },
  })
  return { sessionID: session.id, messageID, partID, callID }
}

const memberOptions = z.object({
  opencorvus: z.object({
    sessionID: z.string(), messageID: z.string(), toolCallID: z.string(), toolPartID: z.string(),
    visibleToolName: z.literal("dispatch_agents"),
    collectionMember: z.object({
      index: z.number().int(), count: z.number().int(), writeCount: z.number().int(),
      joinMode: DispatchJoinModeSchema, member: DispatchCollectionTeamMemberSchema,
      roster: DispatchCollectionTeamMemberSchema.array(), ownershipOverlaps: z.array(z.unknown()),
    }),
  }),
})
const collection = z.object({ members: DispatchCollectionMemberResultSchema.array() })

function executionOptions(identity: Awaited<ReturnType<typeof persistedOuter>>, signal?: AbortSignal) {
  return {
    toolCallId: identity.callID,
    messages: [],
    context: {},
    ...(signal ? { abortSignal: signal } : {}),
    opencorvus: {
      sessionID: identity.sessionID,
      messageID: identity.messageID,
      toolCallID: identity.callID,
      toolPartID: identity.partID,
      visibleToolName: "dispatch_agents",
    },
  }
}

const childContract = {
  inputSchema: childSchema,
  ownsWorktreeUsage: (target: string) => target === "a" || target === "b",
}

describe("dispatch_agents canonical collection occurrence", () => {
  test("binds every member to the one persisted model-authored Tool occurrence", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const input = frontierInput(["a", "b"])
        const identity = await persistedOuter(input)
        const invocations: unknown[] = []
        const frontier = DispatchAgentsToolTestHooks.create(
          {
            inputSchema: childSchema,
            execute: async (_request: unknown, options: unknown) => {
              invocations.push(options)
              return DispatchOutcome.accepted({
                sessionID: Identifier.descending("session"),
                dispatchLineageID: Identifier.ascending("artifact"),
              })
            },
          },
          {},
          childContract,
        )
        if (!frontier.execute) throw new Error("dispatch_agents has no executor")
        const providerSchema = await asSchema(frontier.inputSchema).jsonSchema
        const definitions = providerSchema.$defs
        if (!definitions) throw Error("Missing provider definitions")
        const dispatchesSchema = Object.values(definitions).find(
          definition => typeof definition === "object" && definition.description?.startsWith("The complete dependency-ready frontier."),
        )
        if (!dispatchesSchema || typeof dispatchesSchema !== "object") throw Error("Missing dispatch frontier schema")
        const items = dispatchesSchema.items
        if (!items || typeof items !== "object" || Array.isArray(items) || !items.$ref) throw Error("Missing member reference")
        const memberDefinitionID = items.$ref.split("/").at(-1)
        if (!memberDefinitionID) throw Error("Missing member definition ID")
        expect(definitions[memberDefinitionID]).toMatchObject({
          type: "object",
          properties: { dispatch: { type: "object" } },
          required: ["dispatch"],
          additionalProperties: false,
        })
        const result = await frontier.execute(input, executionOptions(identity))
        if (!("output" in result)) throw new Error("Expected a completed dispatch collection output")
        expect(invocations.map((options) => memberOptions.parse(options).opencorvus)).toEqual([
          {
            sessionID: identity.sessionID,
            messageID: identity.messageID,
            toolCallID: identity.callID,
            toolPartID: identity.partID,
            visibleToolName: "dispatch_agents",
            collectionMember: {
              index: 0, count: 2, writeCount: 2, joinMode: "all",
              member: input.team[0], roster: input.team, ownershipOverlaps: [],
            },
          },
          {
            sessionID: identity.sessionID,
            messageID: identity.messageID,
            toolCallID: identity.callID,
            toolPartID: identity.partID,
            visibleToolName: "dispatch_agents",
            collectionMember: {
              index: 1, count: 2, writeCount: 2, joinMode: "all",
              member: input.team[1], roster: input.team, ownershipOverlaps: [],
            },
          },
        ])
        expect(result.metadata).toMatchObject({ completed_count: 2, member_names: ["member-1", "member-2"] })
        expect(collection.parse(JSON.parse(result.output)).members.map((member) => member.member_index)).toEqual([0, 1])
        expect(
          (await MessageStore.parts(identity.messageID)).map((part) => ({
            id: part.id,
            tool: part.type === "tool" ? part.tool : part.type,
            status: part.type === "tool" ? part.state.status : undefined,
          })),
        ).toEqual([{ id: identity.partID, tool: "dispatch_agents", status: "running" }])
      },
    })
  })

  test("a failed first checkpoint waits for the late member and restores its committed result on replay", async () => {
    await using project = await memoryProject()
    await Instance.provide({ directory: project.path, fn: async () => {
      const input = frontierInput(["a", "b"])
      const identity = await persistedOuter(input)
      const order: string[] = []
      const first = Promise.withResolvers<void>()
      const failure = new Error("first checkpoint write failed")
      const checkpoint = Session.appendToolProgress
      using write = spyOn(Session, "appendToolProgress").mockImplementationOnce(Object.assign(async () => {
        first.resolve()
        throw failure
      }, { force: checkpoint.force, schema: checkpoint.schema }))
      const frontier = DispatchAgentsToolTestHooks.create({
        inputSchema: childSchema,
        execute: async (request: { dispatch: { target: string } }) => {
          if (request.dispatch.target === "b") await first.promise
          order.push(request.dispatch.target)
          return DispatchOutcome.accepted({
            sessionID: Identifier.descending("session"),
            dispatchLineageID: Identifier.ascending("artifact"),
          })
        },
      }, { afterMemberSettled: ({ memberIndex }) => { order.push("saved-" + memberIndex) } }, childContract)
      const run = () => frontier.execute!(input, executionOptions(identity))
      await expect(run()).rejects.toBe(failure)
      expect(order).toEqual(["a", "b", "saved-1"])
      const replay = await run()
      expect(replay).toMatchObject({ metadata: { completed_count: 2 } })
      expect(order).toEqual(["a", "b", "saved-1", "a", "saved-0"])
    } })
  })

  test("replays settled member checkpoints from the exact outer input", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const input = frontierInput(["a", "c", "a", "b"], 3)
        const identity = await persistedOuter(input)
        const observed: string[] = []
        const frontier = DispatchAgentsToolTestHooks.create(
          {
            inputSchema: childSchema,
            execute: async (request: { dispatch: { target: string } }, options: unknown) => {
              const { index, writeCount } = memberOptions.parse(options).opencorvus.collectionMember
              observed.push(`${request.dispatch.target}:${index}:${writeCount}`)
              return DispatchOutcome.accepted({
                sessionID: Identifier.descending("session"),
                dispatchLineageID: Identifier.ascending("artifact"),
              })
            },
          },
          {},
          childContract,
        )
        if (!frontier.execute) throw new Error("dispatch_agents has no executor")
        const first = await frontier.execute(input, executionOptions(identity))
        const replay = await frontier.execute(input, executionOptions(identity))
        expect({ observed, first, replay }).toEqual({
          observed: ["a:0:2", "c:1:2", "a:2:2", "b:3:2"],
          first,
          replay: first,
        })
      },
    })
  })

  test("returns the exact collection-identity error for replay input drift", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const persisted = frontierInput(["a"])
        const identity = await persistedOuter(persisted)
        const frontier = DispatchAgentsToolTestHooks.create(
          {
            inputSchema: childSchema,
            execute: async () =>
              DispatchOutcome.accepted({
                sessionID: Identifier.descending("session"),
                dispatchLineageID: Identifier.ascending("artifact"),
              }),
          },
          {},
          childContract,
        )
        if (!frontier.execute) throw new Error("dispatch_agents has no executor")
        await expect(
          frontier.execute(frontierInput(["b"]), executionOptions(identity)),
        ).rejects.toThrow(
          `dispatch_agents persisted occurrence ${identity.partID}/${identity.callID} does not match its exact collection input`,
        )
      },
    })
  })

  test("completes one collection result with exact typed member failures", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const input = frontierInput(["a", "b"])
        const identity = await persistedOuter(input)
        const frontier = DispatchAgentsToolTestHooks.create(
          {
            inputSchema: childSchema,
            execute: async (request: { dispatch: { target: string } }) => {
              if (request.dispatch.target === "b") throw new Error("member b admission failed")
              return DispatchOutcome.accepted({
                sessionID: Identifier.descending("session"),
                dispatchLineageID: Identifier.ascending("artifact"),
              })
            },
          },
          {},
          childContract,
        )
        if (!frontier.execute) throw new Error("dispatch_agents has no executor")
        const result = await frontier.execute(input, executionOptions(identity))
        if (!("output" in result)) throw new Error("Expected a completed dispatch collection output")
        const members = collection.parse(JSON.parse(result.output)).members
        expect(result.metadata.completed_count).toBe(1)
        expect(members.map((member) => ({ index: member.member_index, status: member.status }))).toEqual([
          { index: 0, status: "completed" },
          { index: 1, status: "failed" },
        ])
        if (members[1].status !== "failed") throw Error("Expected second member admission failure")
        expect(members[1].failure.message).toContain("member b admission failed")
      },
    })
  })

  test("preserves caller cancellation for recovery of the same outer occurrence", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const input = frontierInput(["a"])
        const identity = await persistedOuter(input)
        const controller = new AbortController()
        const reason = new DOMException("caller stopped collection", "AbortError")
        const frontier = DispatchAgentsToolTestHooks.create(
          {
            inputSchema: childSchema,
            execute: async () => {
              controller.abort(reason)
              controller.signal.throwIfAborted()
            },
          },
          {},
          childContract,
        )
        if (!frontier.execute) throw new Error("dispatch_agents has no executor")
        let failure: unknown
        try {
          await frontier.execute(input, executionOptions(identity, controller.signal))
        } catch (error) {
          failure = error
        }
        expect(failure).toBe(reason)
        expect((await MessageStore.parts(identity.messageID))[0]).toMatchObject({
          id: identity.partID,
          tool: "dispatch_agents",
          state: { status: "running" },
        })
      },
    })
  })

  test("settles the real outer occurrence when recovery has no Task authority", async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const input = frontierInput(["a"])
        const identity = await persistedOuter(input)
        expect(await SessionLoop.terminalizeRecoveredIncompleteAssistant(identity.sessionID)).toBe(true)
        expect((await MessageStore.parts(identity.messageID))[0]).toMatchObject({
          id: identity.partID,
          tool: "dispatch_agents",
          state: { status: "error" },
        })
      },
    })
  })
})
