import type { Session } from "@opencorvus-ai/sdk"
import { runRequest } from "../cmd/run-client"
import type { Target } from "./target"
import { sanitize } from "../terminal/markdown"
import { t } from "../interactive/i18n"

export type Selection = {
  session?: string
  continue?: boolean
  last?: boolean
  all?: boolean
  fork?: boolean
  worktree?: boolean
  title?: string
  through?: string
  before?: string
  settledOnly?: boolean
  pick?: boolean
}

export function eligible(session: Pick<Session, "kind" | "parentID" | "time">) {
  return session.kind === "assistant" && !session.parentID && session.time.archived === undefined
}

export async function candidates(target: Target, all = false, signal?: AbortSignal) {
  const sessions: Session[] = []
  let cursor: { cursorUpdated: number; cursorSessionID: string } | undefined
  // The global projection has a stable compound cursor. Keep walking past
  // pages full of Task and Mission roots before offering a selection.
  for (;;) {
    const page = await runRequest(
      "session.listGlobal",
      target.sdk.session.listGlobal(
        {
          roots: "true",
          archived: "false",
          limit: 200,
          ...cursor,
          ...(!all && { directory: target.directory }),
        },
        { signal },
      ),
    )
    sessions.push(...page.filter(eligible))
    const last = page.at(-1)
    if (!last || page.length < 200) return sessions
    cursor = { cursorUpdated: last.time.updated, cursorSessionID: last.id }
  }
}

async function pick(sessions: Session[]) {
  const prompts = await import("@clack/prompts")
  const selected = await prompts.autocomplete({
    message: t("selectSession"),
    options: sessions.map((s) => ({
      value: s.id,
      label: sanitize(s.title),
      hint: sanitize(s.directory + " · " + s.id),
    })),
    output: process.stderr,
  })
  if (prompts.isCancel(selected)) throw new Error(t("cancelled"))
  return sessions.find((s) => s.id === selected)!
}

export async function selectSession(
  target: Target,
  options: Selection,
  signal?: AbortSignal,
  beforeCreate?: (target: Target) => Promise<void>,
) {
  let source: Session | undefined
  if (options.continue || options.last || options.pick || options.all) {
    const choices = await candidates(target, options.all, signal)
    source = options.session
      ? choices.find((s) => s.id === options.session)
      : options.pick && !options.last && !options.continue && choices.length
        ? await pick(choices)
        : choices[0]
    if (!source) throw new Error(t(options.fork ? "noFork" : "noSessions"))
    if (options.all || source.directory !== target.directory) target = target.at(source.directory)
  } else if (options.session) {
    source = await runRequest("session.get", target.sdk.session.get({ sessionID: options.session }, { signal }))
    if (!eligible(source)) throw new Error(t("standalone"))
    if (source.directory !== target.directory) target = target.at(source.directory)
  }
  if (!source) {
    await beforeCreate?.(target)
    signal?.throwIfAborted()
    const session = await runRequest(
      "session.create",
      target.sdk.session.create({ kind: "assistant", title: options.title }, { signal }),
    )
    return { target, session }
  }
  if (!options.fork && !options.worktree) return { target, session: source }
  const session = await runRequest(
    "session.fork",
    target.sdk.session.fork(
      {
        sessionID: source.id,
        title: options.title,
        throughMessageID: options.through,
        messageID: options.before,
        isolation: options.worktree ? "worktree" : "shared",
        settledOnly: options.settledOnly,
      },
      { signal },
    ),
  )
  return { target: target.at(session.directory), session }
}
