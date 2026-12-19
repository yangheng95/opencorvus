import type { OpenCorvusClient, PermissionRequest, PermissionDecision, QuestionRequest } from "@opencorvus-ai/sdk"
import { runRequest } from "../cmd/run-client"
import type { Pending } from "../execution/interactions"
import type { Key } from "../terminal/input"
import { sanitize } from "../terminal/markdown"
import { truncateCells, wrapCells } from "../terminal/width"
import { Composer } from "./composer"
import { rank, type Choice } from "./completion"
import { t } from "./i18n"

export function decide(
  sdk: OpenCorvusClient,
  request: PermissionRequest,
  decision: PermissionDecision,
  message?: string,
) {
  if (!request.choices.includes(decision)) throw new Error(t("unknown", { id: decision }))
  return runRequest("permission.reply", sdk.permission.reply({ requestID: request.id, decision, message }))
}
export function answer(sdk: OpenCorvusClient, request: QuestionRequest, answers?: string[][]) {
  return answers
    ? runRequest("question.reply", sdk.question.reply({ requestID: request.id, answers }))
    : runRequest("question.reject", sdk.question.reject({ requestID: request.id }))
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}
function strings(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && !!item) : []
}
function stripHashes(value: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !/(?:sha256|digest|grant_key)$/i.test(key)),
  )
}
export function permissionPreview(permission: PermissionRequest) {
  const details: string[] = [permission.summary]
  const resource = record(permission.scope.resource)
  if (resource) {
    const paths = strings(resource.paths)
    if (paths.length) details.push(t("scopePath") + ": " + paths.join(", "))
    const command =
      typeof resource.command === "string" && resource.command
        ? resource.command
        : Array.isArray(resource.commands)
          ? resource.commands
              .map((entry) => {
                const item = record(entry)
                return [item?.executable, item?.subcommand]
                  .filter((part): part is string => typeof part === "string" && !!part)
                  .join(" ")
              })
              .filter(Boolean)
              .join("; ")
          : ""
    if (command) details.push(t("scopeCommand") + ": " + command)
    if (typeof resource.working_directory === "string" && resource.working_directory)
      details.push(t("scopeDir") + ": " + resource.working_directory)
    const urls = [
      ...(typeof resource.url === "string" && resource.url ? [resource.url] : []),
      ...strings(resource.urls),
      ...strings(resource.origins),
    ]
    if (urls.length) details.push(t("scopeUrl") + ": " + urls.join(", "))
    if (typeof resource.sandbox_permissions === "string" && resource.sandbox_permissions)
      details.push(t("scopeSandbox") + ": " + resource.sandbox_permissions)
  }
  const grant = record(permission.scope.grant_pattern)
  if (grant) {
    const scope =
      typeof grant.workspace_root === "string" && grant.workspace_root
        ? grant.workspace_root
        : strings(grant.prefixes).join(", ")
    if (scope) details.push(t("scopeGrant") + ": " + scope)
  }
  if (details.length === 1) {
    const fallback = stripHashes(resource ?? permission.scope)
    if (Object.keys(fallback).length) details.push(JSON.stringify(fallback, null, 2))
  }
  return details.join("\n")
}

export function menu(items: Choice[], index: number, width: number, size = 6, selected?: Set<string>) {
  const start = Math.max(0, Math.min(index - Math.floor(size / 2), items.length - size))
  const result = items.slice(start, start + size).map((item, i) => {
    const marker = start + i === index ? "› " : "  "
    const check = selected ? (selected.has(item.value) ? "[✓] " : "[ ] ") : ""
    const line = [item.label ?? item.value, item.hint, item.disabled && t("disabled")].filter(Boolean).join("  ·  ")
    return truncateCells(marker + check + sanitize(line).replace(/\s+/gu, " "), width)
  })
  return result.length ? result : [t("matches")]
}

type Picker = {
  title: string
  items: Choice[]
  finish: (value?: string) => void
  filter: boolean
  preview?: string
  search?: (query: string) => string[]
}
const hotkeys = { allow_once: "o", allow_task: "t", allow_project: "p", deny: "d" }
class Card {
  index = 0
  page = 0
  input = new Composer()
  editing = false
  answers: string[][] = []
  selected = new Set<string>()
  sending = false
  constructor(
    readonly request?: Pending,
    readonly picker?: Picker,
  ) {}
  get question() {
    if (this.request && "questions" in this.request) return this.request.questions[this.answers.length]
  }
  get choices(): Choice[] {
    const picker = this.picker
    if (picker)
      return picker.search
        ? picker.search(this.input.text).map((value) => ({ value }))
        : rank(picker.items, this.input.text, picker.items.length)
    const r = this.request!
    if ("toolName" in r) return r.choices.map((value) => ({ value, label: "[" + hotkeys[value] + "] " + t(value) }))
    const q = this.question
    if (!q) return []
    const items: Choice[] = q.options.map((o) => ({
      value: o.value,
      label: o.label,
      hint: o.description,
      disabled: o.disabled,
    }))
    if (q.custom !== false) items.push({ value: "", label: t("custom") })
    return items
  }
  get title() {
    if (this.picker) return this.picker.title
    const r = this.request!
    if ("toolName" in r) return t("approval") + " · " + r.toolName + " · " + r.mode
    return this.sending
      ? t("working")
      : t("question") + " " + (this.answers.length + 1) + "/" + r.questions.length + " · " + this.question?.header
  }
  lines(width: number, height: number) {
    const r = this.request
    const permission = r && "toolName" in r ? r : undefined
    const q = this.question
    const hint = permission ? t("approveKeys") : q ? t(q.multiple ? "multiple" : "questionKeys") : t("choose")
    const items = this.sending ? [] : this.choices
    const preview = permission
      ? permissionPreview(permission)
      : (this.picker?.preview ?? q?.question ?? "")
    const lines = preview ? wrapCells(sanitize(preview), width) : []
    const size = Math.max(1, Math.min(items.length, 6, Math.floor(height / 2)))
    const available = Math.max(1, height - size - 3)
    this.page = Math.max(0, Math.min(this.page, Math.ceil(lines.length / available) - 1))
    const shown = lines.slice(this.page * available, (this.page + 1) * available)
    const pages =
      lines.length > available ? " · PgUp/PgDn " + (this.page + 1) + "/" + Math.ceil(lines.length / available) : ""
    return [
      truncateCells("◆ " + sanitize(this.title).replace(/\s+/g, " "), width),
      ...shown,
      ...menu(items, this.index, width, size, q?.multiple ? this.selected : undefined),
      truncateCells((this.sending ? t("working") : hint) + pages, width),
    ]
  }
}

export class Dialogs {
  private cards = new Map<string, Card>()
  private picker?: Card
  constructor(
    private sdk: OpenCorvusClient,
    private draw: () => void,
    private commit: (line: string) => void,
  ) {}
  get current(): Card | undefined {
    return this.cards.values().next().value ?? this.picker
  }
  get prompt() {
    const card = this.current
    if (card?.editing) return card.question ? t("custom") : t("feedback")
    if (card?.picker?.filter) return t("filter")
    return ""
  }
  present = (request: Pending) => {
    if (this.cards.has(request.id)) return
    const card = new Card(request)
    card.index = Math.max(
      0,
      card.choices.findIndex((c) => !c.disabled),
    )
    this.cards.set(request.id, card)
    this.draw()
  }
  remove(id: string) {
    if (this.cards.delete(id)) this.draw()
  }
  close() {
    this.picker?.picker?.finish()
    this.cards.clear()
  }
  pick = (title: string, items: Choice[], preview?: string, search?: Picker["search"]) => {
    if (this.picker) throw new Error(t("wait"))
    if (!items.length && !search) throw new Error(t("empty"))
    return new Promise<string | undefined>((resolve) => {
      this.picker = new Card(undefined, {
        title,
        items,
        preview,
        filter: !preview,
        search,
        finish: (value) => {
          this.picker = undefined
          resolve(value)
          this.draw()
        },
      })
      this.draw()
    })
  }
  async key(key: Key) {
    const card = this.current
    if (!card || card.sending) return
    const { request: r, picker } = card
    const items = card.choices
    const chosen = items[card.index]
    if (key.name === "pageUp" || key.name === "pageDown") {
      card.page += key.name === "pageUp" ? -1 : 1
      return
    }
    if (picker && key.name === "escape") return picker.finish()
    if (!card.editing && (key.name === "up" || key.name === "down" || (picker?.search && key.name === "search"))) {
      for (let n = 0; n < items.length; n++) {
        card.index = (card.index + (key.name === "up" ? -1 : 1) + items.length) % items.length
        if (!items[card.index]?.disabled) break
      }
      return
    }
    if (picker) {
      if (key.name === "enter" && chosen) return picker.finish(chosen.value)
      if (picker.filter) {
        card.input.edit(key)
        card.index = 0
      }
      return
    }
    if (!r) return
    if ("toolName" in r) {
      if (key.name === "escape") {
        if (card.editing) {
          card.editing = false
          card.input.set("")
        } else if (r.choices.includes("deny")) {
          card.index = r.choices.indexOf("deny")
          card.editing = true
        }
        return
      }
      if (card.editing && key.name !== "enter") return card.input.edit(key)
      const decision = card.editing
        ? "deny"
        : key.name === "enter"
          ? r.choices[card.index]
          : key.name === "text"
            ? r.choices.find((d) => hotkeys[d] === key.text.toLowerCase())
            : undefined
      if (!decision) return
      if (decision === "deny" && !card.editing) {
        card.index = r.choices.indexOf(decision)
        card.editing = true
        return
      }
      card.sending = true
      try {
        const result = await decide(this.sdk, r, decision, card.input.text || undefined)
        this.commit(t("decision", { tool: result.request.toolName, decision: result.decision, id: result.eventID }))
        this.remove(r.id)
      } finally {
        card.sending = false
      }
      return
    }
    const q = card.question!
    const reject = key.name === "escape"
    if (!reject) {
      if (card.editing && key.name !== "enter") return card.input.edit(key)
      if (!card.editing && (!chosen || chosen.disabled)) return
      const toggle = key.name === "text" && key.text === " "
      if (key.name !== "enter" && !toggle) return
      if (!chosen?.value && !card.editing) {
        card.editing = true
        return
      }
      const value = card.editing ? card.input.text : chosen!.value
      if (!value.trim() || q.options.some((o) => o.disabled && o.value === value)) return
      if (q.multiple && toggle) {
        if (!card.selected.delete(value)) card.selected.add(value)
        return
      }
      if (!card.selected.size || card.editing) card.selected.add(value)
      card.answers.push([...card.selected])
      if (card.answers.length < r.questions.length) {
        card.selected.clear()
        card.input.set("")
        card.editing = false
        card.index = Math.max(
          0,
          card.choices.findIndex((c) => !c.disabled),
        )
        card.page = 0
        return
      }
    }
    card.sending = true
    try {
      await answer(this.sdk, r, reject ? undefined : card.answers)
      this.commit(t(reject ? "rejected" : "answered", { id: r.id }))
      this.remove(r.id)
    } catch (error) {
      if (!reject) card.answers.pop()
      throw error
    } finally {
      card.sending = false
    }
  }
}
