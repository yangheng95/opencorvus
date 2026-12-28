import { Identifier } from "../../id/id"
import type { Session } from "@opencorvus-ai/sdk"
import { runRequest } from "../cmd/run-client"
import { runErrorObject } from "../run-error"
import type { Target } from "./target"
import { sanitize } from "../terminal/markdown"
import { UI } from "../ui"
import { language, local, t } from "../interactive/i18n"

export type Selection = {
  resume?: string
  session?: string
  continue?: boolean
  last?: boolean
  all?: boolean
  fork?: boolean
  worktree?: boolean
  requestId?: string
  title?: string
  through?: string
  before?: string
  settledOnly?: boolean
  pick?: boolean
}

export { conversationExecutionAgent as sessionAgent } from "../../chat/identity"

export function eligible(session: Pick<Session, "kind" | "parentID" | "time">) {
  return session.kind === "assistant" && !session.parentID && session.time.archived === undefined
}

type Cursor = { cursorUpdated: number; cursorSessionID: string }

export async function sessionPage(
  target: Target,
  all: boolean,
  search?: string,
  cursor?: Cursor,
  signal?: AbortSignal,
) {
  const limit = 30
  for (;;) {
    const response = await target.sdk.session.listGlobal(
      {
        roots: "true",
        archived: "false",
        limit,
        search,
        ...cursor,
        ...(!all && { directory: target.directory }),
      },
      { signal },
    )
    const rows = await runRequest("session.listGlobal", Promise.resolve(response))
    const updated = response.response?.headers.get("x-next-cursor-updated")
    const id = response.response?.headers.get("x-next-cursor-session-id")
    cursor = updated && id ? { cursorUpdated: Number(updated), cursorSessionID: id } : undefined
    const sessions = rows.filter(eligible)
    if (sessions.length || !cursor) return { sessions, cursor }
  }
}

export function sessionChoice(s: Session, state: string, now = Date.now()) {
  const seconds = (s.time.updated - now) / 1000
  const [unit, scale] =
    Math.abs(seconds) < 60
      ? (["second", 1] as const)
      : Math.abs(seconds) < 3600
        ? (["minute", 60] as const)
        : Math.abs(seconds) < 86400
          ? (["hour", 3600] as const)
          : (["day", 86400] as const)
  const age = new Intl.RelativeTimeFormat(language(), { numeric: "auto", style: "short" }).format(
    Math.round(seconds / scale),
    unit,
  )
  const activity =
    state === "streaming"
      ? local("active", "执行中")
      : state === "retry"
        ? local("retrying", "重试中")
        : state === "terminal"
          ? local("finished", "已结束")
          : local("idle", "空闲")
  return {
    value: s.id,
    label: sanitize(s.title.slice(0, 64)),
    hint: sanitize([age, activity, s.directory, s.id.slice(-8)].join(" · ")),
  }
}

export class InteractiveTerminalRequiredError extends Error {
  override readonly name = "InteractionRequired"
  readonly data: { message: string }

  constructor(message: string) {
    super(message)
    this.data = { message }
  }
}

export function requireInteractiveTerminal(
  message: string,
  streams: { stdin?: { isTTY?: boolean }; output?: { isTTY?: boolean } } = {},
): void {
  const stdin = streams.stdin ?? process.stdin
  const output = streams.output ?? process.stderr
  if (stdin.isTTY && output.isTTY) return
  throw new InteractiveTerminalRequiredError(message)
}

type Choose = (title: string, options: { value: string; label: string; hint?: string }[]) => Promise<string | undefined>
async function choose(title: string, options: Parameters<Choose>[1]) {
  requireInteractiveTerminal(
    local(
      "Interactive terminal required to select a session. Provide a session ID explicitly.",
      "选择会话需要交互式终端，请显式提供会话标识。",
    ),
  )
  const prompts = await import("@clack/prompts")
  const answer = await prompts.autocomplete({ message: title, options, output: process.stderr, maxItems: 10 })
  if (prompts.isCancel(answer)) throw new UI.CancelledError()
  return answer
}
async function query(title: string) {
  requireInteractiveTerminal(
    local(
      "Interactive terminal required to search sessions interactively. Provide a session ID explicitly.",
      "交互式搜索会话需要交互式终端，请显式提供会话标识。",
    ),
  )
  const prompts = await import("@clack/prompts")
  const text = await prompts.text({ message: title, output: process.stderr })
  if (prompts.isCancel(text)) throw new UI.CancelledError()
  return text
}

export async function pickSession(
  target: Target,
  all = false,
  signal?: AbortSignal,
  pick: Choose = choose,
  ask: (title: string) => Promise<string | undefined> = query,
) {
  let cursor: Cursor | undefined
  let search: string | undefined
  const title = local("Search all pages by title", "按标题搜索所有页")
  for (;;) {
    const page = await sessionPage(target, all, search, cursor, signal)
    if (!page.sessions.length && !search && !cursor) throw new Error(t("noSessions"))
    const states = new Map(
      await Promise.all(
        [...new Set(page.sessions.map((s) => s.directory))].map(
          async (directory) =>
            [
              directory,
              await runRequest("session.status", target.at(directory).sdk.session.status({}, { signal })),
            ] as const,
        ),
      ),
    )
    const id = await pick(search ? t("selectSession") + " · " + sanitize(search) : t("selectSession"), [
      { value: "search", label: title },
      ...page.sessions.map((s) => sessionChoice(s, states.get(s.directory)?.[s.id]?.type ?? "idle")),
      ...(page.cursor ? [{ value: "more", label: local("Next page", "下一页") }] : []),
      ...(cursor || search ? [{ value: "first", label: local("All sessions · first page", "全部会话 · 首页") }] : []),
    ])
    if (!id) return
    if (id === "more") {
      cursor = page.cursor
      continue
    }
    if (id === "search" || id === "first") {
      search = id === "first" ? "" : await ask(title)
      if (search === undefined) return
      cursor = undefined
      continue
    }
    return page.sessions.find((s) => s.id === id)
  }
}

export async function sessionTitle(options: Selection & { file?: string[]; image?: string[] }, text: string) {
  if (options.title !== "") return options.title
  const { deriveTitle, deriveFileTitle } = await import("../../title/derive")
  const { basename } = await import("node:path")
  return text.trim() ? deriveTitle(text) : deriveFileTitle(basename(options.file?.[0] ?? options.image?.[0] ?? ""))
}

export async function selectSession(
  target: Target,
  options: Selection,
  signal?: AbortSignal,
  beforeCreate?: (target: Target) => Promise<void>,
) {
  let source: Session | undefined
  const id = options.session || options.resume
  if (id && !options.all) {
    source = await runRequest("session.get", target.sdk.session.get({ sessionID: id }, { signal }))
    if (!eligible(source)) throw new Error(t("standalone"))
  } else if (options.continue || options.last || options.pick || options.all || options.resume !== undefined) {
    if (!id && (options.pick || options.resume !== undefined) && !options.last && !options.continue) {
      source = await pickSession(target, options.all, signal)
    } else {
      let cursor: Cursor | undefined
      do {
        const page = await sessionPage(target, !!options.all, undefined, cursor, signal)
        source = id ? page.sessions.find((s) => s.id === id) : page.sessions[0]
        cursor = page.cursor
      } while (!source && cursor)
    }
    if (!source) throw new Error(t(options.fork ? "noFork" : "noSessions"))
  }
  if (!source) {
    await beforeCreate?.(target)
    signal?.throwIfAborted()
    if (options.worktree) {
      const requestID = options.requestId ?? Identifier.ascending("message")
      const session = await runRequest(
        "session.provision",
        target.sdk.session.provision({ requestID, title: options.title }, { signal }),
      ).catch((cause) => {
        const error = runErrorObject(cause)
        error.data.provisionRequestID = requestID
        if (!error.data.statusCode) {
          error.data.message =
            String(error.data.message) + local(" · Retry with --request-id ", " · 重试请使用 --request-id ") + requestID
        }
        throw error
      })
      return { target: target.at(session.directory), session }
    }
    const session = await runRequest(
      "session.create",
      target.sdk.session.create(
        { kind: "assistant", title: options.title },
        options.requestId ? { signal, headers: { "x-opencorvus-request-id": options.requestId } } : { signal },
      ),
    )
    return { target: target.at(session.directory), session }
  }
  if (source.directory !== target.directory) target = target.at(source.directory)
  if (!options.fork && !options.worktree) return { target, session: source }
  await beforeCreate?.(target)
  signal?.throwIfAborted()
  const session = await runRequest(
    "session.fork",
    target.sdk.session.fork(
      {
        sessionID: source.id,
        body: {
          title: options.title,
          throughMessageID: options.through,
          messageID: options.before,
          isolation: options.worktree ? "worktree" : "shared",
          settledOnly: options.settledOnly,
        },
      },
      { signal },
    ),
  )
  return { target: target.at(session.directory), session }
}
