import { expect, test } from "bun:test"
import { SessionCompaction } from "@/session/compaction"
import { CompactionRetainedUsers } from "@/session/compaction-retained-users"
import type { Message } from "@/session/message"
import { sliceUtf16 } from "@/util/utf8"

const boundaryText = "A".repeat(239) + "🙂" + "middle".repeat(200) + "🚀" + "Z".repeat(159)

for (const [start, end, expected] of [
  [0, 2, "A"],
  [2, 5, "B"],
  [1, 3, "🙂"],
  [4, 7, "🚀Z"],
] as const) {
  test(`UTF-16 range ${start}:${end} returns its complete source characters`, () => {
    expect(sliceUtf16("A🙂B🚀Z", start, end)).toBe(expected)
  })
}

test("checkpoint excerpts compare the encoded gap with the omission notice and respect the source cap", () => {
  function excerpts(middle: string, size = 10) {
    const head = "a".repeat(size * 0.7)
    const tail = "z".repeat(size * 0.3)
    const text = head + middle + tail
    const prompt = SessionCompaction.buildPrompt({
      context: [], runtime: "", excerptChars: size,
      dispatchAnchor: { id: "msg_root", text },
      coveredRequest: { userMessageID: "msg_latest", lastMessageID: undefined, lastFinish: undefined, excerpt: text },
    })
    const dispatch = prompt.split("<dispatch-anchor-excerpt>\n")[1]!.split("\n</dispatch-anchor-excerpt>")[0]!
    const covered = JSON.parse(prompt.split("<covered-request>")[1]!.split("</covered-request>")[0]!).excerpt
    return { dispatch, covered }
  }

  // Less-than signs have different wire costs in markup and embedded JSON.
  expect(excerpts("<".repeat(10))).toEqual({
    dispatch: "aaaaaaa" + "&lt;".repeat(10) + "zzz",
    covered: "aaaaaaa\n[omitted 10 chars from compaction transcript]\nzzz",
  })
  const dense = "aaaaaaa\n[omitted 20 chars from compaction transcript]\nzzz"
  expect(excerpts("天".repeat(20))).toEqual({ dispatch: dense, covered: dense })
  const full = "aaaaaaa" + "🙂".repeat(20) + "zzz"
  expect(excerpts("🙂".repeat(20))).toEqual({ dispatch: full, covered: full })
  const capped = "a".repeat(2800) + "\n[omitted 1 chars from compaction transcript]\n" + "z".repeat(1200)
  expect(excerpts("7", 4000)).toEqual({ dispatch: capped, covered: capped })
})

function fieldFromTranscript(part: Message.Part, tag: string, role: "user" | "assistant" = "assistant") {
  const history = [
    {
      info: { id: "msg_unicode", role, agent: "work", author: "work", ...(role === "assistant" ? { parentID: "msg_request" } : {}) },
      parts: [part],
    },
  ] as Message.WithParts[]
  const rendered = SessionCompaction.TestHooks.createCompactionTranscript(history).render({
    system: [],
    promptText: "Summarize the actual fields.",
    maxTokens: 5_000,
    expandFields: false,
  })
  const content = rendered.messages[0]!.content
  if (!Array.isArray(content) || content[0]?.type !== "text") throw Error("Expected actual transcript text")
  const matched = content[0].text.match(new RegExp(`<${tag}(?: [^>]*)?>([\\s\\S]*?)</${tag}>`))
  if (!matched) throw Error(`Expected actual ${tag} field`)
  return JSON.parse(
    matched[1]!
      .trim()
      .replaceAll("&quot;", '"')
      .replaceAll("&gt;", ">")
      .replaceAll("&lt;", "<")
      .replaceAll("&amp;", "&"),
  )
}

function toolPart(state: Record<string, unknown>): Message.ToolPart {
  return {
    id: "prt_unicode",
    messageID: "msg_unicode",
    sessionID: "ses_unicode",
    type: "tool",
    tool: "export_inventory",
    callID: "call_unicode",
    state,
  } as Message.ToolPart
}

test("large tool inputs retain complete source characters at both UTF-16 preview boundaries", () => {
  expect(SessionCompaction.TestHooks.compactToolInputProjection({ payload: boundaryText })).toMatchObject({
    payload: {
      kind: "compaction_large_text",
      chars: boundaryText.length,
      head: "A".repeat(239),
      tail: "Z".repeat(159),
    },
  })
})

for (const [label, part, tag, select] of [
  [
    "saved tool output",
    toolPart({
      status: "completed",
      input: {},
      title: "Inventory",
      output: boundaryText,
      metadata: { truncated: true, outputPath: "C:/public-inventory/output-742" },
      time: { start: 1, end: 2 },
    }),
    "output",
    (v: any) => v,
  ],
  [
    "tool metadata",
    toolPart({
      status: "completed",
      input: {},
      title: "Inventory",
      output: "Inventory exported.",
      metadata: { publicDescription: boundaryText },
      time: { start: 1, end: 2 },
    }),
    "metadata",
    (v: any) => v.state.publicDescription,
  ],
  [
    "tool error details",
    toolPart({
      status: "error",
      input: {},
      failure: { name: "ExportError", message: boundaryText },
      time: { start: 1, end: 2 },
    }),
    "error",
    (v: any) => v.message,
  ],
  [
    "user transcript text",
    {
      id: "prt_unicode",
      messageID: "msg_unicode",
      sessionID: "ses_unicode",
      type: "text",
      text: boundaryText,
    } as Message.TextPart,
    "text",
    (v: any) => v,
  ],
] as const) {
  test(`${label} projects complete head and tail source characters`, () => {
    expect(
      select(fieldFromTranscript(part, tag, label === "user transcript text" ? "user" : "assistant")),
    ).toMatchObject({
      chars: boundaryText.length,
      head: "A".repeat(239),
      tail: "Z".repeat(159),
    })
  })
}

test("long tool input keys keep their bounded readable source prefix and suffix", () => {
  const key = "K".repeat(95) + "🙂" + "middle".repeat(200) + "🚀" + "Z".repeat(31)
  const projected = SessionCompaction.TestHooks.compactToolInputProjection({ [key]: 742 }) as Record<string, unknown>
  const [name, value] = Object.entries(projected)[0]!
  expect({ prefix: name.split("...[", 1)[0], suffix: name.split("]...")[1], value }).toEqual({
    prefix: "K".repeat(95),
    suffix: "Z".repeat(31),
    value: 742,
  })
})

test("short source strings and complete emoji remain exact in tool input projection", () => {
  const input = { title: "北仓🙂", details: ["A🚀Z", "数量 742"] }
  expect(SessionCompaction.TestHooks.compactToolInputProjection(input)).toEqual(input)
})

test("retained user text keeps the existing bounded 60/40 source slices", () => {
  const budget = 220 - CompactionRetainedUsers.OMITTED_MARKER.length
  const head = Math.floor(budget * 0.6),
    tail = budget - head
  const raw = "A".repeat(head - 1) + "🙂" + "middle".repeat(200) + "🚀" + "Z".repeat(tail - 1)
  expect(CompactionRetainedUsers.boundText(raw, 220)).toBe(
    "A".repeat(head - 1) + CompactionRetainedUsers.OMITTED_MARKER + "Z".repeat(tail - 1),
  )
})
