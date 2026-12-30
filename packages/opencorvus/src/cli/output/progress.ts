import { local, t, number, percent } from "../interactive/i18n"
import type { AssistantMessage, ToolPart, TokenUsage } from "@opencorvus-ai/sdk"
import { capabilities, type ColorPolicy } from "../terminal/capabilities"
import { sanitize } from "../terminal/markdown"
import { wrapCells } from "../terminal/width"
import { renderTool } from "./tools"
import { writeEvent, type RunEvent } from "./jsonl"
import type { SettledTurnUsageSummary } from "@/session/turn-usage"

export type OutputOptions = {
  format?: string
  color?: ColorPolicy
  stream?: boolean
  quiet?: boolean
  thinking?: boolean
  showUsage?: boolean
  outputLastMessage?: string
  outputSchema?: string
}

export function billedCost(cost: number, coverage: number | null) {
  if (!coverage) return t("unpriced")
  return "$" + number(cost, 4) + (coverage < 100 ? " (" + t("partial") + " · " + percent(coverage, 1) + ")" : "")
}

export function progress(sessionID: string, opts: OutputOptions) {
  const stream = process.stderr
  const terminal = capabilities(stream, opts.color)
  const json = opts.format === "json"
  const start = Date.now()
  let timer: ReturnType<typeof setInterval> | undefined
  const tools = new Map<string, ToolPart>()
  let open = false
  let preview = ""
  const usage = { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 }
  let costUSD = 0,
    priced = 0,
    measured = 0,
    sequence = 0
  const steps = new Set<string>()
  function count(tokens: TokenUsage, cost: number, billing?: AssistantMessage["billing"]) {
    usage.input += tokens.input
    usage.output += tokens.output
    usage.cacheRead += tokens.cache.read
    usage.cacheWrite += tokens.cache.write
    usage.reasoning += tokens.reasoning
    measured += tokens.total
    if (billing?.status === "priced") {
      costUSD += cost
      priced += tokens.total
    }
  }
  function draw() {
    const latest = [...tools.values()].at(-1)
    if (latest) stream.write("\r\x1b[2K" + renderTool(latest, { ...terminal, compact: true }))
  }
  function clear() {
    if (timer) {
      clearInterval(timer)
      timer = undefined
      stream.write("\r\x1b[2K")
    }
    if (open) stream.write(preview ? "\r\x1b[2K" : "\n")
    preview = ""
    open = false
  }
  function emit(event: RunEvent) {
    if ("part" in event && event.part.type === "step-finish" && !steps.has(event.part.id)) {
      steps.add(event.part.id)
      count(event.part.tokens, event.part.cost, event.part.billing)
    }
    if (!opts.thinking && (event.type === "reasoning" || event.type === "reasoning_delta")) return
    if (opts.stream === false && ["text_delta", "reasoning_delta", "tool_start", "tool_update"].includes(event.type))
      return
    const isTerminalOrInteraction =
      event.type === "result" || event.type === "permission_requested" || event.type === "question_requested"
    if ((opts.quiet || opts.stream === false) && !isTerminalOrInteraction) return
    if (json) return writeEvent(sessionID, event, ++sequence)
    if (opts.quiet || opts.stream === false) return
    if (event.type === "text_delta" || event.type === "reasoning_delta") {
      // When both streams share the terminal only the authoritative answer
      // should remain in scrollback. Redirected progress still gets each delta.
      if (event.type === "text_delta" && terminal.tty && process.stdout.isTTY) {
        const rows = wrapCells((preview + sanitize(event.delta)).replace(/\s+/g, " "), Math.max(1, terminal.width - 1))
        preview = rows.at(-1) ?? ""
        stream.write("\r\x1b[2K" + preview)
        open = true
        return
      }
      if (!open && event.type === "reasoning_delta") stream.write(local("Thinking · ", "思考 · "))
      stream.write(sanitize(event.delta))
      open = true
    } else if ("part" in event && event.part.type === "tool") {
      const part = event.part
      clear()
      if (event.type === "tool_use") tools.delete(part.id)
      else tools.set(part.id, part)
      if (event.type === "tool_use" || !terminal.tty || !terminal.color) stream.write(renderTool(part, terminal) + "\n")
      if (terminal.tty && terminal.color && tools.size) {
        draw()
        timer = setInterval(draw, 100)
        timer.unref()
      }
    } else if (event.type === "text" || event.type === "reasoning") clear()
    else if (event.type === "permission_requested")
      stream.write(local("Permission requested · ", "请求授权 · ") + sanitize(event.permission.summary) + "\n")
    else if (event.type === "question_requested")
      stream.write(
        local("Question · ", "提问 · ") + sanitize(event.question.questions.map((q) => q.question).join(" ")) + "\n",
      )
  }
  function finish(info: AssistantMessage, settled?: SettledTurnUsageSummary) {
    clear()
    let calls = steps.size
    let billingCoveragePct: number | null = measured ? (priced * 100) / measured : null
    if (settled) {
      usage.input = settled.tokens.input
      usage.output = settled.tokens.output
      usage.reasoning = settled.tokens.reasoning
      usage.cacheRead = settled.tokens.cacheRead
      usage.cacheWrite = settled.tokens.cacheWrite
      costUSD = settled.costUSD
      calls = settled.stepCount
      billingCoveragePct = settled.billingCoveragePct
    } else {
      if (!steps.size && info.tokens) count(info.tokens, info.cost, info.billing)
      calls = steps.size || Number(!!info.tokens)
      billingCoveragePct = measured ? (priced * 100) / measured : null
    }
    const durationMs = Date.now() - start
    if (opts.showUsage && !opts.quiet) {
      const hit = percent((usage.cacheRead * 100) / Math.max(1, usage.input + usage.cacheRead + usage.cacheWrite))
      stream.write(
        [
          number(usage.input) + local(" in", " 输入"),
          number(usage.output) + local(" out", " 输出"),
          number(usage.reasoning) + local(" reasoning tokens", " 推理词元"),
          hit + local(" cache hit", " 缓存命中"),
          billedCost(costUSD, billingCoveragePct),
          number(durationMs / 1000, 1) + local("s", " 秒"),
        ].join(" · ") + "\n",
      )
    }
    return {
      schemaVersion: 2 as const,
      messageID: info.id,
      model: info.providerID + "/" + info.modelID,
      usage,
      costUSD,
      billingCoveragePct,
      durationMs,
      stepCount: calls,
      finishReason: info.finish ?? null,
    }
  }
  return { emit, finish, clear, stepCount: () => steps.size }
}
