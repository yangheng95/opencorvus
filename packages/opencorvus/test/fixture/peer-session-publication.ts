import { Identifier } from "@/id/id"
import { ensureTaskMessageProtocolBridge } from "@/orchestrator/protocol/message-bridge"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { Database } from "@/storage/db"
import { Bus } from "@/bus"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { settleEstablishedTaskIdle } from "./engine-task"
import { EngineProtocol } from "@/engine/protocol"
import { Event } from "@/engine/model"

const [root, dbPath, directory, sessionID, messageID, operation] = process.argv.slice(2)
if (!root || root !== process.env.OPENCORVUS_TEST_PROCESS_ROOT || Database.Path() !== dbPath ||
    !directory || !sessionID || !messageID) throw new Error("An isolated Session stream database is required")
try {
  await Instance.provide({
    directory,
    fn: async () => {
      ensureTaskMessageProtocolBridge()
      const session = await Session.get(sessionID)
      if (session.projectID !== Instance.project.id) throw new Error("Unexpected Session owner")
      if (operation === "enqueue") {
        SessionInbox.enqueue({ sessionID, requestID: messageID, parts: [{ type: "text", text: "First request" }] })
      } else if (operation === "reorder") {
        const first = SessionInbox.view(sessionID).nextTurn.find((entry) => entry.requestID === messageID)
        if (!first) throw new Error("Missing first request")
        SessionInbox.edit({ sessionID, itemID: first.id, text: "Revised request" })
        const second = SessionInbox.enqueue({ sessionID, parts: [{ type: "text", text: "Urgent request" }] })
        SessionInbox.move({ sessionID, itemID: second.item.id, toIndex: 0 })
      } else if (operation === "clear") {
        SessionInbox.clear({ sessionID })
      } else if (operation === "send") {
        await Session.persistMessage({
          info: {
            id: messageID, sessionID, role: "user", author: "user", agent: "work",
            model: { providerID: "test", modelID: "peer" }, time: { created: Date.now() }, pendingDelivery: true,
          },
          parts: [{
            id: Identifier.ascending("part"), sessionID, messageID, type: "text",
            text: "Please verify the transfer.", kind: "user_content", source: "user",
          }],
        })
      } else if (operation === "accept") {
        await Session.beginAssistantReply({
          id: Identifier.ascending("message"), sessionID, role: "assistant", author: "work", agent: "work",
          parentID: messageID, acceptedInputMessageIDs: [messageID], modelID: "peer", providerID: "test",
          path: { cwd: directory, root: directory }, cost: 0, time: { created: Date.now() },
          tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
        })
      } else if (operation === "settle") {
        const taskID = taskIDForSession(sessionID)
        if (!taskID) throw new Error("Missing Task for settlement")
        const [settlement] = settleEstablishedTaskIdle(taskID)
        if (!settlement) throw new Error("Missing pending Task ingress")
        await EngineProtocol.emit(Event.TaskSettled, {
          taskID, ...settlement, summary: "Peer completed the transfer",
        }, { taskID, source: "test.peer" })
      } else throw new Error("Expected a Session stream operation")
      const deadline = Date.now() + 10_000
      while (Bus.TestHooks.outbox().length) {
        if (Date.now() > deadline) throw new Error("Peer publication did not settle")
        await Bun.sleep(10)
      }
    },
  })
} finally {
  await Instance.disposeAll()
  Database.close()
}
