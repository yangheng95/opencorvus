import { describe, expect, test } from "bun:test"
import { SessionCompaction } from "../src/session/compaction"
import type { Message } from "../src/session/message"
import { ReadAgentMessageInputSchema, ReadAgentMessageTestHooks } from "../src/tool/read-agent-message"

describe("Harness Phase 3: compact settlement digest and priority compaction transcript", () => {
  test("read_agent_message keeps whole reports through 1600 UTF-16 units and counts the omission marker", () => {
    expect(
      ReadAgentMessageInputSchema.parse({
        sources: [{ kind: "dispatch_result", message_id: "msg_final" }],
        mode: "digest",
      }).mode,
    ).toBe("digest")
    expect(
      ReadAgentMessageInputSchema.parse({
        sources: [{ kind: "dispatch_result", message_id: "msg_final" }],
        mode: "reads_only",
        evidence_reads: [{ message_id: "msg_final", part_id: "prt_1", field: "text", limit: 2000 }],
      }).mode,
    ).toBe("reads_only")

    const short = ReadAgentMessageTestHooks.compactDigestText("Build passed: 39/39 tests.")
    expect(short).toEqual({
      text: "Build passed: 39/39 tests.",
      total_chars: 26,
      truncated: false,
    })

    const head = "原".repeat(1100)
    const tail = "尾".repeat(450)
    const exact = head + "🪶".repeat(25) + tail
    expect(ReadAgentMessageTestHooks.compactDigestText(exact)).toEqual({
      text: exact, total_chars: 1600, truncated: false,
    })
    const over = ReadAgentMessageTestHooks.compactDigestText(head + "🪶".repeat(25) + "字" + tail)
    expect(over).toEqual({
      text: head + "\n\n[51 UTF-16 units omitted]\n\n" + tail, total_chars: 1601, truncated: true,
    })
    const longBody = "HEAD_MARKER " + "x".repeat(6_000) + " TAIL_MARKER"
    const digest = ReadAgentMessageTestHooks.compactDigestText(longBody)
    expect(digest.truncated).toBe(true)
    expect(digest.total_chars).toBe(longBody.length)
    expect(digest.text.length).toBeLessThanOrEqual(1600)
    expect(digest.text).toContain("HEAD_MARKER")
    expect(digest.text).toContain("TAIL_MARKER")
  })

  test("compaction transcript prioritizes user text, tool failures, and recent tail conclusions over older tool inputs", () => {
    const messages: Message.WithParts[] = [
      {
        info: {
          id: "msg_1",
          sessionID: "ses_1",
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "test" },
          time: { created: 1 },
        } as Message.User,
        parts: [
          {
            id: "prt_user_1",
            sessionID: "ses_1",
            messageID: "msg_1",
            type: "text",
            text: "PRIMARY_USER_REQUIREMENT: ship deterministic combat physics and keep 60fps. " + "detail ".repeat(45),
          },
        ],
      },
      {
        info: {
          id: "msg_2",
          sessionID: "ses_1",
          role: "assistant",
          author: "coding",
          agent: "coding",
          parentID: "msg_1",
          providerID: "test",
          modelID: "test",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 2, completed: 3 },
          finish: "tool-calls",
        } as Message.Assistant,
        parts: [
          {
            id: "prt_old_tool_1",
            sessionID: "ses_1",
            messageID: "msg_2",
            type: "tool",
            callID: "call_1",
            tool: "read",
            state: {
              status: "completed",
              input: { filePath: "/tmp/old-boilerplate-file-a.ts", note: "OLD_INPUT_NOISE_A ".repeat(14) },
              output: "OLD_OUTPUT_NOISE_A ".repeat(40),
              title: "Read",
              metadata: { info: "OLD_META_A ".repeat(14) },
              time: { start: 2, end: 3 },
            },
          },
          {
            id: "prt_old_tool_err",
            sessionID: "ses_1",
            messageID: "msg_2",
            type: "tool",
            callID: "call_2",
            tool: "bash",
            state: {
              status: "error",
              input: { command: "bun test" },
              failure: {
                name: "TypeError",
                kind: "tool-execute-error",
                classification: "tool-execution",
                originSite: "bash",
                message: "CRITICAL_TOOL_FAILURE_SIGNAL: TypeError in cannon.ts:42 " + "trace ".repeat(30),
              },
              time: { start: 2, end: 3 },
            },
          },
        ],
      },
      {
        info: {
          id: "msg_3",
          sessionID: "ses_1",
          role: "assistant",
          author: "coding",
          agent: "coding",
          parentID: "msg_1",
          providerID: "test",
          modelID: "test",
          path: { cwd: "/tmp", root: "/tmp" },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: 4, completed: 5 },
          finish: "stop",
        } as Message.Assistant,
        parts: [
          {
            id: "prt_recent_text",
            sessionID: "ses_1",
            messageID: "msg_3",
            type: "text",
            text: "RECENT_CONCLUSION_SIGNAL: Fixed cannon.ts:42 and verified 39/39 tests. " + "summary ".repeat(35),
          },
        ],
      },
    ]

    const transcript = SessionCompaction.TestHooks.createCompactionTranscript(messages)
    // Compute minimal budget (no field expansion) vs constrained budget that can expand only high-priority fields.
    const minimal = transcript.render({
      system: [],
      promptText: "Summarize",
      maxTokens: 100_000,
      expandFields: false,
    })
    const minimalChars = JSON.stringify(minimal.messages).length
    const tightBudgetTokens = Math.ceil(minimalChars / 4) + 260
    const rendered = transcript.render({
      system: [],
      promptText: "Summarize",
      maxTokens: tightBudgetTokens,
    })
    const serialized = JSON.stringify(rendered.messages)
    expect(serialized).toContain("PRIMARY_USER_REQUIREMENT")
    expect(serialized).toContain("CRITICAL_TOOL_FAILURE_SIGNAL")
    expect(serialized).toContain("RECENT_CONCLUSION_SIGNAL")
  })
})
