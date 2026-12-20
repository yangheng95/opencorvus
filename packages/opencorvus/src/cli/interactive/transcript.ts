import type {
  Event,
  ReasoningPart,
  Todo,
  PermissionRequest,
  ToolPart,
  VisibleMessageWithParts,
  Part,
  SessionShellResponse,
} from "@opencorvus-ai/sdk"
import { shellCommandOutput } from "@opencorvus-ai/util/shell-result"
import { UserInputProvenance } from "../../memory/user-input-provenance"
import { paint } from "../terminal/theme"
import { wrapCells } from "../terminal/width"
import { Telemetry } from "./status"
import { projection } from "../execution/events"
import type { RunEvent } from "../output/jsonl"
import { redactInvocation, renderTool } from "../output/tools"
import { MarkdownStream, renderMarkdown, sanitize } from "../terminal/markdown"
import type { Screen } from "../terminal/screen"
import { participantLabel, t } from "./i18n"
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

type Reply = VisibleMessageWithParts | SessionShellResponse

export class Transcript {
  private users = new Set<string>()
  private authors = new Map<string, string>()
  private shell = new Set<string>()
  private tools = new Map<string, ToolPart>()
  private recent = new Map<string, ToolPart>()
  private reasoning = new Map<string, ReasoningPart>()
  private live = new Map<string, { text: string; messageID: string; markdown?: MarkdownStream }>()
  private parents = new Map<string, string>()
  private errors = new Set<string>()
  private headers = new Set<string>()
  private lastMessage?: string
  private output = projection(undefined, (event) => this.emit(event))
  telemetry?: Telemetry
  todos: Todo[] = []

  constructor(
    private screen: Pick<Screen, "commit"> & { readonly terminal: Omit<Screen["terminal"], "columns"> },
    private workspace: Workspace,
  ) {}
  private get format() {
    const target = this.workspace.target
    return { ...this.screen.terminal, directory: target.remote ? (false as const) : target.directory }
  }
  print = (line: string) => this.screen.commit(sanitize(line))
  begin(id: string | null, start?: number) {
    if (this.telemetry?.input !== id) this.telemetry = new Telemetry(id, start)
  }
  user(id: string, text: string, shell = false) {
    if (shell) this.shell.add(id)
    this.users.add(id)
    this.screen.commit("\n" + paint(this.format, "userBadge", "❯ ", [1]) + sanitize(text))
  }
  private header(messageID: string) {
    if (this.headers.has(messageID) || this.shell.has(messageID)) return
    this.headers.add(messageID)
    this.screen.commit("\n" + paint(this.format, "assistantBadge", "◆ " + t("assistant"), [1]))
  }
  private message(info: Reply["info"]) {
    if (info.role === "user") {
      this.authors.set(info.id, participantLabel(info))
      const origin = UserInputProvenance.read(info.extra)
      if (origin?.surface === "session.shell" && !this.users.has(info.id))
        this.user(info.id, t("shell") + " · !" + origin.literalText, true)
      return
    }
    if (this.shell.has(info.parentID)) this.shell.add(info.id)
    const input = this.telemetry?.input
    this.parents.set(info.id, input && info.acceptedInputMessageIDs?.includes(input) ? input : info.parentID)
    this.output.assistants.add(info.id)
  }
  private error(info: Reply["info"]) {
    if (info.role !== "assistant" || !info.error || this.errors.has(info.id)) return
    this.errors.add(info.id)
    this.header(info.id)
    const data = info.error.data
    const message = "message" in data && typeof data.message === "string" ? data.message : info.error.name
    this.screen.commit(paint(this.format, "error", t("error", { message: sanitize(redactInvocation(message)) })))
  }
  private part(part: Part, settled = false) {
    if (
      (part.type === "tool" || part.type === "step-finish") &&
      this.telemetry &&
      this.parents.get(part.messageID) === this.telemetry.input
    )
      this.telemetry.record(part)
    if (this.output.complete.has(part.id)) return
    if (part.type === "part-error") {
      this.screen.commit(
        paint(
          this.format,
          "error",
          t("error", { message: sanitize(redactInvocation(part.title + " · " + part.message)) }),
        ),
      )
    } else if (part.type === "compaction") {
      this.screen.commit(
        paint(
          this.format,
          "border",
          "── " + t("compaction") + (part.focus ? " · " + sanitize(part.focus) : "") + " ──",
        ),
      )
    } else if (part.type === "retry") {
      this.print(t("retry", { attempt: part.attempt }) + " · " + redactInvocation(part.error.data.message))
    } else if (part.type === "source-url" || part.type === "source-file" || part.type === "source-document") {
      const target =
        part.type === "source-url"
          ? part.url
          : part.type === "source-file"
            ? part.path
            : (part.filename ?? part.mediaType)
      this.print([t("source"), part.title, target].filter(Boolean).join(" · "))
    } else if (part.type === "interactive-artifact") this.print("@" + part.artifactID)
    else if (this.output.owns(part.messageID)) {
      this.output.part(part, settled)
      return
    } else if (part.type === "text" && !this.users.has(part.messageID)) {
      const speaker = this.authors.get(part.messageID) ?? t("user")
      this.screen.commit(
        "\n" + paint(this.format, "userBadge", "❯ " + sanitize(speaker) + " · ", [1]) + sanitize(part.text),
      )
    } else if (part.type === "file") this.print("@" + (part.filename ?? part.mime))
    else return
    this.output.complete.set(part.id, part.messageID)
  }
  snapshot = (row: Reply) => {
    this.message(row.info)
    const settled = row.info.role === "assistant" && row.info.time.completed !== undefined
    for (const part of row.parts) this.part(part, settled)
    this.error(row.info)
  }
  reconcile(messages: VisibleMessageWithParts[], todos: Todo[]) {
    this.todos = todos
    const retained = new Set(messages.flatMap((row) => row.parts.map((part) => part.id)))
    for (const id of this.live.keys()) if (!retained.has(id)) this.remove(id)
    for (const [id, part] of this.tools)
      if (part.sessionID === this.workspace.session.id && !retained.has(id)) this.remove(id)
    for (const id of this.output.complete.keys()) if (!retained.has(id)) this.remove(id)
    for (const row of messages) this.snapshot(row)
  }
  private remove(id: string) {
    this.output.remove(id)
    this.tools.delete(id)
    this.live.delete(id)
    this.recent.delete(id)
    this.reasoning.delete(id)
    this.telemetry?.remove(id)
  }
  observe(event: Event) {
    if (event.type === "message.updated") {
      this.message(event.properties.info)
      this.error(event.properties.info)
    } else if (event.type === "message.part.updated") this.part(event.properties.part)
    else if (event.type === "message.part.delta") this.output.observe(event)
    else if (event.type === "todo.updated") this.todos = event.properties.todos
    else if (event.type === "message.part.removed") this.remove(event.properties.partID)
    else if (event.type === "message.removed") {
      const { messageID } = event.properties
      for (const [id, parent] of this.output.complete) if (parent === messageID) this.remove(id)
      for (const [id, part] of this.live) if (part.messageID === messageID) this.remove(id)
      for (const [id, part] of this.tools) if (part.messageID === messageID) this.remove(id)
      this.output.assistants.delete(messageID)
      this.authors.delete(messageID)
      this.parents.delete(messageID)
    }
  }
  private frame(text: string, time?: ReasoningPart["time"]) {
    const format = this.format
    const duration = time?.end === undefined ? "" : " · " + (Math.max(0, time.end - time.start) / 1000).toFixed(1) + "s"
    const rows = wrapCells(sanitize(text).replaceAll("\t", "    "), format.width - 2)
    return paint(format, "muted", ["╭─ " + t("thinking") + duration, ...rows.map((s) => "│ " + s), "╰──"].join("\n"))
  }
  reveal = () => {
    for (const part of this.reasoning.values()) this.screen.commit(this.frame(part.text, part.time))
  }
  inspect = () => [...this.recent.values()].reverse()
  private finish(part: Extract<Part, { type: "text" | "reasoning" }>) {
    const current = this.live.get(part.id)
    this.live.delete(part.id)
    if (part.type === "reasoning") {
      this.reasoning.set(part.id, part)
      if (this.workspace.thinking) {
        this.header(part.messageID)
        this.screen.commit(this.frame(part.text, part.time))
      }
    } else if (part.text) {
      this.header(part.messageID)
      this.workspace.last = this.lastMessage === part.messageID ? this.workspace.last + "\n" + part.text : part.text
      this.lastMessage = part.messageID
      const format = this.format
      const output =
        current?.markdown && part.text === current.text
          ? current.markdown.preview(format.width, format.theme)
          : renderMarkdown(part.text, format)
      if (output) this.screen.commit(output)
    }
  }
  emit = (event: RunEvent) => {
    if (event.type === "text_delta" || event.type === "reasoning_delta") {
      if (event.type === "text_delta" || this.workspace.thinking) this.header(event.messageID)
      const prev = this.live.get(event.partID)
      const append = prev && event.value.startsWith(prev.text)
      const markdown =
        event.type === "reasoning_delta"
          ? undefined
          : append && prev.markdown
            ? prev.markdown
            : new MarkdownStream(this.format)
      markdown?.push(append ? event.value.slice(prev.text.length) : event.value)
      this.live.set(event.partID, { text: event.value, messageID: event.messageID, markdown })
    } else if ("part" in event) {
      const { part } = event
      if (part.type === "text" || part.type === "reasoning") this.finish(part)
      else if (part.type === "tool") {
        if (part.state.status !== "completed" && part.state.status !== "error") return this.remember(part)
        this.tools.delete(part.id)
        this.recent.set(part.id, part)
        if (this.recent.size > 40) this.recent.delete(this.recent.keys().next().value!)
        this.header(part.messageID)
        this.screen.commit(renderTool(part, this.format))
        if (part.state.status === "completed" && this.shell.has(part.messageID)) {
          const text = formatShellOutput(part.state.output, part.state.metadata?.exit)
          if (text) this.print(redactInvocation(text))
        }
      } else if (part.type === "file") this.print("@" + (part.filename ?? part.mime))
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
    const format = this.format
    for (const part of this.live.values()) {
      if (part.markdown) {
        const preview = part.markdown.preview(format.width, format.theme)
        if (preview) rows.push(preview)
      } else if (this.workspace.thinking) rows.push(this.frame(part.text))
    }
    for (const tool of this.tools.values())
      if (tool.sessionID === this.workspace.session.id) rows.push(renderTool(tool, format))
    return rows
  }
}
