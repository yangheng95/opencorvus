import { expect, test } from "bun:test"
import type { CardNode } from "../src/store/card-tree"
import { collectCardAnswerText, collectCardText } from "../src/utils/card-tree"

function makeUserCard(parts: CardNode["parts"]): CardNode {
  return {
    id: "card_user_1",
    kind: "message",
    role: "user",
    title: "User",
    status: "completed",
    messageID: "msg_user_1",
    parts,
    childIDs: [],
  } as CardNode
}

test("collectCardAnswerText and collectCardText return only authored user prose when system runtime context is attached", () => {
  const node = makeUserCard([
    {
      id: "prt_user_text",
      sessionID: "ses_1",
      messageID: "msg_user_1",
      type: "text",
      text: "List the 2 modified filenames.",
    },
    {
      id: "prt_sys_memory",
      sessionID: "ses_1",
      messageID: "msg_user_1",
      type: "text",
      kind: "context",
      source: "system",
      text: "<project_memory_update>\nProject MEMORY.MD changed.\n</project_memory_update>",
    },
  ])
  expect(collectCardAnswerText(node)).toBe("List the 2 modified filenames.")
  expect(collectCardText(node)).toBe("List the 2 modified filenames.")
})

test("collectCardAnswerText joins multiple authored prose parts cleanly", () => {
  const node = makeUserCard([
    {
      id: "prt_1",
      sessionID: "ses_1",
      messageID: "msg_user_1",
      type: "text",
      text: "First paragraph.",
    },
    {
      id: "prt_2",
      sessionID: "ses_1",
      messageID: "msg_user_1",
      type: "text",
      text: "Second paragraph.",
    },
  ])
  expect(collectCardAnswerText(node)).toBe("First paragraph.\n\nSecond paragraph.")
})
