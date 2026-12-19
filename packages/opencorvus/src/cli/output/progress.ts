import type { AssistantMessage, ToolPart, TokenUsage } from "@opencorvus-ai/sdk"
import { capabilities, type ColorPolicy } from "../terminal/capabilities"
import { sanitize } from "../terminal/markdown"
import { wrapCells } from "../terminal/width"
import { renderTool } from "./tools"
import { writeEvent, type RunEvent } from "./jsonl"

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

export function progress(sessionID: string, opts: OutputOptions) {
  const stream = process.stderr
  const terminal = capabilities(stream, opts.color)
  const json = opts.format === "json"
  const start = Date.now()
  let timer: ReturnType<typeof setInterval> | undefined
  const tools = new Map<string, ToolPart>()
  let open = false
  let preview = ""
  const usage = { input: 0, output: 0, read: 0, write: 0, reasoning: 0, cost: 0 }
  function count(tokens: TokenUsage, cost: number) {
    usage.input += tokens.input
    usage.output += tokens.output
    usage.read += tokens.cache.read
    usage.write += tokens.cache.write
    usage.reasoning += tokens.reasoning
    usage.cost += cost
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
    if ("part" in event && event.part.type === "step-finish") count(event.part.tokens, event.part.cost)
    if (!opts.thinking && (event.type === "reasoning" || event.type === "reasoning_delta")) return
    if (opts.stream === false && ["text_delta", "reasoning_delta", "tool_start", "tool_update"].includes(event.type))
      return
    if (json) return writeEvent(sessionID, event)
    if (opts.quiet || opts.stream === false) return
    if (event.type === "text_delta" || event.type === "reasoning_delta") {
      // When both streams share the terminal only the authoritative answer
      // should remain in scrollback. Redirected progress still gets each delta.
      if (event.type === "text_delta" && terminal.tty && process.stdout.isTTY) {
        if (!terminal.color) return
        const rows = wrapCells((preview + sanitize(event.delta)).replace(/\s+/g, " "), Math.max(1, terminal.width - 1))
        preview = rows.at(-1) ?? ""
        stream.write("\r\x1b[2K" + preview)
        open = true
        return
      }
      if (!open && event.type === "reasoning_delta") stream.write("Thinking · ")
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
      stream.write("Permission requested · " + sanitize(event.permission.summary) + "\n")
    else if (event.type === "question_requested")
      stream.write("Question · " + sanitize(event.question.questions.map((q) => q.question).join(" ")) + "\n")
  }
  function finish(info: AssistantMessage) {
    clear()
    if (!opts.showUsage || opts.quiet) return
    if (!usage.input && !usage.output && info.tokens) count(info.tokens, info.cost)
    const hit = Math.round((usage.read * 100) / Math.max(1, usage.input + usage.read + usage.write))
    stream.write(
      `${usage.input} in · ${usage.output} out · ${usage.reasoning} reasoning tokens · ${hit}% cache hit · $${usage.cost.toFixed(4)} · ${((Date.now() - start) / 1000).toFixed(1)}s\n`,
    )
  }
  return { emit, finish, clear }
}
