import type { SessionStatus, StepFinishPart, Todo } from "@opencorvus-ai/sdk"
import { sanitize } from "../terminal/markdown"
import { paint, type Palette } from "../terminal/theme"
import { displayWidth, truncateCells } from "../terminal/width"
import { language, number, percent, t } from "./i18n"
import { policy, contextStats, cost, effectiveModel, type Workspace } from "./slash"

type Format = Palette & { width: number; columns?: number }
const clean = (s: string) => sanitize(s).replace(/\s+/g, " ")

export function checklist(todos: Todo[], options: Format) {
  const marks = { completed: "✓", cancelled: "×", in_progress: "▸", pending: "○" }
  const done = todos.filter((item) => item.status === "completed").length
  const size = 5
  const active = todos.findIndex((todo) => todo.status === "in_progress")
  const start = Math.max(0, Math.min(active - 1, todos.length - size))
  const range = todos.length > size ? " · " + (start + 1) + "–" + (start + size) : ""
  const title = t("todosTitle") + " " + done + "/" + todos.length + range + " · Ctrl+T"
  const lines = [paint(options, "muted", title)]
  if (!todos.length) lines.push(t("empty"))
  for (const { status, content } of todos.slice(start, start + size)) {
    const role = status === "completed" ? "success" : status === "in_progress" ? "accent" : "muted"
    lines.push(paint(options, role, truncateCells(marks[status] + " " + clean(content), options.width)))
  }
  return lines
}

export class Telemetry {
  private tools = new Set<string>()
  private steps = new Map<string, StepFinishPart>()
  constructor(
    readonly input: string | null,
    readonly start = Date.now(),
  ) {}
  record(part: StepFinishPart | { type: "tool"; id: string }) {
    if (part.type === "tool") this.tools.add(part.id)
    else this.steps.set(part.id, part)
  }
  remove(id: string) {
    this.steps.delete(id)
    this.tools.delete(id)
  }
  elapsed(now: number) {
    return number(Math.max(0, now - this.start) / 1000, 1) + "s"
  }
  summary(now: number) {
    return this.elapsed(now) + " · " + t("stepCount", { count: this.steps.size })
  }
  line(status: SessionStatus | undefined, options: Format, now = Date.now()) {
    const spinner = "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[Math.floor(now / 100) % 10]
    const retry = status?.type === "retry"
    const title = retry
      ? t("retry", { attempt: status.attempt }) +
        " " +
        t("countdown", { seconds: Math.max(0, Math.ceil((status.next - now) / 1000)) })
      : t("working")
    const fields = [spinner + " " + title, this.elapsed(now), t("toolCount", { count: this.tools.size })]
    const steps = [...this.steps.values()]
    if (steps.length) {
      const total = steps.reduce((sum, p) => sum + p.tokens.total, 0)
      const priced = steps.reduce((sum, p) => sum + (p.billing?.status === "priced" ? p.tokens.total : 0), 0)
      fields.push(t("tok", { count: total.toLocaleString(language()) }))
      if (total && steps.some((s) => s.billing)) fields.push(t("priced", { count: Math.round((100 * priced) / total) }))
      const last = steps.at(-1)!
      if (last.timing?.outputDurationMs) {
        const rate = (last.tokens.output * 1000) / last.timing.outputDurationMs
        fields.push(t("tok", { count: number(rate, 1) }) + "/s")
      }
    }
    if (retry) fields.push(clean(status.message))
    return paint(options, retry ? "warn" : "accent", truncateCells(fields.join(" · "), options.width))
  }
}

export function statusBar(
  w: Workspace,
  options: Format,
  connection: "starting" | "connected" | "reconnecting",
  telemetry?: string,
) {
  const { config } = w
  const readOnly =
    config.sandbox?.mode === "read-only" || (!config.sandbox?.mode && config.security_preset === "read-only")
  const modes = { full_access: "modeFull", workspace_auto: "modeAuto", ask: "modeAsk" } as const
  const role = readOnly
    ? "modeReadOnly"
    : config.permission_mode
      ? modes[config.permission_mode]
      : config.security_preset === "auto"
        ? "modeAuto"
        : config.security_preset === "full-access"
          ? "modeFull"
          : undefined
  const badge = paint(options, role ?? "muted", "● " + t(role ?? "default"), [1])
  const width = options.width
  const narrow = (options.columns ?? width) <= 80
  const wide = (options.columns ?? width) >= 140
  const model = clean(effectiveModel(w) ?? "—")
  const queue = t("queued") + " " + (w.inbox.nextStep.length + w.inbox.nextTurn.length)
  const { pct, label } = contextStats(w.context)
  const context = pct === undefined ? "—" : percent(pct)
  const suffix = [queue, t(connection)]
  const fields = [badge]
  const separator = narrow || width < 100 ? "  " : " · "
  const join = (values: string[]) => values.join(separator)
  const room = (extras: string[]) => width - displayWidth(join([...fields, "", ...extras, ...suffix]))
  if (!narrow) {
    const details = [label, t("cost") + " " + cost(w.usage)]
    const agent = truncateCells(clean(w.agent), Math.min(18, Math.floor(width / 7)))
    fields.push(agent)
    if (room(details) >= 10) suffix.unshift(...details)
    else {
      const cache = w.context?.tokens.cacheHitRatePct
      const compact = [context, cache === undefined ? "—" : percent(cache, 1), cost(w.usage)]
      if (room(compact) < 8) fields[1] = truncateCells(agent, Math.max(1, displayWidth(agent) + room(compact) - 8))
      suffix.unshift(...compact)
    }
    if (wide) {
      for (const field of [telemetry, w.branch && truncateCells(clean(w.branch), 26), policy(config)])
        if (field && room([field]) >= 12) suffix.push(field)
    }
  } else suffix.unshift(context)
  const space = Math.max(1, room([]))
  const variant = !narrow && w.variant ? " (" + clean(w.variant) + ")" : ""
  const name = narrow || displayWidth(model + variant) > space ? model.split("/").at(-1)! : model
  return join([...fields, truncateCells(name + variant, space), ...suffix])
}
