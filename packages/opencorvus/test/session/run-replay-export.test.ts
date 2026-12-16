import { expect, test } from "bun:test"
import { prepareRunReplay } from "../../../../script/prepare-run-replay"
import { SessionEventLog } from "@/session/event-log"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { memoryProject } from "../fixture/memory"

const selection = { slug: "review", title: { root: "Review", "zh-cn": "复核" } }

test("the recorded session projects ordered elapsed times and only the reviewed tool identity", async () => {
  await using project = await memoryProject()
  await Instance.provide({ directory: project.path, fn: async () => {
    const session = await Session.create({ kind: "assistant", title: "Private test session" })
    const call = SessionEventLog.append({
      sessionID: session.id, kind: "tool_call", refID: "request",
      payload: { tool: "read", title: "Local file" }, timeCreated: 1200,
    })
    const result = SessionEventLog.append({
      sessionID: session.id, kind: "tool_result", refID: "request",
      payload: { outcome: "completed", duration_ms: 74, title: "Local result" }, timeCreated: 1274,
    })
    const raw = await SessionEventLog.exportJsonl(session.id)
    const prepared = prepareRunReplay(raw, { ...selection, showTools: ["read"] })
    expect(prepared).toEqual({ slug: "review", replay: {
      version: 1, title: selection.title,
      steps: [
        { seq: call.seq, kind: "tool_call", elapsed: 0, tool: "read" },
        { seq: result.seq, kind: "tool_result", elapsed: 74, duration: 74, tool: "read", status: "completed" },
      ],
    } })
  } })
})

const user = {
  version: 1, session_id: "test-session", seq: 1, time_created: 5000, kind: "user_input", ref_id: "m",
  payload: { message_id: "m", _rollout_hydration: { version: 3, messages: [
    { id: "m", parts: [{ data: { type: "text", text: "A reviewed phrase in a longer message." } }], tool_requests: [] },
  ] } },
}

test("message excerpts require a verbatim selection on the matching event", () => {
  const raw = JSON.stringify(user)
  expect(prepareRunReplay(raw, selection).replay.steps).toEqual([{ seq: 1, elapsed: 0, kind: "user_input" }])
  const select = (text: string) => prepareRunReplay(raw, { ...selection, excerpts: [{ seq: 1, text }] })
  expect(select("reviewed phrase").replay.steps).toEqual([
    { seq: 1, elapsed: 0, kind: "user_input", excerpt: "reviewed phrase" },
  ])
  expect(() => select("changed phrase")).toThrow("Invalid or duplicate excerpt for event 1")
})

test("a mixed session or reversed sequence returns the source order error", () => {
  for (const other of [{ ...user, seq: 2, session_id: "other" }, user]) {
    expect(() => prepareRunReplay([user, other].map(line => JSON.stringify(line)).join("\n"), selection))
      .toThrow("Expected one nonempty session in recorded sequence")
  }
})
