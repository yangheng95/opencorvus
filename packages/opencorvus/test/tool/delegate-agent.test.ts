import { toolSchemaModel } from "../fixture/tool-schema-model"
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { CapabilityRules } from "../../src/capability/rules"
import { Instance } from "../../src/project/instance"
import { Identifier } from "../../src/id/id"
import { Session } from "../../src/session"
import type { Message } from "../../src/session/message"
import { MessageStore } from "../../src/session/message-store"
import { ProtocolStore } from "../../src/protocol/store"
import { SubagentRuntime } from "../../src/runtime/subagent-runtime"
import { Database } from "../../src/storage/db"
import {
  awaitTaskMessageProtocolBridgeIdle,
  ensureTaskMessageProtocolBridge,
} from "../../src/orchestrator/protocol/message-bridge"
import { SessionLoop } from "../../src/session/loop"
import { fn } from "@opencorvus-ai/util/fn"
import { SessionStatus } from "../../src/session/status"
import { DelegateAgentTool } from "../../src/tool/delegate-agent"
import { Tool } from "../../src/tool/tool"
import { WriteTool } from "../../src/tool/write"
import { ReadTool } from "../../src/tool/read"
import { BashTool } from "../../src/tool/bash"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { tmpdir } from "../fixture/fixture"

afterEach(async () => {
  mock.restore()
  await Instance.disposeAll()
})

async function childReply(
  input: Message.User,
  text: string,
  options: { error?: Message.Assistant["error"]; finish?: string } = {},
): Promise<Message.WithParts> {
  const messageID = Identifier.ascending("message")
  return Session.persistMessage({
    info: {
      id: messageID,
      sessionID: input.sessionID,
      role: "assistant",
      author: input.agent,
      parentID: input.id,
      time: { created: Date.now(), completed: Date.now() },
      agent: input.agent,
      finish: options.finish ?? "stop",
      ...(options.error ? { error: options.error } : {}),
      providerID: input.model.providerID,
      modelID: input.model.modelID,
      cost: 0,
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      path: { cwd: Instance.directory, root: Instance.worktree },
    },
    parts: text
      ? [
          {
            id: Identifier.ascending("part"),
            sessionID: input.sessionID,
            messageID,
            type: "text",
            text,
          },
        ]
      : [],
  })
}

function respondToChild(reply: (input: Message.User, parts: Message.Part[]) => Promise<Message.WithParts>) {
  spyOn(SessionLoop, "loop").mockImplementation(
    fn(SessionLoop.LoopInput, async ({ sessionID, reply_to_message_id: messageID }) => {
      if (!messageID) throw new Error("Expected the delegated input")
      const { info, parts } = await MessageStore.get({ sessionID, messageID })
      if (info.role !== "user") throw new Error("Expected a committed user Message")
      return reply(info, parts)
    }),
  )
}

function context(input: {
  parentID: string
  agent?: "coding" | "chat" | "work" | "mission"
  abort?: AbortSignal
  callID?: string
}) {
  return {
    sessionID: input.parentID,
    messageID: "msg_parent",
    callID: input.callID ?? "call_delegate",
    agent: input.agent ?? "coding",
    abort: input.abort ?? new AbortController().signal,
    extra: { model: toolSchemaModel("exact-parent-model", "test") },
    messages: [],
    executionAuthority: Object.freeze({
      kind: "conversation" as const,
      sessionID: input.parentID,
      projectID: Instance.project.id,
      directory: Instance.directory,
    }),
    executionSurface: Tool.executionSurface(["delegate_agent"], []),
    metadata: () => {},
  }
}

describe("delegate_agent", () => {
  const providerError = {
    name: "UnknownError",
    data: { message: "AI_StreamProviderError: Our servers are currently overloaded. Please try again later." },
  } as const
  const providerDetail = "[assistant] LLM error during work: UnknownError: " + providerError.data.message
  const failures: Array<{
    label: string
    text: string
    finish: string
    error?: Message.Assistant["error"]
    errorName: string
    detail: string
    reason: "error" | "aborted"
    cancelParent?: boolean
  }> = [
    {
      label: "Provider error",
      text: "",
      finish: "error",
      error: providerError,
      errorName: "AgentRunError",
      detail: providerDetail,
      reason: "error",
    },
    {
      label: "Provider error with partial output",
      text: "I have started reading.",
      finish: "error",
      error: providerError,
      errorName: "AgentRunError",
      detail: providerDetail,
      reason: "error",
    },
    {
      label: "output limit",
      text: "Partial review",
      finish: "length",
      errorName: "AgentRunError",
      detail:
        "[assistant] LLM error during work: MessageOutputLengthError: The model response exceeded its output limit.",
      reason: "error",
    },
    {
      label: "cancelled reply",
      text: "Partial review",
      finish: "error",
      error: { name: "MessageAbortedError", data: { message: "The delegated request was cancelled." } },
      errorName: "MessageAbortedError",
      detail: "MessageAbortedError: The delegated request was cancelled.",
      reason: "aborted",
    },
    {
      label: "empty completed reply",
      text: "",
      finish: "stop",
      errorName: "AgentRunError",
      detail: "[assistant] work returned an empty text handoff",
      reason: "error",
    },
    {
      label: "error finish with incomplete diagnostic",
      text: "Partial review",
      finish: "error",
      errorName: "AgentRunError",
      detail: "[assistant] LLM error during work: error finish has no recorded diagnostic",
      reason: "error",
    },
    {
      label: "parent cancellation at reply admission",
      text: "Finished reading.",
      finish: "stop",
      errorName: "Error",
      detail: "Parent stopped this delegated request.",
      reason: "aborted",
      cancelParent: true,
    },
  ]

  for (const failure of failures)
    test(`publishes the exact ${failure.label} before settling its occurrence`, async () => {
      await using tmp = await tmpdir({ git: true })
      let parentID = "",
        childID = "",
        inputID = "",
        finalID = ""
      const expected = () => ({
        parentSessionID: parentID,
        sessionID: childID,
        finalMessageID: finalID,
        status: failure.reason,
        error: failure.detail,
      })
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          ensureTaskMessageProtocolBridge()
          const parent = await Session.create({ kind: "assistant", title: "Parent Work failure contract" })
          parentID = parent.id
          const parentAbort = new AbortController()
          // This boundary returns real durable Message facts; it does not simulate a Provider qualification.
          respondToChild(async (input) => {
            childID = input.sessionID
            inputID = input.id
            const result = await childReply(input, failure.text, failure)
            finalID = result.info.id
            if (failure.cancelParent) parentAbort.abort(new Error(failure.detail))
            return result
          })
          const tool = await DelegateAgentTool.init()
          const outcome = await tool
            .execute(
              { instruction: "Read the requested evidence and report the result." },
              context({ parentID: parent.id, agent: "work", abort: parentAbort.signal }),
            )
            .then(
              (result) => ({ kind: "completed", result }),
              (error: Error) => ({ kind: "failed", error }),
            )
          await awaitTaskMessageProtocolBridgeIdle()
          if (failure.cancelParent) expect("error" in outcome && outcome.error).toBe(parentAbort.signal.reason)
          const terminal = ProtocolStore.latestSessionOccurrenceEvent(
            childID,
            "agent.execution.lifecycle",
            inputID,
          )?.payload
          expect({ outcome, terminal }).toMatchObject({
            outcome: { kind: "failed", error: { name: failure.errorName, message: failure.detail } },
            terminal: {
              inputMessageID: inputID,
              agentID: "work",
              status: { type: "terminal", reason: failure.reason, error: failure.detail, final_message_id: finalID },
            },
          })
          const original = await MessageStore.get({ sessionID: childID, messageID: finalID })
          expect(original.info).toMatchObject({
            finish: failure.finish,
            parentID: inputID,
            ...(failure.error ? { error: failure.error } : {}),
          })
          expect(original.parts.filter((part) => part.type === "text").map((part) => part.text)).toEqual(
            failure.text ? [failure.text] : [],
          )
          expect(SubagentRuntime.getManagedRun(parentID, childID)).toMatchObject(expected())
        },
      })
      await Instance.disposeAll()
      await Instance.provide({
        directory: tmp.path,
        fn: async () => {
          expect(
            ProtocolStore.latestSessionOccurrenceEvent(childID, "agent.execution.lifecycle", inputID)?.payload,
          ).toMatchObject({
            inputMessageID: inputID,
            status: { type: "terminal", reason: failure.reason, error: failure.detail, final_message_id: finalID },
          })
          const wait = await SubagentRuntime.waitManagedRuns({ parentSessionID: parentID, sessionIDs: [childID], waitMs: 0 })
          expect(wait).toMatchObject({ allSettled: true, timedOut: false, snapshots: [expected()] })
          expect(SubagentRuntime.listManagedRuns(parentID)).toMatchObject([expected()])
        },
      })
    })

  test("parallel delegated calls retain their own failure and success across Project owners", async () => {
    await using first = await tmpdir({ git: true })
    await using second = await tmpdir({ git: true })
    const parents = await Promise.all(
      [first, second].map((project) =>
        Instance.provide({
          directory: project.path,
          fn: () => Session.create({ kind: "assistant", title: "Parallel Work parent" }),
        }),
      ),
    )
    const cases = [
      { parent: parents[0]!, directory: first.path, callID: "call_failed", failure: true },
      { parent: parents[0]!, directory: first.path, callID: "call_success", failure: false },
      { parent: parents[1]!, directory: second.path, callID: "call_other_project", failure: false },
    ]
    const replies = new Map<string, { childID: string; inputID: string; finalID: string }>()
    respondToChild(async (input) => {
      const child = await Session.get(input.sessionID)
      const callID = String((child.metadata?.delegation as { parentToolCallID?: string })?.parentToolCallID)
      const scenario = cases.find((item) => item.callID === callID)!
      const final = await childReply(
        input,
        "Recorded evidence.",
        scenario.failure ? { error: providerError, finish: "error" } : {},
      )
      replies.set(callID, { childID: child.id, inputID: input.id, finalID: final.info.id })
      return final
    })
    const results = await Promise.all(
      cases.map((scenario) =>
        Instance.provide({
          directory: scenario.directory,
          fn: async () => {
            ensureTaskMessageProtocolBridge()
            const tool = await DelegateAgentTool.init()
            const outcome = await tool
              .execute(
                { instruction: "Read and report the evidence." },
                context({
                  parentID: scenario.parent.id,
                  agent: "work",
                  callID: scenario.callID,
                }),
              )
              .then(
                () => "completed",
                () => "error",
              )
            await awaitTaskMessageProtocolBridgeIdle()
            const reply = replies.get(scenario.callID)!
            const child = await Session.get(reply.childID)
            const event = ProtocolStore.latestSessionOccurrenceEvent(
              reply.childID,
              "agent.execution.lifecycle",
              reply.inputID,
            )!
            return {
              projectID: child.projectID,
              parentID: child.parentID,
              inputID: event.payload?.inputMessageID,
              finalID: (event.payload?.status as { final_message_id?: string }).final_message_id,
              reason: (event.payload?.status as { reason?: string }).reason,
              outcome,
            }
          },
        }),
      ),
    )
    expect(results).toEqual(
      cases.map((scenario) => ({
        projectID: scenario.parent.projectID,
        parentID: scenario.parent.id,
        inputID: replies.get(scenario.callID)!.inputID,
        finalID: replies.get(scenario.callID)!.finalID,
        reason: scenario.failure ? "error" : "completed",
        outcome: scenario.failure ? "error" : "completed",
      })),
    )
    await Instance.disposeAll()
    await Instance.provide({
      directory: first.path,
      fn: async () => {
        const parentID = parents[0]!.id
        const failed = replies.get("call_failed")!
        const success = replies.get("call_success")!
        const read = (...ids: string[]) => Database.use(db => {
          using reads = spyOn(db, "select")
          const runs = SubagentRuntime.listManagedRuns(parentID, new Set(ids))
          return { reads: reads.mock.calls.length, runs: new Map(runs.map(run => [run.sessionID, run])) }
        })
        const single = read(success.childID)
        const batch = read(success.childID, failed.childID)
        expect(single.reads).toBeGreaterThan(0)
        expect(batch.reads).toBe(single.reads)
        expect(batch.runs.get(success.childID)).toMatchObject({
          status: "completed", finalMessageID: success.finalID, handoff: "Recorded evidence.",
        })
        expect(batch.runs.get(failed.childID)).toMatchObject({
          status: "error", finalMessageID: failed.finalID, error: providerDetail,
        })
        const { info } = await MessageStore.get({ sessionID: failed.childID, messageID: failed.inputID })
        if (info.role !== "user") throw new Error("Expected a delegated input")
        const retry = await childReply(info, "Rechecked evidence.")
        expect(SubagentRuntime.getManagedRun(parentID, failed.childID)).toMatchObject({
          status: "completed", finalMessageID: retry.info.id, handoff: "Rechecked evidence.",
        })
      },
    })
  })

  test("lets a standalone Work child execute conversation-owned file and process evidence", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await Session.create({ kind: "assistant", title: "parent Work session" })
        respondToChild(async (input) => {
          const executionAuthority = await resolveSessionExecutionAuthority({
            sessionID: input.sessionID,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          })
          const toolContext: Tool.Context = {
            sessionID: input.sessionID,
            messageID: input.id,
            callID: "call_child_execution",
            agent: "work",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority,
            executionSurface: Tool.executionSurface(["write", "read", "bash"], []),
            metadata() {},
          }
          const evidencePath = path.join(tmp.path, "delegated-work-evidence.txt")
          await WriteTool.init().then((current) =>
            current.execute({ filePath: evidencePath, content: "delegated-conversation-evidence\n" }, toolContext),
          )
          const read = await ReadTool.init().then((current) => current.execute({ filePath: evidencePath }, toolContext))
          const bash = await BashTool.init().then((current) =>
            current.execute(
              {
                command: `${JSON.stringify(process.execPath)} --version`,
                description: "Report delegated runtime version",
              },
              toolContext,
            ),
          )
          return childReply(
            input,
            JSON.stringify({
              persisted: read.output.includes("delegated-conversation-evidence"),
              exit: bash.metadata.exit,
            }),
          )
        })

        const tool = await DelegateAgentTool.init()
        const result = await tool.execute(
          { instruction: "Independently validate the presentation and report visual findings." },
          context({ parentID: parent.id, agent: "work" }),
        )

        const child = (await Session.children(parent.id))[0]!
        expect({
          child: { kind: child.kind, parentID: child.parentID },
          evidence: await fs.readFile(path.join(tmp.path, "delegated-work-evidence.txt"), "utf8"),
          status: SessionStatus.get(child.id),
        }).toEqual({
          child: { kind: "assistant", parentID: parent.id },
          evidence: "delegated-conversation-evidence\n",
          status: {
            type: "terminal",
            reason: "completed",
            final_message_id: JSON.parse(result.output).final_message_id,
          },
        })
      },
    })
  })

  test("creates one visible standalone child using the exact parent identity and model", async () => {
    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const parent = await Session.create({
          kind: "assistant",
          title: "parent coding session",
          permission: [{ permission: "bash", pattern: "*", action: "allow" }],
        })
        respondToChild(async (input) =>
          childReply(input, "Confirmed the boundary and reviewed the relevant files."),
        )

        const tool = await DelegateAgentTool.init()
        const result = await tool.execute(
          { instruction: "Inspect the local delegation boundary and return evidence." },
          context({ parentID: parent.id }),
        )

        const children = await Session.children(parent.id)
        expect(children).toHaveLength(1)
        const child = children[0]!
        expect(child).toMatchObject({
          kind: "assistant",
          parentID: parent.id,
          directory: parent.directory,
          metadata: {
            delegation: {
              kind: "session-local",
              parentAgent: "coding",
              parentMessageID: "msg_parent",
              parentToolCallID: "call_delegate",
            },
          },
        })
        const history = await Session.messages({ sessionID: child.id })
        const captured = history.find((row) => row.info.role === "user")!
        expect(captured.info).toMatchObject({
          sessionID: child.id,
          agent: "coding",
          author: "coding",
          model: { providerID: "test", modelID: "exact-parent-model" },
        })
        const prompt = captured.parts.find((part) => part.type === "text")
        expect(prompt?.text).toContain("Inspect the local delegation boundary and return evidence.")
        expect(CapabilityRules.evaluate("bash", "*", child.permission).action).toBe("allow")
        const final = history.find((row) => row.info.role === "assistant")!
        expect(final.info).toMatchObject({ parentID: captured.info.id })
        expect(SessionStatus.get(child.id)).toEqual({
          type: "terminal",
          reason: "completed",
          final_message_id: final.info.id,
        })
        expect(JSON.parse(result.output)).toEqual({
          kind: "terminal_success",
          session_id: child.id,
          final_message_id: final.info.id,
          handoff: "Confirmed the boundary and reviewed the relevant files.",
        })
      },
    })
  })
})
