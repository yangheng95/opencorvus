import z from "zod"
import { Session } from "./index"
import type { Message } from "./message"

export const ToolOutputBreakdownSchema = z.object({
  tool: z.string(),
  calls: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  outputChars: z.number().int().nonnegative(),
  sharePct: z.number(),
})

export const SessionContextDiagnosticsReportSchema = z.object({
  sessionID: z.string(),
  messageCount: z.number().int().nonnegative(),
  userMessages: z.number().int().nonnegative(),
  assistantMessages: z.number().int().nonnegative(),
  compactionCount: z.number().int().nonnegative(),
  tokens: z.object({
    input: z.number().int().nonnegative(),
    output: z.number().int().nonnegative(),
    reasoning: z.number().int().nonnegative(),
    cacheRead: z.number().int().nonnegative(),
    cacheWrite: z.number().int().nonnegative(),
    totalPromptTokens: z.number().int().nonnegative(),
    cacheHitRatePct: z.number(),
  }),
  latestStep: z
    .object({
      messageID: z.string(),
      providerID: z.string(),
      modelID: z.string(),
      finish: z.string().nullable(),
      totalPromptTokens: z.number().int().nonnegative(),
      cacheRead: z.number().int().nonnegative(),
      cacheHitRatePct: z.number(),
    })
    .optional(),
  payloadChars: z.object({
    userTextChars: z.number().int().nonnegative(),
    assistantTextChars: z.number().int().nonnegative(),
    toolInputChars: z.number().int().nonnegative(),
    toolOutputChars: z.number().int().nonnegative(),
    totalToolCalls: z.number().int().nonnegative(),
    failedToolCalls: z.number().int().nonnegative(),
  }),
  cacheHealth: z.object({
    status: z.enum(["healthy", "degraded", "cold", "insufficient_data"]),
    multiTurnSteps: z.number().int().nonnegative(),
    stalledCacheSteps: z.number().int().nonnegative(),
    uncachedInputTokens: z.number().int().nonnegative(),
  }),
  topToolsByOutputChars: z.array(ToolOutputBreakdownSchema),
})

export interface ToolOutputBreakdown {
  tool: string
  calls: number
  errors: number
  outputChars: number
  sharePct: number
}

export interface SessionContextDiagnosticsReport {
  sessionID: string
  messageCount: number
  userMessages: number
  assistantMessages: number
  compactionCount: number
  tokens: {
    input: number
    output: number
    reasoning: number
    cacheRead: number
    cacheWrite: number
    totalPromptTokens: number
    cacheHitRatePct: number
  }
  latestStep?: {
    messageID: string
    providerID: string
    modelID: string
    finish: string | null
    totalPromptTokens: number
    cacheRead: number
    cacheHitRatePct: number
  }
  payloadChars: {
    userTextChars: number
    assistantTextChars: number
    toolInputChars: number
    toolOutputChars: number
    totalToolCalls: number
    failedToolCalls: number
  }
  cacheHealth: {
    status: "healthy" | "degraded" | "cold" | "insufficient_data"
    multiTurnSteps: number
    stalledCacheSteps: number
    uncachedInputTokens: number
  }
  topToolsByOutputChars: ToolOutputBreakdown[]
}

function round1(value: number): number {
  return Math.round(value * 10) / 10
}

function computeCacheHitRatePct(inputTokens: number, cacheRead: number, cacheWrite: number): {
  totalPromptTokens: number
  cacheHitRatePct: number
} {
  const totalPromptTokens = inputTokens + cacheRead + cacheWrite
  const cacheHitRatePct = totalPromptTokens > 0 ? round1((cacheRead / totalPromptTokens) * 100) : 0
  return { totalPromptTokens, cacheHitRatePct }
}

export function analyzeMessages(
  sessionID: string,
  messages: readonly Message.WithParts[],
): SessionContextDiagnosticsReport {
  let userMessages = 0
  let assistantMessages = 0
  let compactionCount = 0

  let inputTokens = 0
  let outputTokens = 0
  let reasoningTokens = 0
  let cacheRead = 0
  let cacheWrite = 0

  let userTextChars = 0
  let assistantTextChars = 0
  let toolInputChars = 0
  let toolOutputChars = 0
  let totalToolCalls = 0
  let failedToolCalls = 0

  let latestStep: SessionContextDiagnosticsReport["latestStep"]
  let multiTurnSteps = 0
  let stalledCacheSteps = 0
  let previousStepCacheRead: number | undefined
  let previousStepTotalPrompt: number | undefined
  const byTool = new Map<string, { calls: number; errors: number; outputChars: number }>()

  for (const msg of messages) {
    if (msg.info.role === "user") {
      userMessages += 1
      for (const part of msg.parts) {
        if (part.type === "text") userTextChars += part.text.length
      }
      continue
    }

    assistantMessages += 1
    if (msg.info.summary === true) compactionCount += 1

    const t = msg.info.tokens
    inputTokens += t.input
    outputTokens += t.output
    reasoningTokens += t.reasoning
    cacheRead += t.cache.read
    cacheWrite += t.cache.write

    const stepCache = computeCacheHitRatePct(t.input, t.cache.read, t.cache.write)
    if (previousStepTotalPrompt !== undefined && stepCache.totalPromptTokens > 0) {
      multiTurnSteps += 1
      if (
        stepCache.totalPromptTokens > previousStepTotalPrompt &&
        t.cache.read <= (previousStepCacheRead ?? 0) &&
        stepCache.cacheHitRatePct < 50
      ) {
        stalledCacheSteps += 1
      }
    }
    if (stepCache.totalPromptTokens > 0) {
      previousStepTotalPrompt = stepCache.totalPromptTokens
      previousStepCacheRead = t.cache.read
    }
    latestStep = {
      messageID: msg.info.id,
      providerID: msg.info.providerID,
      modelID: msg.info.modelID,
      finish: msg.info.finish ?? null,
      totalPromptTokens: stepCache.totalPromptTokens,
      cacheRead: t.cache.read,
      cacheHitRatePct: stepCache.cacheHitRatePct,
    }

    for (const part of msg.parts) {
      if (part.type === "text") {
        assistantTextChars += part.text.length
      } else if (part.type === "tool") {
        totalToolCalls += 1
        const serializedInput = JSON.stringify(part.state.input ?? {})
        toolInputChars += serializedInput.length
        const stats = byTool.get(part.tool) ?? { calls: 0, errors: 0, outputChars: 0 }
        stats.calls += 1
        if (part.state.status === "completed") {
          const chars = part.state.output.length
          toolOutputChars += chars
          stats.outputChars += chars
        } else if (part.state.status === "error") {
          failedToolCalls += 1
          stats.errors += 1
        }
        byTool.set(part.tool, stats)
      }
    }
  }

  const aggCache = computeCacheHitRatePct(inputTokens, cacheRead, cacheWrite)
  const uncachedInputTokens = inputTokens + cacheWrite
  const cacheHealthStatus: SessionContextDiagnosticsReport["cacheHealth"]["status"] =
    multiTurnSteps === 0
      ? "insufficient_data"
      : aggCache.cacheHitRatePct >= 75 && stalledCacheSteps === 0
        ? "healthy"
        : aggCache.cacheHitRatePct >= 25
          ? "degraded"
          : "cold"
  const topToolsByOutputChars: ToolOutputBreakdown[] = [...byTool.entries()]
    .map(([tool, stats]) => ({
      tool,
      calls: stats.calls,
      errors: stats.errors,
      outputChars: stats.outputChars,
      sharePct: toolOutputChars > 0 ? round1((stats.outputChars / toolOutputChars) * 100) : 0,
    }))
    .sort((a, b) => b.outputChars - a.outputChars || b.calls - a.calls || a.tool.localeCompare(b.tool))
    .slice(0, 10)

  return {
    sessionID,
    messageCount: messages.length,
    userMessages,
    assistantMessages,
    compactionCount,
    tokens: {
      input: inputTokens,
      output: outputTokens,
      reasoning: reasoningTokens,
      cacheRead,
      cacheWrite,
      totalPromptTokens: aggCache.totalPromptTokens,
      cacheHitRatePct: aggCache.cacheHitRatePct,
    },
    ...(latestStep ? { latestStep } : {}),
    payloadChars: {
      userTextChars,
      assistantTextChars,
      toolInputChars,
      toolOutputChars,
      totalToolCalls,
      failedToolCalls,
    },
    cacheHealth: {
      status: cacheHealthStatus,
      multiTurnSteps,
      stalledCacheSteps,
      uncachedInputTokens,
    },
    topToolsByOutputChars,
  }
}

export async function inspect(sessionID: string): Promise<SessionContextDiagnosticsReport> {
  const messages = await Session.messages({ sessionID })
  return analyzeMessages(sessionID, messages)
}

export function formatReport(report: SessionContextDiagnosticsReport): string {
  const lines = [
    `Session Context Diagnostics: ${report.sessionID}`,
    `Messages: ${report.messageCount} (user=${report.userMessages}, assistant=${report.assistantMessages}, compactions=${report.compactionCount})`,
    `Tokens: prompt=${report.tokens.totalPromptTokens.toLocaleString()} (input=${report.tokens.input.toLocaleString()}, cache_read=${report.tokens.cacheRead.toLocaleString()}, cache_write=${report.tokens.cacheWrite.toLocaleString()}, hit_rate=${report.tokens.cacheHitRatePct}%) | output=${report.tokens.output.toLocaleString()} | reasoning=${report.tokens.reasoning.toLocaleString()}`,
    `Payload chars: user=${report.payloadChars.userTextChars.toLocaleString()}, assistant=${report.payloadChars.assistantTextChars.toLocaleString()}, tool_in=${report.payloadChars.toolInputChars.toLocaleString()}, tool_out=${report.payloadChars.toolOutputChars.toLocaleString()} (calls=${report.payloadChars.totalToolCalls}, errors=${report.payloadChars.failedToolCalls})`,
    `Cache health: status=${report.cacheHealth.status} (multi_turn_steps=${report.cacheHealth.multiTurnSteps}, stalled=${report.cacheHealth.stalledCacheSteps}, uncached_input=${report.cacheHealth.uncachedInputTokens.toLocaleString()})`,
  ]
  if (report.latestStep) {
    lines.push(
      `Latest step: ${report.latestStep.messageID} (${report.latestStep.providerID}/${report.latestStep.modelID}, finish=${report.latestStep.finish ?? "open"}, prompt=${report.latestStep.totalPromptTokens.toLocaleString()}, hit_rate=${report.latestStep.cacheHitRatePct}%)`,
    )
  }
  if (report.topToolsByOutputChars.length > 0) {
    lines.push("Top tools by output volume:")
    for (const item of report.topToolsByOutputChars) {
      lines.push(
        `  - ${item.tool}: ${item.outputChars.toLocaleString()} chars (${item.sharePct}%), calls=${item.calls}, errors=${item.errors}`,
      )
    }
  }
  return lines.join("\n")
}

export const SessionContextDiagnostics = {
  ReportSchema: SessionContextDiagnosticsReportSchema,
  analyzeMessages,
  inspect,
  formatReport,
}
