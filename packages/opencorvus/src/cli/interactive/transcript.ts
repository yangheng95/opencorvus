import type {
  Event,
  PermissionRequest,
  ToolPart,
  VisibleMessageWithParts,
  VisibleMessage,
  Part,
  SessionShellResponse,
} from "@opencorvus-ai/sdk"
import { shellCommandOutput } from "@opencorvus-ai/util/shell-result"
import { projection } from "../execution/events"
import type { RunEvent } from "../output/jsonl"
import { redactInvocation, renderTool } from "../output/tools"
import { MarkdownStream, renderMarkdown, sanitize } from "../terminal/markdown"
import type { Screen } from "../terminal/screen"
import { t } from "./i18n"
import type { Workspace } from "./slash"

export function formatShellOutput(output: string, exit: unknown) {
  const body = typeof exit === "number" ? shellCommandOutput(output, exit) : output
  try {
    const parsed = JSON.parse(body) as { stdout?: unknown; stderr?: unknown }
    if (
      parsed &&
      typeof parsed === "object" &&
      (typeof parsed.stdout === "string" || typeof parsed.stderr === "string")
    ) {
      const parts = [parsed.stdout, parsed.stderr].filter((item): item is string => typeof item === "string" && !!item)
      return parts.join(parts.length > 1 && !parts[0]!.endsWith("\n") ? "\n" : "").replace(/\n$/, "")
    }
  } catch {
    // Non-JSON plain output
  }
  return body.replace(/\n$/, "")
}

export class Transcript {
  private finished = new Set<string>()
  private users = new Set<string>()
  private shell = new Set<string>()
  private tools = new Map<string, ToolPart>()
  private live = new Map<string, { text: string; thinking: boolean; markdown?: MarkdownStream }>()
  private lastMessage?: string
  private output = projection(undefined, (event) => this.emit(event))

  constructor(
    private screen: Screen,
    private workspace: Workspace,
  ) {}
  style(code: string, text: string) {
    return this.screen.terminal.color ? "\x1b[" + code + "m" + text + "\x1b[0m" : text
  }
  print = (line: string) => this.screen.commit(sanitize(line))
  user(id: string, text: string, shell = false) {
    if (shell) this.shell.add(id)
    this.users.add(id)
    this.screen.commit("\n" + this.style("1;36", "› ") + sanitize(text))
  }
  private message(info: VisibleMessage | SessionShellResponse["info"]) {
    if (info.role === "user") return
    if (info.parentID && this.shell.has(info.parentID)) this.shell.add(info.id)
    this.output.assistants.add(info.id)
  }
  private part(part: Part, settled = false) {
    if (this.finished.has(part.id)) return
    if (this.output.owns(part.messageID)) {
      if (settled && (part.type === "text" || part.type === "reasoning")) this.finish(part)
      else this.output.part(part)
    } else if (part.type === "text" && !this.users.has(part.messageID)) {
      this.screen.commit("\n" + this.style("1;36", "› ") + sanitize(part.text))
      this.finished.add(part.id)
    } else if (part.type === "file") {
      this.print("@" + (part.filename ?? part.mime))
      this.finished.add(part.id)
    }
  }
  snapshot(row: VisibleMessageWithParts | SessionShellResponse) {
    this.message(row.info)
    const settled = row.info.role === "assistant" && row.info.time.completed !== undefined
    for (const part of row.parts) this.part(part, settled)
  }
  observe(event: Event) {
    if (event.type === "message.updated") this.message(event.properties.info)
    else if (event.type === "message.part.updated") this.part(event.properties.part)
    else if (event.type === "message.part.delta") this.output.observe(event)
  }
  private finish(part: Extract<Part, { type: "text" | "reasoning" }>) {
    if (this.finished.has(part.id)) return
    const current = this.live.get(part.id)
    this.live.delete(part.id)
    this.finished.add(part.id)
    if (part.type === "reasoning") {
      if (this.workspace.thinking) this.screen.commit(this.style("2", t("thinking") + " · " + sanitize(part.text)))
    } else if (part.text) {
      this.workspace.last = this.lastMessage === part.messageID ? this.workspace.last + "\n" + part.text : part.text
      this.lastMessage = part.messageID
      const output =
        current?.markdown && part.text.startsWith(current.text)
          ? current.markdown.push(part.text.slice(current.text.length)) + current.markdown.finish()
          : renderMarkdown(part.text, this.screen.terminal)
      if (output) this.screen.commit(output)
    }
  }
  emit = (event: RunEvent) => {
    if (event.type === "text_delta" || event.type === "reasoning_delta") {
      if (this.finished.has(event.partID)) return
      const prev = this.live.get(event.partID)
      if (prev?.text.startsWith(event.value)) return
      const thinking = event.type === "reasoning_delta"
      const markdown = thinking ? undefined : (prev?.markdown ?? new MarkdownStream(this.screen.terminal))
      if (markdown && event.value.startsWith(prev?.text ?? "")) {
        const completed = markdown.push(event.value.slice(prev?.text.length ?? 0))
        if (completed) this.screen.commit(completed)
      }
      this.live.set(event.partID, { text: event.value, thinking, markdown })
    } else if ("part" in event) {
      const { part } = event
      if (this.finished.has(part.id)) return
      if (part.type === "text" || part.type === "reasoning") this.finish(part)
      else if (part.type === "tool") {
        if (part.state.status === "completed" || part.state.status === "error") {
          this.tools.delete(part.id)
          this.finished.add(part.id)
          this.screen.commit(renderTool(part, this.screen.terminal))
          if (part.state.status === "completed" && this.shell.has(part.messageID)) {
            const text = formatShellOutput(part.state.output, part.state.metadata?.exit)
            if (text) this.print(text)
          }
        } else this.remember(part)
      } else if (part.type === "file") {
        this.finished.add(part.id)
        this.print("@" + (part.filename ?? part.mime))
      }
    }
  }
  remember = (part: ToolPart) => {
    this.tools.set(part.id, part)
  }
  releaseChildTool({ messageID, callID }: { messageID?: string; callID?: string }) {
    for (const [id, tool] of this.tools) {
      if (tool.sessionID !== this.workspace.session.id && tool.messageID === messageID && tool.callID === callID)
        this.tools.delete(id)
    }
  }
  invocation = (permission: PermissionRequest) => {
    for (const tool of this.tools.values()) {
      if (tool.messageID !== permission.messageID || tool.callID !== permission.toolCallID) continue
      if (!tool.state.input || typeof tool.state.input !== "object") continue
      const input = tool.state.input as Record<string, unknown>
      for (const value of [
        input.command,
        input.url,
        input.endpoint,
        input.host,
        input.filePath,
        input.path,
        input.target,
      ]) {
        if (typeof value === "string" && value.trim()) return redactInvocation(value)
        if (Array.isArray(value) && value.every((v) => typeof v === "string")) return redactInvocation(value.join(" "))
      }
    }
  }
  rows() {
    const rows: string[] = []
    for (const part of this.live.values()) {
      if (part.markdown) {
        const preview = part.markdown.preview()
        if (preview) rows.push(preview)
      } else if (this.workspace.thinking) rows.push(this.style("2", t("thinking") + " · " + sanitize(part.text)))
    }
    for (const tool of this.tools.values())
      if (tool.sessionID === this.workspace.session.id) rows.push(renderTool(tool, this.screen.terminal))
    return rows
  }
}
