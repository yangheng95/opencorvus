import { expect, test } from "bun:test"
import { projectConversationView } from "../src/conversation/view"
import { projectConversationTransportMessage } from "../src/conversation/transport"
import type { Message } from "../src/session/message"

test.each([null, false, 0, {}, { amount: 17.65, marker: { currency: null, empty: {} } }])(
  "canonical structured-only messages retain their identity and result in server contracts: %j",
  (structured) => {
    const message = {
      info: {
        id: "msg_structured", sessionID: "ses_structured", parentID: "msg_input",
        role: "assistant", author: "chat", agentID: "chat", sessionAgentID: "chat",
        channel: "main", originSource: "agent", time: { created: 1000, completed: 1100 }, structured,
      },
      parts: [],
    }
    const view = projectConversationView({ transcript: [message] })
    expect(view.messages).toEqual([expect.objectContaining({
      messageID: "msg_structured", inputMessageID: "msg_input", sessionID: "ses_structured",
      sessionAgentID: "chat", agentID: "chat", time: 1000,
    })])
    expect(view.sessions).toEqual([expect.objectContaining({
      sessionID: "ses_structured", messageIDs: ["msg_structured"], lastDisplayMessageID: "msg_structured",
    })])
    expect(projectConversationTransportMessage(message as Message.VisibleWithParts)).toEqual(message)
  },
)
