import type { ToolPart } from "@opencorvus-ai/sdk"
import { ProviderError } from "../../provider/error"
import { localized, t } from "../interactive/i18n"
import { renderDiff, unifiedDiff } from "../terminal/diff"
import { sanitize } from "../terminal/markdown"
import { truncateCells } from "../terminal/width"

export function redactInvocation(text: string) {
  return ProviderError.redactSensitiveProviderText(text)
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1<redacted>@")
    .replace(/(--(?:api[-_]?key|password|secret|token)\s+)(?:"[^"]*"|'[^']*'|\S+)/gi, "$1<redacted>")
}

type Fields = Record<string, unknown>
function fields(value: unknown): Fields {
  return value && typeof value === "object" ? (value as Fields) : {}
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}
function words(...items: unknown[]) {
  return items.filter((item) => typeof item === "number" || (typeof item === "string" && item)).join(" ")
}

function summary(tool: string, input: Fields, meta: Fields, title: string) {
  const path = input.filePath ?? input.path
  const count = meta.matches ?? meta.count
  const hits = typeof count === "number" ? "· " + t("hits", { count }) : ""
  switch (tool) {
    case "bash":
      return words(
        "$",
        input.command,
        meta.exit !== undefined ? "· " + t("shellExit", { code: String(meta.exit) }) : "",
      )
    case "process":
      return words(localized("Process"), input.action, input.process_id ?? meta.process_id, meta.status)
    case "apply_patch":
      return words(
        localized("Patch"),
        list(meta.files)
          .map((item) => {
            const file = fields(item)
            return words(file.relativePath ?? file.filePath, `+${file.additions ?? 0} -${file.deletions ?? 0}`)
          })
          .join(", ") || title,
      )
    case "edit":
      return words(localized("Edit"), path)
    case "write":
      return words(
        localized("Write"),
        path,
        typeof input.content === "string" ? "· " + t("lines", { count: input.content.split("\n").length }) : "",
      )
    case "read":
      return words(
        localized("Read"),
        path ??
          list(input.files)
            .map((f) => fields(f).filePath ?? f)
            .join(", "),
        input.offset,
        input.limit,
      )
    case "glob":
      return words(localized("Glob"), list(input.patterns).join(", ") || input.pattern, path, hits)
    case "list":
      return words(localized("List"), path ?? ".", hits)
    case "search_code":
      return words(localized("Search"), input.pattern, path, hits)
    case "delegate_agent":
      return words(
        localized("Delegate"),
        input.action ?? "spawn",
        input.session_id ?? list(input.session_ids).join(", "),
        input.instruction,
        meta.status,
      )
    case "run_script":
      return words(localized("Script"), input.description ?? title, input.allow_writes ? "· " + t("writable") : "")
    case "code_intel":
      return words(localized("Code"), input.action, input.query ?? path, input.line)
    case "memory":
      return words(localized("Memory"), input.action, input.query ?? input.title ?? input.fileId)
    case "capability_search":
      return words(
        localized("Capabilities"),
        list(input.queries).join(", ") ||
          list(input.exact_refs)
            .map((v) => fields(v).id)
            .join(", "),
        hits,
      )
    case "question":
      return words(
        localized("Ask"),
        list(input.questions)
          .map((q) => fields(q).question)
          .join(" · ") || title,
      )
    case "todo":
      return words(
        localized("Todos"),
        input.action,
        list(input.todos ?? meta.todos)
          .map((t) => words(fields(t).status === "completed" ? "[x]" : "[ ]", fields(t).content))
          .join(" "),
      )
    case "skill":
      return words(localized("Skill"), input.name)
    case "webfetch":
      return words(localized("Fetch"), input.url)
    case "websearch":
      return words(localized("Web"), input.query)
    case "external_code_search":
      return words(localized("External code"), input.query)
  }
  if (/^(browser|computer)_/.test(tool))
    return words(tool.replaceAll("_", " "), input.action, input.url ?? input.selector ?? input.key ?? title)
  if (/^(work_)?artifact_/.test(tool))
    return words(tool.replaceAll("_", " "), input.title ?? input.query ?? input.artifactID ?? path ?? title)
  if (/^mcp[_.:]|__/.test(tool)) return words("MCP", tool, title || input.query)
  return words(tool, title || input.description || input.action)
}

export function renderTool(
  part: ToolPart,
  options: { width?: number; color?: boolean; now?: number; compact?: boolean } = {},
) {
  const { state, tool } = part
  const now = options.now ?? Date.now()
  const width = options.width ?? 100
  const meta = "metadata" in state ? fields(state.metadata) : {}
  const running = state.status === "running"
  const elapsed =
    state.status === "pending"
      ? ""
      : `${(Math.max(0, (running ? now : state.time.end) - state.time.start) / 1000).toFixed(1)}s`
  const marker = running
    ? "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[Math.floor(now / 100) % 10]
    : state.status === "pending"
      ? "·"
      : state.status === "completed"
        ? "✓"
        : "✗"
  const icon = options.color ? `\x1b[${state.status === "error" ? 31 : running ? 36 : 32}m${marker}\x1b[0m` : marker
  const label = summary(tool, fields(state.input), meta, "title" in state ? (state.title ?? "") : "")
  const rows = [truncateCells(words(icon, elapsed, sanitize(redactInvocation(label)).replace(/\s+/g, " ")), width)]
  if (state.status === "error") rows.push(truncateCells(sanitize(state.failure.message).replace(/\s+/g, " "), width))
  if (running && (tool === "bash" || tool === "process") && typeof meta.tail === "string") {
    const tail = sanitize(meta.tail).trimEnd().split("\n").slice(-3)
    if (options.compact) return truncateCells(rows[0] + "  " + tail.at(-1), width)
    rows.push(...tail.map((line) => truncateCells("  " + line, width)))
  }
  if (state.status === "completed" && ["apply_patch", "edit", "write"].includes(tool)) {
    const change = fields(meta.filediff)
    const diff =
      meta.diff ??
      (typeof change.before === "string" && typeof change.after === "string"
        ? unifiedDiff(String(change.file), change.before, change.after)
        : list(meta.files)
            .map((file) => fields(file).diff)
            .join("\n"))
    if (typeof diff === "string" && diff.trim()) rows.push(renderDiff(diff, options))
  }
  return rows.join("\n")
}
