import type { OpenCorvusClient, PermissionRequest, PermissionDecision, QuestionRequest } from "@opencorvus-ai/sdk"
import { composeQuestionAnswer, type QuestionAnswer } from "@opencorvus-ai/transport-protocol"
import { redactInvocation } from "../output/tools"
import { runRequest } from "../cmd/run-client"
import type { Pending } from "../execution/interactions"
import type { Key } from "../terminal/input"
import { sanitize } from "../terminal/markdown"
import { displayWidth, truncateCells, wrapCells } from "../terminal/width"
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
export function answer(sdk: OpenCorvusClient, request: QuestionRequest, answers?: QuestionAnswer[]) {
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
function endpoint(value: unknown) {
  if (typeof value === "string") return value
  const address = record(value)
  if (!address || typeof address.hostname !== "string") return
  const scheme = typeof address.scheme === "string" ? address.scheme : ""
  const port = address.port ? String(address.port) : ""
  const standard = (scheme === "https" && port === "443") || (scheme === "http" && port === "80")
  const path = typeof address.pathname === "string" ? address.pathname : ""
  return (scheme ? scheme + "://" : "") + address.hostname + (port && !standard ? ":" + port : "") + path
}

function stripHashes(value: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !/(?:sha256|digest|grant_key)$/i.test(key)))
}
export function permissionPreview(permission: PermissionRequest, invocation?: string) {
  const details: string[] = [permission.summary]
  if (invocation) details.push(t("invocation") + ": " + invocation)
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
                const subcommand = item?.subcommand
                return [item?.executable, ...(Array.isArray(subcommand) ? strings(subcommand) : [subcommand])]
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
      ...strings([resource.url, endpoint(resource.endpoint), endpoint(resource.host)]),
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
  return redactInvocation(details.join("\n"))
}

export function menu(items: Choice[], index: number, width: number, size = 6, selected?: Set<string>) {
  const start = Math.max(0, Math.min(index - Math.floor(size / 2), items.length - size))
  const result = items.slice(start, start + size).map((item, i) => {
    const marker = start + i === index ? "› " : "  "
    const check = selected ? (selected.has(item.value) ? "[✓] " : "[ ] ") : ""
    let label = sanitize(item.label ?? item.value).replace(/\s+/gu, " ")
    if (item.disabled) {
      const suffix = " " + t("disabled")
      label = truncateCells(label, width - displayWidth(marker + check + suffix) - 1) + suffix
    }
    const line = [label, item.hint].filter(Boolean).join("  ·  ")
    return truncateCells(marker + check + sanitize(line).replace(/\s+/gu, " "), width)
  })
  return result.length ? result : [t("matches")]
}

type Picker = {
  title: string
  items: Choice[]
  finish: (value?: string) => void
  filter: boolean
  preview?: string | ((index: number, width: number) => string)
  search?: (query: string) => string[]
}
const hotkeys = { allow_once: "o", allow_task: "t", allow_project: "p", deny: "d" }
class Card {
  index = 0
  page = 0
  private preview?: { width: number; index: number; rows: string[] }
  input = new Composer(false)
  editing = false
  answers: QuestionAnswer[] = []
  selected = new Set<string>()
  sending = false
  constructor(
    readonly request?: Pending,
    readonly picker?: Picker,
    readonly context?: () => { origin: string; invocation?: string },
  ) {}
  get id() {
    return this.request?.id
  }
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
    if ("toolName" in r)
      return t("approval") + " · " + [r.toolName, r.providerKind, r.effectClass, r.mode].filter(Boolean).join(" · ")
    return this.sending
      ? t("working")
      : t("question") + " " + (this.answers.length + 1) + "/" + r.questions.length + " · " + this.question?.header
  }
  lines(width: number, height: number) {
    const r = this.request
    const permission = r && "toolName" in r ? r : undefined
    const q = this.question
    const context = this.context?.()
    const deadline = r && "questions" in r ? (r.automatic ?? r.expiry) : undefined
    const countdown =
      deadline && r && "questions" in r
        ? t(r.automatic ? "automatic" : "expires", {
            s: Math.max(0, Math.ceil((deadline.timeExpires - Date.now()) / 1000)),
          })
        : ""
    const hint = this.editing
      ? t("editKeys")
      : permission
        ? permission.choices.includes("deny")
          ? t("approveKeys")
          : t("selectKeys")
        : q
          ? t(q.multiple ? "multiple" : "questionKeys")
          : t("choose")
    const items = this.sending ? [] : this.choices
    const preview = permission
      ? permissionPreview(permission, context?.invocation)
      : (this.picker?.preview ?? q?.question ?? "")
    let lines: string[]
    const paging = typeof preview === "function"
    if (paging) {
      if (this.preview?.width !== width || this.preview.index !== this.index) {
        this.preview = { width, index: this.index, rows: wrapCells(preview(this.index, width), width) }
        this.page = 0
      }
      lines = this.preview.rows
    } else lines = preview ? wrapCells(sanitize(preview).replaceAll("\t", "    "), width) : []
    const size = paging ? 0 : Math.max(1, Math.min(items.length, 6, Math.floor(height / 2)))
    const source = [context?.origin, countdown].filter(Boolean).join(" · ")
    const available = Math.max(1, height - size - (source ? 3 : 2))
    this.page = Math.max(0, Math.min(this.page, Math.ceil(lines.length / available) - 1))
    const shown = lines.slice(this.page * available, (this.page + 1) * available)
    const pages =
      lines.length > available ? "PgUp/PgDn " + (this.page + 1) + "/" + Math.ceil(lines.length / available) : ""
    const heading = paging ? "[" + (this.index + 1) + "/" + items.length + "] " + items[this.index]?.label : this.title
    return [
      ...(source ? [truncateCells(sanitize(source), width)] : []),
      truncateCells("◆ " + sanitize(heading).replace(/\s+/g, " "), width),
      ...shown,
      ...(paging ? [] : menu(items, this.index, width, size, q?.multiple ? this.selected : undefined)),
      truncateCells((pages ? pages + " · " : "") + (this.sending ? t("working") : paging ? t("pager") : hint), width),
    ]
  }
}

export class Dialogs {
  private cards = new Map<string, Card>()
  private picker?: Card
  private renderedRequestID?: string
  private closed = false
  constructor(
    private sdk: OpenCorvusClient,
    private draw: () => void,
    private commit: (line: string) => void,
    private rootSessionID: string,
    private invocation: (permission: PermissionRequest) => string | undefined,
  ) {}
  get current(): Card | undefined {
    return this.cards.values().next().value ?? this.picker
  }
  input(draft: Composer) {
    return this.current?.input ?? draft
  }
  get armed() {
    return !!this.current?.id && this.renderedRequestID === this.current.id
  }
  markRendered(id: string | undefined) {
    this.renderedRequestID = this.current?.id === id ? id : undefined
  }
  get prompt() {
    const card = this.current
    if (card?.editing) return card.question ? t("custom") : t("feedback")
    if (card?.picker?.filter) return t("filter")
    return ""
  }
  present = (request: Pending) => {
    if (this.closed || this.cards.has(request.id)) return
    const card = new Card(request, undefined, () => ({
      origin: [
        this.cards.size > 1 && "[1/" + this.cards.size + "]",
        request.sessionID !== this.rootSessionID && t("child", { id: request.sessionID }),
      ]
        .filter(Boolean)
        .join(" · "),
      invocation: "toolName" in request ? this.invocation(request) : undefined,
    }))
    card.index = Math.max(
      0,
      card.choices.findIndex((c) => !c.disabled),
    )
    this.cards.set(request.id, card)
    this.draw()
  }
  remove = (id: string) => {
    if (this.renderedRequestID === id) this.renderedRequestID = undefined
    if (this.cards.delete(id)) this.draw()
  }
  close() {
    this.closed = true
    this.renderedRequestID = undefined
    this.picker?.picker?.finish()
    this.cards.clear()
  }
  pick = (title: string, items: Choice[], preview?: Picker["preview"], search?: Picker["search"]) => {
    if (this.closed) return Promise.resolve(undefined)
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
    if (!card || card.sending || (card.request && !this.armed)) return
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
        this.commit(t("decision", { tool: result.request.toolName, decision: t(result.decision), id: result.eventID }))
        this.remove(r.id)
      } finally {
        card.sending = false
      }
      return
    }
    const q = card.question!
    if (key.name === "escape" && card.editing) {
      card.editing = false
      card.input.set("")
      return
    }
    const reject = key.name === "escape"
    if (!reject) {
      if (card.editing && key.name !== "enter") return card.input.edit(key)
      if (!card.editing && (!chosen || chosen.disabled)) return
      const toggle = q.multiple && key.name === "text" && key.text === " " && !!chosen?.value
      if (key.name !== "enter" && !toggle) return
      if (!chosen?.value && !card.editing) {
        card.editing = true
        return
      }
      const value = card.editing ? card.input.text : chosen!.value
      if (!value.trim() || (!card.editing && q.options.some((o) => o.disabled && o.value === value))) return
      if (q.multiple && toggle) {
        if (!card.selected.delete(value)) card.selected.add(value)
        return
      }
      if (!card.selected.size && !card.editing) card.selected.add(value)
      card.answers.push(composeQuestionAnswer(q.options, [...card.selected], card.editing ? value : ""))
      if (card.answers.length < r.questions.length) {
        this.renderedRequestID = undefined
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
      if (!reject) {
        card.answers.pop()
        if (!q.multiple) card.selected.clear()
      }
      throw error
    } finally {
      card.sending = false
    }
  }
}
