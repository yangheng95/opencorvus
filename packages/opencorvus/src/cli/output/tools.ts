import type { ToolPart } from "@opencorvus-ai/sdk"
import { conversationAttachmentWriteChange, toolTextEvidence } from "@opencorvus-ai/transport-protocol"
import { paint, type Palette } from "../terminal/theme"
import { ProviderError } from "../../provider/error"
import { localized, t } from "../interactive/i18n"
import { renderDiff, unifiedDiff } from "../terminal/diff"
import { sanitize } from "../terminal/markdown"
import { truncateCells } from "../terminal/width"

export function redactInvocation(text: string) {
  return ProviderError.redactSensitiveProviderText(text)
    .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1<redacted>@")
    .replace(/(--(?:api[-_]?key|password|secret|token)(?:\s+|=))(?:"[^"]*"|'[^']*'|\S+)/gi, "$1<redacted>")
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
            return words(file.relativePath ?? file.filePath, counts(file))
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
      if (meta.childSessionID)
        return words(
          localized("Delegate"),
          meta.agent,
          meta.childSessionID,
          meta.latestChildTool,
          typeof meta.childToolCalls === "number" ? t("toolCount", { count: meta.childToolCalls }) : "",
          meta.isolation === "worktree" || meta.worktreeDirectory ? "[" + t("worktree") + "]" : "",
          meta.status,
        )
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

function counts(row: Fields) {
  return typeof row.additions === "number" && typeof row.deletions === "number"
    ? "+" + row.additions + " -" + row.deletions
    : ""
}

// Tool outcome and file evidence are independent: a post-write hook may fail.
function changes(tool: string, meta: Fields) {
  if (!["write", "edit", "apply_patch", "run_script"].includes(tool)) return []
  const files = tool === "write" || tool === "edit" ? [meta.filediff ?? meta] : list(meta.files)
  const patch = typeof meta.diff === "string" && meta.diff.trim() ? meta.diff : undefined
  const result: string[] = []
  for (const item of files) {
    const row = fields(item)
    const attachment = conversationAttachmentWriteChange(row)
    if (attachment) {
      result.push(attachment.filePath + " · " + t("bytes", { count: Number(row.bytes) }))
      continue
    }
    const path = row.file ?? row.filePath ?? row.relativePath
    const evidence = toolTextEvidence(row)
    if (typeof path !== "string") continue
    const label = words(path, row.movePath ? "→" : "", row.movePath)
    if (evidence?.kind === "excerpt") {
      const { firstLine, before, after } = evidence.excerpt
      result.push(
        words(label, counts(row), t("excerpt", { line: firstLine })) +
          "\n" +
          [before && "- " + before.replaceAll("\n", "\n- "), after && "+ " + after.replaceAll("\n", "\n+ ")]
            .filter(Boolean)
            .join("\n"),
      )
    } else if (typeof row.diff === "string" && row.diff.trim()) result.push(row.diff)
    else if (patch) continue
    else if (evidence?.kind === "text") result.push(unifiedDiff(label, evidence.before, evidence.after))
    else result.push(words(label, counts(row)))
  }
  if (patch && !result.length) result.push(patch)
  return result
}

export function renderTool(
  part: ToolPart,
  options: Palette & { width?: number; now?: number; compact?: boolean; expanded?: boolean } = {},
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
  const icon = paint(options, state.status === "error" ? "error" : running ? "accent" : "success", marker!)
  const label = summary(tool, fields(state.input), meta, "title" in state ? (state.title ?? "") : "")
  const clean = (s: string) => redactInvocation(sanitize(s)).replaceAll("\t", "    ")
  const fit = (s: string) => (options.expanded ? s : truncateCells(s.replace(/\s+/g, " "), width))
  const title = words(icon, elapsed, clean(label))
  const rows = [tool === "delegate_agent" && meta.childSessionID && !options.compact ? title : fit(title)]
  if (state.status === "error") rows.push(paint(options, "error", fit(clean(state.failure.message))))
  const output = meta.tail ?? meta.output
  if (running && (tool === "bash" || tool === "process") && typeof output === "string") {
    const tail = clean(output).trimEnd().split("\n").slice(-5)
    if (options.compact) return truncateCells(rows[0] + "  " + tail.at(-1), width)
    rows.push(...tail.map((line) => truncateCells("  " + line, width)))
  }
  if (state.status === "completed" || state.status === "error") {
    if (options.expanded && state.status === "completed" && state.output) rows.push(clean(state.output))
    for (const diff of changes(tool, meta))
      rows.push(renderDiff(clean(diff), { ...options, limit: options.expanded ? Infinity : 60 }))
  }
  return rows.join("\n")
}
