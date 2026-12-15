import { Identifier } from "@/id/id"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { Message, Session } from "@/session"
import { MessageStore } from "@/session/message-store"
import { sessionLifecycleOrderKey } from "@/session/status"
import { publishSessionStatus } from "@/session/status-publication"
import { SessionInbox } from "@/session/inbox"
import { SessionPromptOwner } from "@/session/prompt/owner"
import { SessionPromptState } from "@/session/prompt/state"
import { SessionWake } from "@/session/wake"
import { SessionHarnessDriver } from "@/session/harness-driver"
import { declareNativeTaskProcessDeployment } from "@/runtime/task-process-deployment"
import { Database } from "@/storage/db"
import { Bus } from "@/bus"
import { ProjectMemory } from "@/memory/project-memory"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { settleEstablishedTaskIdle } from "./engine-task"
import { EngineProtocol } from "@/engine/protocol"
import { Event } from "@/engine/model"

async function drainPublications() {
  const deadline = Date.now() + 10_000
  while (Bus.TestHooks.outbox().length) {
    if (Date.now() > deadline) throw new Error("Peer publication did not settle")
    await Bun.sleep(10)
  }
}

const [root, dbPath, directory, sessionID, messageID, operation, progressPartID] = process.argv.slice(2)
if (!root || root !== process.env.OPENCORVUS_TEST_PROCESS_ROOT || Database.Path() !== dbPath ||
    !directory || !sessionID || !messageID) throw new Error("An isolated Session stream database is required")
try {
  await Instance.provide({
    directory,
    fn: async () => {
      ensureTaskMessageProtocolBridge()
      const session = await Session.get(sessionID)
      const agent = session.kind === "mission" || session.kind === "orchestrator" ? session.kind : "work"
      if (session.projectID !== Instance.project.id) throw new Error("Unexpected Session owner")
      if (operation === "stream-reply" || operation === "retry-reply") {
        declareNativeTaskProcessDeployment()
        const wake = SessionWake.resumePersistedWakeWithReceipt({ directory, sessionID, messageID, retryFailedReply: operation === "retry-reply" })
        await wake.activation
        const reader = Bun.stdin.stream().getReader()
        try {
          const command = await reader.read()
          if (command.done) {
            const outcome = await wake.completion
            if (!outcome.ok) throw new Error(outcome.error)
          } else {
            const stop = await SessionHarnessDriver.open(sessionID).submit({
              type: "interrupt", reason: "Operator stopped the peer request",
            })
            const outcome = await wake.completion
            if (outcome.ok || outcome.cancellation?.requestID !== stop.submissionID) {
              throw new Error("Peer completion must retain the original operator request")
            }
          }
        } finally {
          reader.releaseLock()
          await SessionPromptState.release(sessionID, directory)
        }
      } else if (operation === "memory-notice" || operation === "memory-ack") {
        const notice = { projectID: session.projectID, generation: messageID }
        const applied = Database.immediateTransaction((db) => operation === "memory-notice"
          ? ProjectMemory.setStatusInTransaction(db, {
              ...notice, status: "capacity_reached", message: "The proposal exceeds the project memory limit.",
            })
          : ProjectMemory.acknowledgeNoticeInTransaction(db, notice))
        if (!applied) throw new Error("Expected the peer memory notice to settle")
      } else if (operation === "enqueue") {
        SessionInbox.enqueue({ sessionID, requestID: messageID, parts: [{ type: "text", text: "First request" }] })
      } else if (operation === "reorder") {
        const first = SessionInbox.view(sessionID).nextTurn.find((entry) => entry.requestID === messageID)
        if (!first) throw new Error("Missing first request")
        SessionInbox.edit({
          sessionID, itemID: first.id, expectedText: SessionInbox.literalText(first.parts), text: "Revised request",
        })
        const second = SessionInbox.enqueue({ sessionID, parts: [{ type: "text", text: "Urgent request" }] })
        SessionInbox.move({ sessionID, itemID: second.item.id, toIndex: 0 })
      } else if (operation === "clear") {
        SessionInbox.clear({ sessionID })
      } else if (operation === "send" || operation === "accept" || operation === "progress") {
        if (operation !== "accept") await Session.persistMessage({
          info: {
            id: messageID, sessionID, role: "user", author: "user", agent,
            model: { providerID: "test", modelID: "peer" }, time: { created: Date.now() }, pendingDelivery: true,
          },
          parts: [{
            id: Identifier.ascending("part"), sessionID, messageID, type: "text",
            text: "Please verify the transfer.", kind: "user_content", source: "user",
          }],
        })
        const reply = operation === "send" ? undefined : await Session.beginAssistantReply({
          id: Identifier.ascending("message"), sessionID, role: "assistant", author: agent, agent,
          parentID: messageID, acceptedInputMessageIDs: [messageID], modelID: "peer", providerID: "test",
          path: { cwd: directory, root: directory }, cost: 0, time: { created: Date.now() },
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
        if (operation === "progress") {
          if (!progressPartID || !reply) throw new Error("Expected an accepted reply and a progress part")
          const owner = SessionPromptOwner.acquire({ sessionID, projectID: session.projectID, directory })
          if (!owner.acquired) throw new Error("Expected an independent Prompt owner")
          const advance = Bun.stdin.stream().getReader()
          try {
            const signal = new AbortController().signal
            const part = { id: progressPartID, messageID: reply.id, sessionID, type: "text" as const }
            await drainPublications()
            await Bun.write(Bun.stdout, "ready\n")
            for (const text of ["Transfer review in progress", "Revised total: 11"]) {
              if ((await advance.read()).done) throw new Error("Peer disconnected before progress")
              await Session.updatePartWithSignal(signal, { ...part, text })
            }
            await advance.read()
          } finally {
            advance.releaseLock()
            SessionPromptOwner.release(owner.authority)
          }
        }
      } else if (operation === "retry") {
        const occurrence = { inputMessageID: messageID }
        await publishSessionStatus(session, { type: "retry", attempt: 1, next: Date.now() + 200, message: "Peer retry" }, occurrence)
        await Bus.publish(Session.Event.Error, {
          sessionID, orderKey: sessionLifecycleOrderKey(sessionID),
          error: Message.fromError(new Error("Peer connection reset"), { providerID: "test" }),
        })
        await publishSessionStatus(session, { type: "streaming" }, occurrence)
        await publishSessionStatus(session, { type: "idle" }, occurrence)
      } else if (operation === "tool-step") {
        const [assistant] = SessionPromptOwner.unfinishedAssistantMessageIDs(sessionID)
        if (!assistant) throw new Error("Expected an open step")
        const { info } = await MessageStore.get({ sessionID, messageID: assistant })
        if (info.role !== "assistant") throw new Error("Expected the assistant owner")
        const end = Date.now()
        await Session.updatePart({
          sessionID, messageID: assistant, type: "tool", id: messageID, callID: "call_transfer", tool: "read",
          state: {
            status: "completed", input: { filePath: "shipment.txt" }, output: "11 cartons", title: "Shipment",
            metadata: {}, time: { start: end - 1, end },
          },
        })
        await Session.updateMessage({ ...info, finish: "tool-calls", time: { ...info.time, completed: Date.now() } })
      } else if (operation === "settle") {
        const taskID = taskIDForSession(sessionID)
        if (!taskID) throw new Error("Missing Task for settlement")
        const [settlement] = settleEstablishedTaskIdle(taskID)
        if (!settlement) throw new Error("Missing pending Task ingress")
        await EngineProtocol.emit(Event.TaskSettled, {
          taskID, ...settlement, summary: "Peer completed the transfer",
        }, { taskID, source: "test.peer" })
      } else throw new Error("Expected a Session stream operation")
      await drainPublications()
    },
  })
} finally {
  await Instance.disposeAll()
  Database.close()
}
