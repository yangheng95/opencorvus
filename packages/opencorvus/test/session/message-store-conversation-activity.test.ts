import { afterEach, expect, test } from "bun:test"
import { Bus } from "@/bus"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { Message } from "@/session/message"
import { MessageStore } from "@/session/message-store"
import { MessageTable, PartTable } from "@/session/session.sql"
import { Database } from "@/storage/db"
import { requireTimelineEntityOrderKey } from "@/timeline/order"
import { projectConversationAgentView } from "@/conversation/view"
import { projectPersistedSessionMessage } from "@/orchestrator/protocol/message-bridge"
import { listConversationAgentSessionsForSessionTree } from "@/orchestrator/task-event"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"
import { CONVERSATION_AGENT_ACTIVITY_LIMIT, type ConversationAgentActivityItem } from "@opencorvus-ai/transport-protocol"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

async function createOccurrence(input: {
  sessionID: string
  texts: string[]
}): Promise<{ inputMessageID: string; assistantMessageID: string }> {
  const user = await Session.updateMessage({
    id: Identifier.ascending("message"),
    sessionID: input.sessionID,
    role: "user",
    author: "orchestrator",
    agent: "researcher",
    model: { providerID: "test", modelID: "activity" },
    time: { created: Date.now() },
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    sessionID: input.sessionID,
    messageID: user.id,
    type: "text",
    text: `Read and report this occurrence: ${user.id}`,
  })
  const assistant = await Session.updateMessage({
    id: Identifier.ascending("message"),
    parentID: user.id,
    sessionID: input.sessionID,
    role: "assistant",
    author: "researcher",
    agent: "researcher",
    path: { cwd: "C:\\activity", root: "C:\\activity" },
    cost: 0,
    tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    modelID: "activity",
    providerID: "test",
    time: { created: Date.now() },
  })
  for (let index = 0; index < input.texts.length; index += 1) {
    const partID = Identifier.ascending("part")
    await Session.updatePart({
      id: partID,
      sessionID: input.sessionID,
      messageID: assistant.id,
      type: "text",
      text: input.texts[index]!,
    })
  }
  return { inputMessageID: user.id, assistantMessageID: assistant.id }
}

test("long activity keeps the latest execution window and its inclusive rewind position", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Long activity" })
      const { inputMessageID, assistantMessageID } = await createOccurrence({ sessionID, texts: [] })
      const { info } = await MessageStore.get({ sessionID, messageID: assistantMessageID })
      if (info.role !== "assistant") throw new Error("Expected the persisted assistant")
      const { id, sessionID: owner, orderKey, ...assistant } = info
      const messages = Array.from({ length: 512 }, (_, index) => {
        const created = info.time.created + Math.max(1, index)
        return {
          id: Identifier.ascending("message"),
          session_id: sessionID,
          time_created: created,
          time_updated: created,
          data: { ...assistant, time: { created } },
        }
      })
      const parts = messages.map((message, index) => ({
        id: Identifier.ascending("part"),
        message_id: message.id,
        time_created: message.time_created,
        time_updated: message.time_created,
        data: { type: "text" as const, text: `Step ${index}` },
      }))
      Database.immediateTransaction(db => {
        db.insert(MessageTable).values(messages).run()
        db.insert(PartTable).values(parts).run()
      })
      const timeCreated = messages[0]!.time_created
      const [first, second] = messages.slice(0, 2).map(row => row.id).sort()
      const exact = await Array.fromAsync(MessageStore.stream(sessionID, { id: first!, timeCreated }))
      const atTime = await Array.fromAsync(MessageStore.stream(sessionID, timeCreated))
      expect(exact.map(row => row.info.id)).toEqual([first, assistantMessageID, inputMessageID])
      expect(atTime.map(row => row.info.id)).toEqual([second, first, assistantMessageID, inputMessageID])
      const read = async (beforeOrAt?: number) => {
        const activity = await MessageStore.latestConversationAgentActivityByExecution({
          executions: [{ sessionID, inputMessageID }], beforeOrAt,
        })
        return activity.get(inputMessageID)?.map(item => item.id)
      }
      expect(await read()).toEqual(parts.slice(-CONVERSATION_AGENT_ACTIVITY_LIMIT).map(part => part.id))
      const end = 129
      expect(await read(parts[end - 1]!.time_created)).toEqual(
        parts.slice(end - CONVERSATION_AGENT_ACTIVITY_LIMIT, end).map(part => part.id),
      )

      const occurrences = [{ sessionID, inputMessageID }]
      const replies: string[] = []
      for (let index = 1; index < 64; index++) {
        const next = await createOccurrence({ sessionID, texts: [`Follow-up ${index}`] })
        occurrences.push({ sessionID, inputMessageID: next.inputMessageID })
        replies.push(next.assistantMessageID)
      }
      const all = await MessageStore.latestConversationAgentActivityByExecution({
        executions: [{ sessionID }, ...occurrences],
      })
      expect(all.get(inputMessageID)?.map(item => item.id)).toEqual(
        parts.slice(-CONVERSATION_AGENT_ACTIVITY_LIMIT).map(part => part.id),
      )
      expect(occurrences.slice(1).map(turn => all.get(turn.inputMessageID)?.map(item => item.messageID))).toEqual(
        replies.map(id => [id]),
      )
      expect(all.get(`precommit:${sessionID}`)?.map(item => item.messageID)).toEqual(
        replies.slice(-CONVERSATION_AGENT_ACTIVITY_LIMIT),
      )
    },
  })
}, 120_000)

test.each(["text", "tool"])("same-time activity resumes across a %s cursor after a blank Part", async kind => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { id: sessionID } = await Session.create({ kind: "assistant", title: "Activity boundary" })
      const { inputMessageID, assistantMessageID } = await createOccurrence({ sessionID, texts: [] })
      // SQLite places the private-use character before supplementary characters.
      const ids = [
        "prt_A",
        "prt_\uE000",
        ...Array.from({ length: CONVERSATION_AGENT_ACTIVITY_LIMIT - 1 }, (_, i) => "prt_" + String.fromCodePoint(0x10000 + i)),
      ]
      let stamp = Date.now()
      const toolID = kind === "tool" ? ids[1] : undefined
      if (toolID) {
        const tool = await Session.updatePart({
          id: toolID, messageID: assistantMessageID, sessionID, type: "tool",
          tool: "read_agent_message", callID: "activity-boundary",
          state: { status: "running", input: {}, time: { start: stamp } },
        })
        stamp = requireTimelineEntityOrderKey(tool.orderKey, "part", toolID).timeCreated
      }
      Database.immediateTransaction(db => {
        db.insert(PartTable).values(ids.filter(id => id !== toolID).map(id => ({
          id,
          message_id: assistantMessageID,
          time_created: stamp,
          time_updated: stamp,
          data: { type: "text" as const, text: id === ids.at(-1) ? " " : id },
        }))).run()
      })
      const compact = await MessageStore.latestConversationAgentActivityByExecution({
        executions: [{ sessionID, inputMessageID }],
      })
      expect(compact.get(inputMessageID)?.map(item => item.id)).toEqual(ids.slice(0, -1))
      const reply = await MessageStore.get({ sessionID, messageID: assistantMessageID })
      expect(reply.parts.map(part => part.id)).toEqual(ids)
      const messages = await Session.messages({ sessionID })
      expect(messages.find(m => m.info.id === assistantMessageID)?.parts.map(part => part.id)).toEqual(ids)
    },
  })
})

test("projects the original handoff as input context and assistant output as occurrence activity", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant", title: "Input and output ownership" })
      const occurrence = await createOccurrence({ sessionID: session.id, texts: ["Confirmed price and delivery."] })
      const input = await MessageStore.get({ sessionID: session.id, messageID: occurrence.inputMessageID })
      const reply = await MessageStore.get({ sessionID: session.id, messageID: occurrence.assistantMessageID })
      const transcript = [input, reply].map(projectPersistedSessionMessage)
      const ledger = listConversationAgentSessionsForSessionTree({
        sessionID: session.id,
        projectID: Instance.project.id,
      })
      const view = projectConversationAgentView(transcript, [], ledger)
      expect(transcript[0]?.parts).toMatchObject([
        { type: "text", text: `Read and report this occurrence: ${input.info.id}` },
      ])
      expect(view.sessions).toMatchObject([{
        inputMessageID: input.info.id,
        inputPreview: {
          text: `Read and report this occurrence: ${input.info.id}`,
          messageID: input.info.id,
          source: "user_message",
        },
        activity: [{ id: reply.parts[0]!.id, messageID: reply.info.id, type: "text", text: "Confirmed price and delivery." }],
      }])
      expect(view.messages.map(({ messageID }) => messageID)).toEqual([input.info.id, reply.info.id])
      const compact = await MessageStore.latestConversationAgentActivityByExecution({
        executions: [{ sessionID: session.id, inputMessageID: input.info.id }],
      })
      expect(compact.get(input.info.id)).toEqual(view.sessions[0]!.activity)
    },
  })
})

test("hydrates bounded activity for parallel Sessions and repeated execution occurrences", async () => {
  await using project = await memoryProject()
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const reused = await Session.create({ kind: "assistant", title: "Reused worker" })
      const parallel = await Session.create({ kind: "assistant", title: "Parallel worker" })
      const firstInputMessageID = (
        await createOccurrence({
          sessionID: reused.id,
          texts: Array.from({ length: 30 }, (_, index) => (index < 25 ? `first-${index}` : "")),
        })
      ).inputMessageID
      const secondInputMessageID = (
        await createOccurrence({
          sessionID: reused.id,
          texts: ["second-0", "second-1"],
        })
      ).inputMessageID
      const parallelInputMessageID = (
        await createOccurrence({
          sessionID: parallel.id,
          texts: ["parallel-0"],
        })
      ).inputMessageID

      const activity = await MessageStore.latestConversationAgentActivityByExecution({
        executions: [
          { sessionID: reused.id, inputMessageID: firstInputMessageID },
          { sessionID: reused.id, inputMessageID: secondInputMessageID },
          { sessionID: parallel.id, inputMessageID: parallelInputMessageID },
        ],
      })

      expect(activity.get(firstInputMessageID)?.map((item) => (item.type === "text" ? item.text : item.type))).toEqual(
        Array.from({ length: 24 }, (_, index) => `first-${index + 1}`),
      )
      expect(activity.get(secondInputMessageID)?.map((item) => (item.type === "text" ? item.text : item.type))).toEqual(
        ["second-0", "second-1"],
      )
      expect(
        activity.get(parallelInputMessageID)?.map((item) => (item.type === "text" ? item.text : item.type)),
      ).toEqual(["parallel-0"])

      const chunkedExecutions: Array<{ sessionID: string; inputMessageID: string }> = []
      const chunkedOccurrences: Array<Awaited<ReturnType<typeof createOccurrence>>> = []
      for (let index = 0; index < 65; index += 1) {
        const occurrence = await createOccurrence({ sessionID: reused.id, texts: [`chunk-${index}`] })
        chunkedOccurrences.push(occurrence)
        chunkedExecutions.push({
          sessionID: reused.id,
          inputMessageID: occurrence.inputMessageID,
        })
      }
      const chunkedActivity = await MessageStore.latestConversationAgentActivityByExecution({
        executions: chunkedExecutions,
      })
      expect(chunkedActivity.size).toBe(65)
      expect(chunkedActivity.get(chunkedExecutions[0]!.inputMessageID)).toMatchObject([{ text: "chunk-0" }])
      expect(chunkedActivity.get(chunkedExecutions[64]!.inputMessageID)).toMatchObject([{ text: "chunk-64" }])

      const ledger = listConversationAgentSessionsForSessionTree({ sessionID: reused.id, projectID: Instance.project.id })
      const transcript = (await MessageStore.pageAcrossSessions({ sessionIDs: [reused.id], limit: 128 })).messages
        .map(projectPersistedSessionMessage)
      // Count reads on the same ordered history to measure work independently of host scheduling.
      const projectWindow = (turns: number) => {
        let reads = 0
        const window = transcript.slice(-2 * turns).map(({ info, parts }) => ({
          get info() {
            reads++
            return info
          },
          parts,
        }))
        const view = projectConversationAgentView(window, [], ledger)
        expect(view.sessions.map((row) => row.messageIDs)).toEqual(
          chunkedOccurrences.slice(-turns).map((row) => [row.inputMessageID, row.assistantMessageID]),
        )
        return reads
      }
      const half = projectWindow(32)
      const full = projectWindow(64)
      // Doubling an ordered window must stay below the fourfold cost of repeated full scans.
      expect(full).toBeLessThanOrEqual(3 * half)

      const removable = chunkedOccurrences[0]!
      let unsubscribe: () => void = () => undefined
      const removedEvent = new Promise<unknown>((resolve) => {
        unsubscribe = Bus.subscribe(Message.Event.Removed, (event) => {
          if (event.properties.messageID !== removable.assistantMessageID) return
          resolve(event.properties)
        })
      })
      try {
        await Session.removeMessage({ sessionID: reused.id, messageID: removable.assistantMessageID })
        await expect(removedEvent).resolves.toMatchObject({
          sessionID: reused.id,
          messageID: removable.assistantMessageID,
          info: { id: removable.assistantMessageID, sessionID: reused.id, role: "assistant" },
        })
      } finally {
        unsubscribe()
      }
    },
  })
}, 60_000)

for (const mode of ["completed", "mixed"] as const)
  test(`compact activity retains canonical ${mode} Tools across assistant steps and executions`, async () => {
    await using project = await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const reused = await Session.create({ kind: "assistant", title: "Canonical Tool activity" })
        const parallel = await Session.create({ kind: "assistant", title: "Parallel canonical Tool activity" })
        const first = await createOccurrence({ sessionID: reused.id, texts: [] })
        const nextAssistant = await Session.updateMessage({
          id: Identifier.ascending("message"),
          parentID: first.inputMessageID,
          sessionID: reused.id,
          role: "assistant",
          author: "researcher",
          agent: "researcher",
          path: { cwd: project.path, root: project.path },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          modelID: "activity",
          providerID: "test",
          time: { created: Date.now() },
        })
        const second = await createOccurrence({ sessionID: reused.id, texts: [] })
        const other = await createOccurrence({ sessionID: parallel.id, texts: [] })
        const targets = [
          {
            sessionID: reused.id,
            messageID: first.assistantMessageID,
            inputMessageID: first.inputMessageID,
            value: "first-step",
          },
          {
            sessionID: reused.id,
            messageID: nextAssistant.id,
            inputMessageID: first.inputMessageID,
            value: "second-step",
          },
          {
            sessionID: reused.id,
            messageID: second.assistantMessageID,
            inputMessageID: second.inputMessageID,
            value: "reused-input",
          },
          {
            sessionID: parallel.id,
            messageID: other.assistantMessageID,
            inputMessageID: other.inputMessageID,
            value: "parallel-input",
          },
          ...(mode === "mixed"
            ? [
                {
                  sessionID: reused.id,
                  messageID: nextAssistant.id,
                  inputMessageID: first.inputMessageID,
                  value: "error-step",
                },
                {
                  sessionID: parallel.id,
                  messageID: other.assistantMessageID,
                  inputMessageID: other.inputMessageID,
                  value: "parallel-progress",
                },
              ]
            : []),
        ]
        const partIDs: string[] = []
        for (const target of targets) {
          const start = Date.now()
          const base = {
            id: Identifier.ascending("part"),
            sessionID: target.sessionID,
            messageID: target.messageID,
            type: "tool" as const,
            tool: "read_agent_message",
            callID: `owned-${target.value}`,
          }
          await Session.updatePart({
            ...base,
            state: {
              status: "pending",
              input: { value: target.value },
              raw: JSON.stringify({ value: target.value }),
              time: { start },
            },
          })
          const running = await Session.updatePart({
            ...base,
            state: {
              status: "running",
              input: { value: target.value },
              title: `Reading ${target.value}`,
              metadata: { progress: target.value },
              time: { start },
            },
          })
          const terminal =
            target.value === "parallel-progress"
              ? running
              : await Session.updatePart({
                  ...base,
                  state:
                    target.value === "error-step"
                      ? {
                          status: "error",
                          input: { value: target.value },
                          failure: {
                            kind: "tool",
                            name: "OwnedReadFailure",
                            message: "Actual owned read failure",
                            originSite: "message-store-conversation-activity fixture",
                            classification: "tool-execution",
                          },
                          time: { start, end: start + 1 },
                        }
                      : {
                          status: "completed",
                          input: { value: target.value },
                          title: `Read ${target.value}`,
                          output: `Actual ${target.value}`,
                          metadata: { accepted: target.value },
                          time: { start, end: start + 1 },
                        },
                })
          partIDs.push(terminal.id)
        }
        const executions = [first, second, other].map((entry, index) => ({
          sessionID: index === 2 ? parallel.id : reused.id,
          inputMessageID: entry.inputMessageID,
        }))
        const compact = await MessageStore.latestConversationAgentActivityByExecution({ executions })
        const full = await Promise.all(targets.map((target) => MessageStore.parts(target.messageID)))
        const expected = targets.map((target, index): ConversationAgentActivityItem => {
          const parts = full[index]!.filter(part => part.id === partIDs[index])
          expect(parts).toEqual([expect.objectContaining({
            id: partIDs[index], messageID: target.messageID, type: "tool", orderKey: expect.any(String),
          })])
          const tool = parts[0]
          if (tool?.type !== "tool" || !tool.orderKey) throw new Error("Expected a persisted Tool with its order key")
          return {
            id: tool.id,
            messageID: tool.messageID,
            orderKey: tool.orderKey,
            type: "tool",
            tool: tool.tool,
            callID: tool.callID,
            state: tool.state,
          }
        })
        for (const execution of executions)
          expect(compact.get(execution.inputMessageID)).toEqual(
            expected.filter((_, i) => targets[i]!.inputMessageID === execution.inputMessageID),
          )
        const precommit = await MessageStore.latestConversationAgentActivityByExecution({
          executions: [{ sessionID: reused.id }, { sessionID: parallel.id }],
        })
        for (const sessionID of [reused.id, parallel.id])
          expect(precommit.get(`precommit:${sessionID}`)).toEqual(
            expected.filter((_, i) => targets[i]!.sessionID === sessionID),
          )
      },
    })
  }, 60_000)
