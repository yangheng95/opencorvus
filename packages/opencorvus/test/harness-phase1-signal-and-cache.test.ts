import { expect, test } from "bun:test"
import type { ModelMessage } from "ai"
import {
  createExecutionCancellationOrigin,
  ExecutionCancellationError,
  isTaskWideCancellationReason,
} from "@/session/prompt/cancellation"
import { CompactionWorkingContext } from "@/session/compaction-working-context"
import { SessionCompaction } from "@/session/compaction"
import type { LLM } from "@/session/llm"

test("isTaskWideCancellationReason distinguishes Task/Mission/Process cancellation from wake-scoped aborts", () => {
  const makeError = (source: Parameters<typeof createExecutionCancellationOrigin>[0]["source"]) =>
    new ExecutionCancellationError({
      source: "session_prompt",
      message: `cancelled via ${source}`,
      origin: createExecutionCancellationOrigin({
        actor: "runtime",
        source,
        surface: "test",
        reason: `reason:${source}`,
      }),
    })

  for (const source of [
    "task.cancel",
    "task.delete",
    "task.archive",
    "panel.cancel_task",
    "orchestrator.cancel_task",
    "mission.abort",
    "mission.archive",
    "mission.delete",
    "project.delete",
    "process.shutdown",
  ] as const) {
    expect(isTaskWideCancellationReason(makeError(source))).toBe(true)
  }

  for (const source of [
    "orchestrator.inactivity",
    "orchestrator.abort_cascade",
    "session.abort",
    "runtime.prompt_owner",
  ] as const) {
    expect(isTaskWideCancellationReason(makeError(source))).toBe(false)
  }
  expect(isTaskWideCancellationReason(new Error("generic wake abort"))).toBe(false)
  expect(isTaskWideCancellationReason(undefined)).toBe(false)
})

test("CompactionWorkingContext preserves an identical source+prompt+tail KV prefix across multi-step reads while updating trailing progress", () => {
  const renderedCalls: Array<{ maxTokens: number; expandFields: boolean; completedSteps: number }> = []
  const stepLimit = 6
  const frozenTranscript: ModelMessage[] = [
    { role: "user", content: [{ type: "text", text: "Anchor requirement: keep exact schema and tests. ".repeat(40) }] },
    { role: "assistant", content: [{ type: "text", text: "Observed files and tool references. ".repeat(40) }] },
    { role: "user", content: [{ type: "text", text: "Static compaction instructions and runtime snapshot." }] },
  ]

  const working = CompactionWorkingContext.create({
    render(_request, maxTokens, expandFields, completedSteps) {
      renderedCalls.push({ maxTokens, expandFields, completedSteps })
      return structuredClone(frozenTranscript)
    },
    renderProgress: (completedSteps) => ({
      role: "user",
      content: [{ type: "text", text: SessionCompaction.renderProviderProgress({ completedSteps, stepLimit }) }],
    }),
  })

  const envelope = {
    system: [],
    tools: {},
    capacityTokens: 64_000,
    maxOutputTokens: 4_000,
    messages: [],
  } as unknown as LLM.PreparedRequest

  const step0 = working.prepare(envelope)
  // prepare() calls minimum (expandFields=false), inventory (expandFields=false), then initial full base (expandFields=true)
  expect(renderedCalls.filter((call) => call.expandFields)).toHaveLength(1)

  const exchange0: ModelMessage[] = [
    {
      role: "assistant",
      content: [{ type: "tool-call", toolName: "ReadCompactionEvidence", toolCallId: "call_0", input: { part_id: "prt_1", field: "text", offset: 0, limit: 200 } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolName: "ReadCompactionEvidence",
          toolCallId: "call_0",
          output: { type: "text", value: JSON.stringify({ content: "Recovered evidence page 1", offset: 0, end: 25 }) },
        },
      ],
    },
  ]
  const step1 = working.project(exchange0, 1)

  const exchange1: ModelMessage[] = [
    ...exchange0,
    {
      role: "assistant",
      content: [{ type: "tool-call", toolName: "ReadCompactionEvidence", toolCallId: "call_1", input: { part_id: "prt_1", field: "text", offset: 25, limit: 200 } }],
    },
    {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolName: "ReadCompactionEvidence",
          toolCallId: "call_1",
          output: { type: "text", value: JSON.stringify({ content: "Recovered evidence page 2", offset: 25, end: 50 }) },
        },
      ],
    },
  ]
  const step2 = working.project(exchange1, 2)

  // `maxTokens` passed to `render` stays constant (no double-subtraction of tailTokens)
  // while tail stays within the reserved readTokens window, keeping the prefix identical.
  const expandedBudgets = renderedCalls.filter((call) => call.expandFields).map((call) => call.maxTokens)
  expect(expandedBudgets).toHaveLength(3)
  expect(new Set(expandedBudgets).size).toBe(1)

  // Prefix invariance across Step 0 -> Step 1 -> Step 2 (excluding only each step's final trailing progress notice)
  expect(step1.slice(0, step0.length - 1)).toEqual(step0.slice(0, step0.length - 1))
  expect(step2.slice(0, step1.length - 1)).toEqual(step1.slice(0, step1.length - 1))

  // Trailing progress notices accurately report each step's completed/remaining count
  const parseProgress = (msg: ModelMessage) => {
    const text = Array.isArray(msg.content) ? (msg.content[0] as { text?: string })?.text ?? "" : ""
    const match = /<compaction-provider-progress>(\{.*\})<\/compaction-provider-progress>/.exec(text)
    return match ? JSON.parse(match[1]!) : undefined
  }
  expect([parseProgress(step0.at(-1)!), parseProgress(step1.at(-1)!), parseProgress(step2.at(-1)!)]).toEqual([
    { completedSteps: 0, stepLimit: 6, remainingSteps: 6 },
    { completedSteps: 1, stepLimit: 6, remainingSteps: 5 },
    { completedSteps: 2, stepLimit: 6, remainingSteps: 4 },
  ])
})
