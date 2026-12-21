import { record } from "./tool.values"
import { localeTag, t } from "./i18n"

export interface TodoItem {
  content: string
  status: string
  priority?: string
  activeForm?: string
}

export interface TodoSummary {
  total: number
  completed: number
  inProgress: number
  pending: number
  cancelled: number
  resolved: number
  remaining: number
  /** Active item, then first pending item, then the latest terminal item. */
  current: string
}

const TODO_STATUSES = new Set<TodoItem["status"]>(["pending", "in_progress", "completed", "cancelled"])
const TODO_PRIORITIES = new Set<NonNullable<TodoItem["priority"]>>(["high", "medium", "low"])

function statusKey(raw: unknown): TodoItem["status"] {
  const s = String(raw || "")
    .toLowerCase()
    .trim()
  if (s === "completed" || s === "in_progress" || s === "cancelled" || s === "pending") return s
  return "pending"
}

function priorityKey(raw: unknown): string {
  const s = String(raw || "")
    .toLowerCase()
    .trim()
  if (s === "high" || s === "medium" || s === "low") return s
  return ""
}

export function normalizeTodos(list: unknown): TodoItem[] | null {
  if (!Array.isArray(list)) return null
  return list
    .filter(record)
    .map((item) => ({
      content: String(item.content ?? "").trim(),
      status: statusKey(item.status),
      priority: priorityKey(item.priority) || undefined,
      activeForm: typeof item.activeForm === "string" && item.activeForm.trim() ? item.activeForm.trim() : undefined,
    }))
    .filter((item) => item.content.length > 0)
}

export function canonicalTodos(list: unknown): TodoItem[] | null {
  if (!Array.isArray(list)) return null
  const todos: TodoItem[] = []
  for (const value of list) {
    if (!value || typeof value !== "object") return null
    const item = value as Record<string, unknown>
    const content = typeof item.content === "string" ? item.content.trim() : ""
    const status = typeof item.status === "string" ? item.status.trim() : ""
    const priority = typeof item.priority === "string" ? item.priority.trim() : ""
    if (!content || !TODO_STATUSES.has(status as TodoItem["status"])) return null
    if (!TODO_PRIORITIES.has(priority as NonNullable<TodoItem["priority"]>)) return null
    const activeForm = typeof item.activeForm === "string" ? item.activeForm.trim() : ""
    todos.push({
      content,
      status: status as TodoItem["status"],
      priority: priority as NonNullable<TodoItem["priority"]>,
      ...(activeForm ? { activeForm } : {}),
    })
  }
  return todos
}

function todoTitle(todo: TodoItem): string {
  return todo.status === "in_progress" && todo.activeForm ? todo.activeForm : todo.content
}

export function summarizeTodos(todos: readonly TodoItem[]): TodoSummary {
  let completed = 0
  let inProgress = 0
  let pending = 0
  let cancelled = 0
  let activeTitle = ""
  let pendingTitle = ""
  let terminalTitle = ""
  for (const todo of todos) {
    const title = todoTitle(todo)
    if (todo.status === "completed") {
      completed += 1
      if (title) terminalTitle = title
      continue
    }
    if (todo.status === "in_progress") {
      inProgress += 1
      if (title && !activeTitle) activeTitle = title
      continue
    }
    if (todo.status === "cancelled") {
      cancelled += 1
      if (title) terminalTitle = title
      continue
    }
    pending += 1
    if (title && !pendingTitle) pendingTitle = title
  }
  return {
    total: todos.length,
    completed,
    inProgress,
    pending,
    cancelled,
    resolved: completed + cancelled,
    remaining: inProgress + pending,
    current: activeTitle || pendingTitle || terminalTitle,
  }
}

export function todoProgressText(summary: TodoSummary, options: { terminal?: boolean; includeCurrent?: boolean } = {}): string {
  if (!summary.total) return t("todo.empty")
  const number = new Intl.NumberFormat(localeTag())
  const vars = {
    cancelled: number.format(summary.cancelled),
    completed: number.format(summary.completed),
    current: options.includeCurrent ? summary.current : "",
    remaining: number.format(summary.remaining),
    total: number.format(summary.total),
  }
  if (options.terminal && summary.remaining > 0) return t("todo.progress_value_terminal", vars)
  if (summary.cancelled > 0) {
    return vars.current ? t("todo.progress_value_cancelled_current", vars) : t("todo.progress_value_cancelled", vars)
  }
  return vars.current ? t("todo.progress_value_current", vars) : t("todo.progress_value", vars)
}

function parseOutputTodos(output: unknown): TodoItem[] | null {
  const out = typeof output === "string" ? output.trim() : ""
  if (!out.startsWith("[")) return null
  try {
    return normalizeTodos(JSON.parse(out))
  } catch {
    return null
  }
}

/**
 * Coerce a todo/UpdatePlan tool state into the canonical todo
 * list. Completed tool results are authoritative over the original input,
 * because input.todos is only the call-time snapshot and can stay at 0/N.
 */
export function extractTodos(state: unknown): TodoItem[] | null {
  if (!record(state)) return null
  const metadataTodos = record(state.metadata) ? normalizeTodos(state.metadata.todos) : null
  if (metadataTodos) return metadataTodos
  const outputTodos = parseOutputTodos(state?.output)
  if (outputTodos) return outputTodos
  return record(state.input) ? normalizeTodos(state.input.todos) : null
}
