import { ApiError, apiJson, type ApiAuthority } from "./api"
import { directoryScopedPath } from "./task-path"
import { t } from "../utils/i18n"
import type { ComposerLocalCommandKind } from "../utils/composer-command"
import type { ConversationExperience } from "../store/conversation-session"

interface ServerSlashCommandArgument {
  name: string
  description?: string
  required?: boolean
}

export interface ServerSlashCommand {
  name: string
  description?: string
  builtin?: boolean
  hints: string[]
  arguments?: ServerSlashCommandArgument[]
}

export type ComposerSlashOptionSource = "local" | "command" | "mcp"

export interface ComposerSlashOption {
  key: string
  name: string
  source: ComposerSlashOptionSource
  builtin?: boolean
  description?: string
  hints: string[]
  argumentHint?: string
  hasRequiredArguments: boolean
  searchText: string
}

export interface ComposerSlashQuery {
  start: number
  end: number
  query: string
}

export type ComposerCommandErrorCode =
  | "not_found"
  | "missing_required"
  | "invalid"
  | "projection_changed"
  | "unavailable"
  | "source_required"
  | "chat_required"
  | "compact_unavailable"
  | "failed"

export class ComposerCommandError extends Error {
  readonly code: ComposerCommandErrorCode
  readonly command: string
  readonly missing: readonly string[]
  readonly rawMessage: string

  constructor(input: {
    code: ComposerCommandErrorCode
    command: string
    message: string
    missing?: readonly string[]
    cause?: unknown
  }) {
    super(input.message, input.cause !== undefined ? { cause: input.cause } : undefined)
    this.name = "ComposerCommandError"
    this.code = input.code
    this.command = input.command
    this.missing = input.missing ?? []
    this.rawMessage = input.message
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

function formatServerArgumentHint(command: ServerSlashCommand): { hint?: string; required: boolean } {
  if (command.arguments && command.arguments.length > 0) {
    const tokens = command.arguments.map((arg) => (arg.required ? `<${arg.name}>` : `[${arg.name}]`))
    return {
      hint: tokens.join(" "),
      required: command.arguments.some((arg) => arg.required),
    }
  }
  if (command.hints.length > 0) {
    return {
      hint: command.hints.join(" "),
      required: false,
    }
  }
  return { required: false }
}

/** Detect an active leading `/command` token at the caret before any argument whitespace. */
export function findComposerSlashQuery(text: string, caret: number): ComposerSlashQuery | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, safeCaret)
  if (before.includes("\n") || before.includes("\r")) return null
  const match = /^([ \t]*)\/([^\s]*)$/.exec(before)
  if (!match) return null
  const query = match[2] ?? ""
  if (query.startsWith("/")) return null
  const start = match[1]!.length
  let end = safeCaret
  while (end < text.length && !/\s/.test(text[end]!)) {
    end += 1
  }
  return { start, end, query }
}

export function composerSlashQueryKey(query: ComposerSlashQuery): string {
  return `${query.start}:${query.end}:${query.query}`
}

/** Single source of truth for whether pressing Enter on the highlighted slash
 *  option executes immediately vs. completes the command token into the draft. */
export function slashOptionRunsOnEnter(
  option: Pick<ComposerSlashOption, "name" | "hints" | "hasRequiredArguments"> | undefined,
  query: Pick<ComposerSlashQuery, "query"> | null | undefined,
): boolean {
  return Boolean(
    option &&
      query &&
      query.query === option.name &&
      option.hints.length === 0 &&
      !option.hasRequiredArguments,
  )
}

function localizedSlashCommandDescription(
  option: Pick<ComposerSlashOption, "name" | "source" | "builtin" | "description">,
  translate: typeof t = t,
): string | undefined {
  if (option.source === "command" && option.builtin === true) {
    if (option.name === "init") return translate("chat.command.builtin_init")
    if (option.name === "review") return translate("chat.command.builtin_review")
  }
  return option.description
}

export function buildComposerSlashOptions(input: {
  local: ReadonlyArray<{ name: ComposerLocalCommandKind; description: string; argumentHint?: string }>
  server: readonly ServerSlashCommand[]
  translate?: typeof t
}): ComposerSlashOption[] {
  const seen = new Set<string>()
  const options: ComposerSlashOption[] = []

  for (const command of input.server) {
    const name = command.name.trim()
    if (!name || seen.has(name)) continue
    seen.add(name)
    const source: ComposerSlashOptionSource = command.arguments !== undefined ? "mcp" : "command"
    const argMeta = formatServerArgumentHint(command)
    const builtin = source === "command" && command.builtin === true ? true : undefined
    const description = localizedSlashCommandDescription({
      name, source, builtin, description: command.description?.trim() || undefined,
    }, input.translate)
    options.push({
      key: `${source}:${name}`,
      name,
      source,
      ...(builtin ? { builtin } : {}),
      description,
      hints: [...command.hints],
      argumentHint: argMeta.hint,
      hasRequiredArguments: argMeta.required,
      searchText: `/${name} ${description ?? ""} ${argMeta.hint ?? ""}`.trim(),
    })
  }

  for (const command of input.local) {
    if (seen.has(command.name)) continue
    seen.add(command.name)
    options.push({
      key: `local:${command.name}`,
      name: command.name,
      source: "local",
      description: command.description,
      hints: [],
      argumentHint: command.argumentHint,
      hasRequiredArguments: false,
      searchText: `/${command.name} ${command.description}`.trim(),
    })
  }

  return options
}

export function filterComposerSlashOptions(
  query: string,
  options: readonly ComposerSlashOption[],
): ComposerSlashOption[] {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return [...options]

  const ranked = options
    .map((option, index) => {
      const name = option.name.toLowerCase()
      const description = (option.description ?? "").toLowerCase()
      let rank = 4
      if (name === normalized) rank = 0
      else if (name.startsWith(normalized)) rank = 1
      else if (name.includes(normalized)) rank = 2
      else if (description.includes(normalized)) rank = 3
      return { option, index, rank }
    })
    .filter((entry) => entry.rank < 4)
    .sort((left, right) => left.rank - right.rank || left.index - right.index)

  return ranked.map((entry) => entry.option)
}

export function applyComposerSlashOption(
  text: string,
  query: ComposerSlashQuery,
  option: ComposerSlashOption,
): { text: string; caret: number } {
  const before = text.slice(0, query.start)
  const after = text.slice(query.end)
  const hasTrailingSpace = after.length > 0 && /^\s/.test(after)
  const inserted = `/${option.name}${hasTrailingSpace ? "" : " "}`
  const next = `${before}${inserted}${after}`
  const caret = before.length + inserted.length + (hasTrailingSpace ? 1 : 0)
  return { text: next, caret }
}

function normalizeServerSlashCommand(raw: unknown): ServerSlashCommand | null {
  const obj = asRecord(raw)
  if (!obj || typeof obj.name !== "string") return null
  const name = obj.name.trim()
  if (!name) return null
  const description = typeof obj.description === "string" && obj.description.trim() ? obj.description.trim() : undefined
  const hints = Array.isArray(obj.hints)
    ? obj.hints.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
    : []
  const args = Array.isArray(obj.arguments)
    ? obj.arguments
        .map((item) => {
          const entry = asRecord(item)
          if (!entry || typeof entry.name !== "string" || !entry.name.trim()) return null
          return {
            name: entry.name.trim(),
            ...(typeof entry.description === "string" && entry.description.trim()
              ? { description: entry.description.trim() }
              : {}),
            ...(typeof entry.required === "boolean" ? { required: entry.required } : {}),
          }
        })
        .filter((item): item is ServerSlashCommandArgument => item !== null)
    : undefined
  return {
    name,
    ...(description ? { description } : {}),
    ...(obj.builtin === true ? { builtin: true } : {}),
    hints,
    ...(args !== undefined ? { arguments: args } : {}),
  }
}

export async function loadServerSlashCommands(
  directory: string,
  experience: ConversationExperience,
  authority?: ApiAuthority,
): Promise<ServerSlashCommand[]> {
  const trimmed = directory.trim()
  if (!trimmed) return []
  const response = await apiJson<unknown>(
    directoryScopedPath(`command?catalog=true&experience=${experience}`, trimmed, "command catalog"),
    { authority },
  )
  if (!Array.isArray(response)) return []
  return response
    .map(normalizeServerSlashCommand)
    .filter((item): item is ServerSlashCommand => item !== null)
}

export function requireServerSlashCommand(catalog: readonly ServerSlashCommand[], name: string) {
  if (catalog.some((entry) => entry.name === name)) return
  throw new ComposerCommandError({ code: "not_found", command: name, message: `Command not found: ${name}` })
}

export function classifyComposerCommandError(command: string, error: unknown): ComposerCommandError {
  if (error instanceof ComposerCommandError) return error
  if (error instanceof ApiError) {
    const body = asRecord(error.body)
    const name = typeof body?.name === "string" ? body.name : ""
    const data = asRecord(body?.data)
    const message = typeof data?.message === "string" && data.message.trim() ? data.message.trim() : error.summary
    if (name === "NotFoundError" && error.status === 404) {
      return new ComposerCommandError({
        code: "not_found",
        command,
        message,
        cause: error,
      })
    }
    if (name === "CommandArgumentsError") {
      const reason = data?.reason === "missing_required" ? "missing_required" : "invalid"
      const missing = Array.isArray(data?.missing)
        ? data.missing.filter((item): item is string => typeof item === "string" && item.trim().length > 0)
        : []
      return new ComposerCommandError({
        code: reason,
        command,
        missing,
        message,
        cause: error,
      })
    }
    if (name === "CommandProjectionChangedError") {
      return new ComposerCommandError({
        code: "projection_changed",
        command,
        message,
        cause: error,
      })
    }
    return new ComposerCommandError({
      code: "failed",
      command,
      message,
      cause: error,
    })
  }
  const message = error instanceof Error && error.message ? error.message : String(error)
  return new ComposerCommandError({
    code: "failed",
    command,
    message,
    cause: error,
  })
}

export function formatComposerCommandError(error: ComposerCommandError): string {
  const commandLabel = `/${error.command}`
  switch (error.code) {
    case "not_found":
      return t("chat.command.error_not_found", { command: commandLabel })
    case "missing_required":
      return t("chat.command.error_missing_required", {
        command: commandLabel,
        missing: error.missing.join(", "),
      })
    case "invalid":
      if (error.rawMessage.includes("expanded to empty content")) {
        return t("chat.command.error_empty_expansion", { command: commandLabel })
      }
      return t("chat.command.error_invalid_arguments", {
        command: commandLabel,
        reason: error.rawMessage,
      })
    case "projection_changed":
      return t("chat.command.error_projection_changed", { command: commandLabel })
    case "unavailable":
      return t("chat.command.error_unavailable", { command: commandLabel })
    case "source_required":
      return t("side_chat.source_required")
    case "chat_required":
      return t("fork.error.chat_required")
    case "compact_unavailable":
      return t("chat.compact.unavailable")
    default:
      return error.rawMessage
  }
}
