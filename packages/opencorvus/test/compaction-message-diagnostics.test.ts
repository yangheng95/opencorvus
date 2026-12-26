import { ProviderPacket } from "./fixture/provider-packet"
import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { resolveSessionActivityStatus } from "@/session/lifecycle"
import { SessionStatus } from "@/session/status"
import { SessionCompaction } from "@/session/compaction"
import { Message } from "@/session/message"
import { Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Database } from "@/storage/db"
import { Config } from "@/config/config"
import { SessionLoop } from "@/session/loop"
import { SessionMemory } from "@/memory/session-memory"
import { SessionControl } from "@/session/control"
import { installDefaultControlPlaneToolLoaders } from "@/tool/control-plane-tool-composition"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(resetMemoryDatabase)

function failedInfo(sessionID = "ses_diagnostic", parentID = "msg_input"): Message.Assistant {
  const id = Identifier.ascending("message")
  const now = Date.now()
  const failureOccurrence = { session_id: sessionID, assistant_message_id: id, error_name: "APIError" }
  return {
    id,
    sessionID,
    parentID,
    acceptedInputMessageIDs: [parentID],
    role: "assistant",
    author: "chat",
    agent: "chat",
    modelID: "diagnostics",
    providerID: "local",
    path: { cwd: "/tmp/diagnostics", root: "/tmp/diagnostics" },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    finish: "error",
    error: {
      name: "APIError",
      data: {
        message: "Provider failed while streaming diagnostics",
        statusCode: 502,
        isRetryable: false,
        responseBody: JSON.stringify({
          prefix: "前缀😀".repeat(8_000),
          trace: "TRACE-MIDDLE-731",
          next_offset: 81371,
          suffix: "证据🦉".repeat(9_000),
          authorization: "Bearer sk-secret-diagnostic-token",
        }),
      },
    },
    failureOccurrence,
    convergenceFailure: {
      failure_occurrence: failureOccurrence,
      unconverged_part_ids: ["prt_unpersisted_731"],
      write_errors: [{ part_id: "prt_unpersisted_731", message: "Original Part commit failed at WRITE-731" }],
      inspection_error: "Inspection failed at INSPECT-731",
    },
    observationFailures: [{ phase: "snapshot_patch", message: "Patch observation failed at PATCH-731" }],
    time: { created: now, completed: now + 500 },
  }
}

test("long error-only diagnostics project compact large-text preview under tight budget and inline full diagnostics when within budget", () => {
  const info = failedInfo()
  const compactProjected = SessionCompaction.TestHooks.createCompactionTranscript([{ info, parts: [] }]).render({
    system: [],
    promptText: "Summarize the diagnostics.",
    maxTokens: 2_000,
  })
  const compactText = (compactProjected.messages[0]!.content as Array<{ type: string; text: string }>)[0]!.text
  const encoded = compactText.match(/<assistant-diagnostics>([\s\S]*?)<\/assistant-diagnostics>/)?.[1]
  const value = JSON.parse(
    encoded!.replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"),
  )
  expect(value).toMatchObject({
    kind: "compaction_large_text",
  })
  expect(value.chars).toBeGreaterThan(65_000)

  const fullProjected = SessionCompaction.TestHooks.createCompactionTranscript([{ info, parts: [] }]).render({
    system: [],
    promptText: "Summarize the diagnostics.",
    maxTokens: 200_000,
  })
  const fullText = (fullProjected.messages[0]!.content as Array<{ type: string; text: string }>)[0]!.text
  const fullEncoded = fullText.match(/<assistant-diagnostics>([\s\S]*?)<\/assistant-diagnostics>/)?.[1]
  const fullDecoded = fullEncoded!
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&")
  expect(fullDecoded).toContain("TRACE-MIDDLE-731")
  expect(fullDecoded).toContain("81371")
  expect(fullDecoded).toContain("<redacted>")
})

test("a failed Message remains a valid attributed record after atomic history copying", async () => {
  await using project = await memoryProject("diagnostic-copy-contract")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const source = await Session.create({ kind: "assistant", title: "Failed source" })
      const input = await Session.updateMessage({
        id: Identifier.ascending("message"),
        sessionID: source.id,
        role: "user",
        author: "user",
        agent: "chat",
        model: { providerID: "local", modelID: "diagnostics" },
        time: { created: Date.now() },
      })
      const info = failedInfo(source.id, input.id)
      await Session.persistMessage({ info, parts: [] })
      const copy = await Session.fork({ sessionID: source.id, purpose: "side-chat" })
      const copied = (await Session.messages({ sessionID: copy.id })).find((m) => m.info.role === "assistant")!
      expect(Message.Info.parse(copied.info)).toMatchObject({
        id: copied.info.id,
        sessionID: copy.id,
        role: "assistant",
        failureOccurrence: { session_id: copy.id, assistant_message_id: copied.info.id, error_name: "APIError" },
        convergenceFailure: {
          failure_occurrence: { session_id: copy.id, assistant_message_id: copied.info.id, error_name: "APIError" },
          unconverged_part_ids: ["prt_unpersisted_731"],
          write_errors: [{ part_id: "prt_unpersisted_731", message: "Original Part commit failed at WRITE-731" }],
        },
      })
      expect(await MessageStore.get({ sessionID: source.id, messageID: info.id })).toMatchObject({ info })
    },
  })
})

test("single-step streamed compaction receives inline Message diagnostics across repeated checkpoints and copied history", async () => {
  const target = { providerID: "diagnostic-stream-local", modelID: "diagnostics" }
  const observed: string[] = []
  const trace = "trace=TRACE-MIDDLE-731; source cursor=81371"
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = ProviderPacket.parse(await request.json())
      expect({ model: body.model, stream: body.stream, tools: body.tools ?? [], messages: body.messages }).toEqual({
        model: target.modelID, stream: true, tools: [], messages: expect.arrayContaining([expect.objectContaining({ role: "user" })]),
      })
      const text = body.messages
        .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
        .join("\n")
      const index = observed.push(text)
      const chunk = (delta: unknown, finish: string | null) =>
        `data: ${JSON.stringify({
          id: `diagnostics-${index}`,
          object: "chat.completion.chunk",
          created: 1,
          model: target.modelID,
          choices: [{ index: 0, delta, finish_reason: finish }],
        })}\n\n`
      const summary = index === 1
        ? `The provider failed during validation. The original diagnostic is ${trace}. Complete the outstanding verification before reporting success. Deployment remains denied.`
        : `APIError ${trace}. Validation pending. Deployment denied.`
      const response = chunk({ role: "assistant", content: summary }, null) + chunk({}, "stop")
      return new Response(response + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } })
    },
  })
  installDefaultControlPlaneToolLoaders()
  try {
    await using project = await memoryProject("diagnostic-wire")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          model: `${target.providerID}/${target.modelID}`,
          small_model: `${target.providerID}/${target.modelID}`,
          enabled_providers: [target.providerID],
          compaction: { tail_turns: 0, max_context_tokens: 256_000 },
          provider: {
            [target.providerID]: {
              name: "Isolated diagnostic evidence",
              npm: "@ai-sdk/openai-compatible",
              api: `http://127.0.0.1:${server.port}/v1`,
              models: {
                [target.modelID]: {
                  name: "Diagnostics",
                  tool_call: true,
                  modalities: { input: ["text"], output: ["text"] },
                  limit: { context: 1_000_000, output: 16_000 },
                },
              },
            },
          },
        })
        let session = await Session.create({ kind: "assistant", title: "Large diagnostics" })
        const user = async (text: string) => {
          const info = await Session.updateMessage({
            id: Identifier.ascending("message"),
            sessionID: session.id,
            role: "user",
            author: "user",
            agent: "chat",
            model: target,
            time: { created: Date.now() },
          })
          if (info.role !== "user") throw new Error("Expected input")
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: info.id,
            type: "text",
            text,
          })
          return info
        }
        const input = await user("Preserve exact failure trace and unfinished work. Deployment is denied.")
        const failed = failedInfo(session.id, input.id)
        await Session.persistMessage({ info: failed, parts: [] })
        let source = input
        let latestFailureID = failed.id
        for (let round = 1; round <= 4; round++) {
          if (round === 3) session = await Session.fork({ sessionID: session.id, purpose: "side-chat" })
          if (round === 4) {
            const late = failedInfo(session.id, source.id)
            await Session.persistMessage({ info: late, parts: [] })
            latestFailureID = late.id
          } else source = await user(`Retain the diagnostic evidence. Round ${round}.`)
          Database.close()
          // A manual summary can reuse an input whose reply has already settled.
          SessionStatus.beginExecutionOccurrence(session.id, source.id)
          await SessionStatus.set(session.id, { type: "idle" }, { inputMessageID: source.id })
          const control = await SessionCompaction.create({ sessionID: session.id, source, auto: false, model: target })
          const lifecycle: Array<{ input: string; status: string; activity: string }> = []
          const unsubscribe = Bus.subscribe(SessionStatus.Event.Status, ({ properties }) => {
            if (properties.sessionID !== session.id) return
            lifecycle.push({
              input: properties.inputMessageID,
              status: properties.status.type,
              activity: resolveSessionActivityStatus(session.id),
            })
          })
          const summary = await SessionLoop.loop({
            sessionID: session.id,
            result_mode: "summary",
            summary_source_message_id: source.id,
            summary_control_id: control.id,
          }).finally(unsubscribe)
          expect(lifecycle).toEqual([
            { input: source.id, status: "streaming", activity: "active" },
            { input: source.id, status: "idle", activity: "idle" },
          ])
          expect(summary.info).toMatchObject({ role: "assistant", author: "compaction", summary: true, finish: "stop" })
          expect(SessionControl.get(control.id)).toMatchObject({
            status: "consumed",
            payload: { result_summary_message_id: summary.info.id },
          })
          const content = SessionMemory.continuationText(summary.parts)
          expect(await SessionMemory.read(session.id)).toMatchObject({ sourceMessageID: summary.info.id, content })
          expect(content).toContain(trace)
          expect(observed).toHaveLength(round)
        }
        expect(observed[0]).toContain(failed.id)
        expect(observed[1]).toContain(trace)
        expect(observed[2]).toContain("<assistant-diagnostics>")
        expect(observed[3]).toContain(latestFailureID)
        expect(observed[3]).toContain("Inspection failed at INSPECT-731")
      },
    })
  } finally {
    await Instance.disposeAll()
    await server.stop(true)
  }
})
