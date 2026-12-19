import type { AssistantMessage, FilePartInput, Session, SessionStatus } from "@opencorvus-ai/sdk"
import { Identifier } from "../../id/id"
import { VERSION } from "../../installation/version"
import { parseModelReference } from "../../provider/model-ref"
import { runRequest } from "../cmd/run-client"
import { configure, enqueue, interrupt } from "../execution/actions"
import { resolveRunAgent } from "../execution/agent"
import { attachments, references } from "../execution/attachments"
import { sessionOf, subscribe } from "../execution/events"
import { interactions } from "../execution/interactions"
import type { Options } from "../execution/run"
import { selectSession, type Selection } from "../execution/session"
import { withTarget, type Target } from "../execution/target"
import { turn } from "../execution/turn"
import { finalResult, outputSchema, saveResult } from "../output/result"
import { runErrorObject } from "../run-error"
import { Input, normalize, type Key } from "../terminal/input"
import { lifecycle } from "../terminal/lifecycle"
import { sanitize } from "../terminal/markdown"
import { Screen } from "../terminal/screen"
import { truncateCells } from "../terminal/width"
import { Composer, instruction } from "./composer"
import { commands, complete, token, type Choice } from "./completion"
import { Dialogs, menu } from "./dialogs"
import { editDraft } from "./editor"
import { History } from "./history"
import { slashHelp, t } from "./i18n"
import { onboard } from "./onboarding"
import { contextStats, cost, identity, nextMode, slash, type Workspace } from "./slash"
import { Transcript } from "./transcript"

function errorText(cause: unknown) {
  const error = runErrorObject(cause)
  return t("error", { message: String(error.data.message ?? error.name) })
}

export async function start(options: Options) {
  try {
    await withTarget(options, async (initial) => {
      let selected = await selectSession(initial, options)
      let args = options
      for (;;) {
        const { target, session } = selected
        const next = await runSession(target, session, args)
        if (!next) return
        selected = next.selected
        args = { words: [], color: args.color, ...next.preferences }
      }
    })
  } catch (error) {
    if (runErrorObject(error).name === "UICancelledError") return
    process.stderr.write(sanitize(errorText(error)) + "\n")
    process.exitCode = 1
  }
}

type Switch = {
  selected: Awaited<ReturnType<typeof selectSession>>
  preferences: Pick<Workspace, "agent" | "model" | "variant" | "thinking">
}
async function runSession(target: Target, session: Session, args: Options) {
  const { sdk } = target
  const sessionID = session.id
  const request = { sessionID }
  const lifetime = new AbortController()
  const { signal } = lifetime
  const completeSession = Promise.withResolvers<Switch | undefined>()
  const project = await runRequest("config.get", sdk.config.get())
  const model = await onboard(target, args.model ?? project.model)
  const updated = await configure(sdk, sessionID, args, signal)
  const [{ config }, inbox, vcs, history, catalog, files, schema] = await Promise.all([
    updated ?? runRequest("session.config.get", sdk.session.config.get(request)),
    runRequest("session.inbox.get", sdk.session.inbox.get(request)),
    runRequest("vcs.get", sdk.vcs.get()),
    History.open(session.projectID),
    commands(sdk, slashHelp()),
    attachments(target, args.file ?? [], args.image ?? []),
    args.outputSchema ? outputSchema(args.outputSchema) : undefined,
  ])
  const w: Workspace = {
    target,
    session,
    config,
    inbox,
    branch: vcs.branch,
    model,
    variant: args.variant,
    agent: (await resolveRunAgent(args.agent)) ?? config.default_agent ?? "coding",
    thinking: !!args.thinking,
    catalog,
    last: "",
  }
  const screen = new Screen(args.color)
  const transcript = new Transcript(screen, w)
  const draft = new Composer()
  const dialogs = new Dialogs(sdk, draw, transcript.print)
  const pending = interactions(
    sdk,
    sessionID,
    signal,
    () => {},
    () => true,
    dialogs.present,
  )
  const ready = Promise.withResolvers<void>()
  let active: AbortController | undefined
  let owned: Promise<void> | undefined
  let running = false,
    editing = false,
    initialized = false
  let dirty = true,
    exiting = false
  let popup: { items: Choice[]; index: number; start: number; kind: string } | undefined
  let completion: AbortController | undefined
  let lastInterrupt = 0
  let lastReply: AssistantMessage | undefined
  let metrics = 0
  const busy = () => !!active || running
  const queued = () => w.inbox.nextStep.length + w.inbox.nextTurn.length
  function fail(error: unknown) {
    if (!signal.aborted) {
      transcript.print(errorText(error))
      draw()
    }
  }
  function exit(next?: Switch) {
    if (exiting) return
    exiting = true
    active?.abort()
    completeSession.resolve(next)
    ready.resolve()
  }
  async function open(selection: Selection) {
    if (busy()) throw new Error(t("wait"))
    const selected = await selectSession(target, selection, signal)
    const { model, agent, variant, thinking } = w
    exit({ selected, preferences: { model, agent, variant, thinking } })
  }
  function predict(trigger: "live" | "catch_up") {
    if (
      signal.aborted ||
      !initialized ||
      busy() ||
      queued() ||
      !lastReply ||
      dialogs.current ||
      draft.text ||
      !w.config.composer_predictions?.enabled
    )
      return
    void draft
      .predict(sdk, lastReply, trigger)
      .then(draw)
      .catch(() => {})
  }
  async function refresh() {
    const version = ++metrics
    const [usage, context, view] = await Promise.all([
      runRequest("session.usage", sdk.session.usage(request, { signal })),
      runRequest("session.context", sdk.session.context(request, { signal })),
      runRequest("session.inbox.get", sdk.session.inbox.get(request, { signal })),
    ])
    if (version !== metrics || signal.aborted) return
    w.usage = usage
    w.context = context
    if (view.revision >= w.inbox.revision) w.inbox = view
    draw()
  }
  function activity(status?: SessionStatus) {
    running = status?.type === "streaming" || status?.type === "retry"
    if (running) draft.cancel()
    else if (initialized && !active) {
      void refresh()
        .then(() => predict("live"))
        .catch(fail)
    }
  }
  function draw() {
    dirty = true
  }
  function render() {
    if (editing || !terminal.active || (!dirty && !busy())) return
    dirty = false
    const { width, height } = screen.terminal
    const card = dialogs.current
    const live = transcript.rows()
    const stats =
      identity(w) +
      " · " +
      contextStats(w.context).label +
      " · " +
      t("cost") +
      " " +
      cost(w.usage) +
      " · " +
      t("queued") +
      " " +
      queued()
    const hint = !initialized ? t("starting") : busy() ? t("busy") : t("idle")
    const footer = [
      transcript.style("2", truncateCells(sanitize(stats), width)),
      transcript.style("2", truncateCells(hint, width)),
    ]
    if (busy()) live.push(transcript.style("36", "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[Math.floor(Date.now() / 100) % 10] + " " + t("working")))
    live.push(transcript.style("2", "─".repeat(Math.min(width, 96))))
    if (card) live.push(...card.lines(width, Math.max(4, height - 8)))
    else if (popup)
      live.push(
        ...menu(
          popup.kind === "/"
            ? popup.items.map((item) => ({ ...item, label: item.label ?? "/" + item.value }))
            : popup.items,
          popup.index,
          width,
        ),
      )
    const input = card?.input ?? draft
    const before = (dialogs.prompt ? dialogs.prompt + "  " : "") + input.before
    const ghost = !card && draft.ghost ? transcript.style("2", sanitize(draft.ghost)) : ""
    screen.draw({ live, before, after: sanitize(input.after) + ghost, footer })
  }
  function dismiss() {
    completion?.abort()
    popup = undefined
    draft.cancel()
  }
  function changed() {
    dismiss()
    const current = token(draft.before)
    if (!current) return
    const c = (completion = new AbortController())
    void complete(sdk, current, w.catalog, c.signal)
      .then((items) => {
        if (c.signal.aborted || !items.length) return
        popup = { items, index: 0, start: current.start, kind: current.kind! }
        draw()
      })
      .catch((error) => {
        if (!c.signal.aborted) fail(error)
      })
  }
  async function edit() {
    if (editing) return
    editing = true
    dismiss()
    input.close()
    screen.draw()
    try {
      const text = await editDraft(draft.text, terminal)
      draft.set(normalize(text))
    } finally {
      editing = false
      draw()
    }
  }
  async function queue(text: string, lane: "next_step" | "next_turn", extra: FilePartInput[] = []) {
    const files = [...extra, ...(await references(target, text))]
    const result = await enqueue(
      sdk,
      {
        sessionID,
        lane,
        agent: w.agent,
        model: parseModelReference(w.model),
        variant: w.variant,
        parts: [...files, ...(text ? [{ type: "text" as const, text }] : [])],
      },
      signal,
    )
    if (result.view.revision >= w.inbox.revision) w.inbox = result.view
    transcript.print(
      t("receipt", { lane: result.item.lane, position: result.position, revision: result.view.revision }) +
        " · " +
        text,
    )
    draw()
  }
  async function send(text: string, command?: string, extra: FilePartInput[] = [], shell = false) {
    if (busy()) throw new Error(t("wait"))
    const controller = (active = new AbortController())
    const messageID = Identifier.ascending("message")
    const { agent, model, variant } = w
    lastReply = undefined
    dismiss()
    try {
      const files = shell ? [] : [...extra, ...(await references(target, text))]
      controller.signal.throwIfAborted()
      transcript.user(
        messageID,
        shell ? t("shell") + " · !" + text : command ? "/" + command + " " + text : text,
        shell,
      )
      if (shell) {
        const cancel = () => {
          void interrupt(sdk, sessionID).catch(fail)
        }
        controller.signal.addEventListener("abort", cancel, { once: true })
        try {
          const result = await runRequest(
            "session.shell",
            sdk.session.shell({
              sessionID,
              messageID,
              agent,
              model: parseModelReference(model),
              command: text,
            }),
          )
          transcript.snapshot(result)
          if (result.info.error) throw result.info.error
        } finally {
          controller.signal.removeEventListener("abort", cancel)
        }
      } else {
        const reply = await turn(
          sdk,
          { sessionID, messageID, agent, model, variant, command, text, files, format: schema?.format },
          {},
          transcript.emit,
          controller.signal,
          dialogs.present,
        )
        lastReply = reply.info
        const result = finalResult(reply, schema)
        if (args.outputLastMessage)
          await saveResult(args.outputLastMessage, schema ? JSON.stringify(result) : String(result))
        if (schema) transcript.print(JSON.stringify(result))
      }
    } catch (error) {
      if (controller.signal.aborted) transcript.print(t("stopped"))
      else throw error
    } finally {
      active = undefined
      draw()
      void refresh()
        .then(() => predict("live"))
        .catch(fail)
    }
  }
  async function control(name: string, args: string, files?: FilePartInput[]) {
    await slash(w, name, args, {
      pick: dialogs.pick,
      terminal: screen.terminal,
      busy: busy(),
      print: transcript.print,
      diff: (block) => screen.commit(block),
      clear: () => screen.clear(),
      exit: () => exit(),
      edit,
      open,
      signal,
      steer: (msg) => queue(msg, "next_step"),
      command: () => send(args, name, files),
    })
    if (name === "compact") await refresh()
    draw()
  }
  async function submit(text: string, tab = false, initial?: FilePartInput[]) {
    dismiss()
    const action = instruction(text)
    if (action.kind !== "shell" && action.kind !== "slash") void history.add(text).catch(fail)
    if (initial && args.command) return send(text, args.command, initial)
    if (action.kind === "slash") return control(action.name, action.args, initial)
    if (action.kind === "shell") return send(action.command, undefined, [], true)
    if (busy()) return queue(text, tab ? "next_turn" : "next_step", initial)
    return send(text, undefined, initial)
  }
  function launch(text: string, tab = false, initial?: FilePartInput[]) {
    const promise = submit(text, tab, initial).catch(fail).finally(draw)
    if (active && !owned) {
      owned = promise
      void promise.finally(() => {
        owned = undefined
      })
    }
  }
  async function key(key: Key) {
    if (editing || exiting) return
    if (key.name === "clear") return screen.clear()
    if (key.name === "interrupt" || key.name === "escape") {
      if (key.name === "escape" && dialogs.current) return dialogs.key(key)
      if (key.name === "escape" && (popup || draft.ghost)) return dismiss()
      if (busy()) {
        if (active) active.abort()
        else await interrupt(sdk, sessionID)
        return
      }
      if (dialogs.current) return dialogs.key({ name: "escape" })
      if (key.name === "escape") return dismiss()
      dismiss()
      if (draft.text) {
        draft.set("")
        lastInterrupt = 0
        return
      }
      if (Date.now() - lastInterrupt < 1200) return exit()
      lastInterrupt = Date.now()
      return transcript.print(t("exitHint"))
    }
    if (dialogs.current) return dialogs.key(key)
    if (key.name === "eof" && !draft.text) return exit()
    if (!initialized) return
    if (key.name === "editor") return edit()
    if (key.name === "backtab") return control("mode", nextMode(w))
    if (key.name === "search") {
      dismiss()
      const entry = await dialogs.pick(t("history"), [], undefined, (query) => history.search(query))
      if (entry) draft.set(entry)
      return
    }
    if (popup) {
      const n = popup.items.length
      if (key.name === "up" || key.name === "down") {
        popup.index = (popup.index + (key.name === "up" ? -1 : 1) + n) % n
        return
      }
      if (key.name === "tab") {
        const value = popup.items[popup.index]!.value
        const insert = popup.kind === "/" ? "/" + value + " " : "@" + (/\s/.test(value) ? '"' + value + '"' : value)
        draft.insert(insert, popup.start)
        return dismiss()
      }
    }
    if (key.name === "tab" && draft.ghost) return draft.edit(key)
    if (key.name === "enter" && draft.before.endsWith("\\")) {
      draft.edit(key)
      return changed()
    }
    if (key.name === "enter" || key.name === "tab") {
      if (!draft.text.trim() || (key.name === "tab" && !busy())) return
      const text = draft.text
      history.reset()
      draft.set("")
      launch(text, key.name === "tab")
      return
    }
    if ((key.name === "up" && draft.firstLine) || (key.name === "down" && draft.lastLine)) {
      draft.set(history.recall(key.name === "up" ? 1 : -1, draft.text))
      return dismiss()
    }
    history.reset()
    draft.edit(key)
    changed()
  }

  const input = new Input((k) => {
    void key(k).catch(fail).finally(draw)
  })
  const data = (chunk: Buffer) => {
    if (!editing) input.feed(chunk)
  }
  const end = () => exit()
  const terminal = lifecycle(end)
  let timer: ReturnType<typeof setInterval> | undefined
  let stream: Promise<void> | undefined
  try {
    process.stdout.on("resize", draw)
    process.stdin.on("data", data).on("end", end)
    screen.commit(
      transcript.style("1;36", "◆ OpenCorvus") + "  " + sanitize(VERSION) + "  ·  " + sanitize(session.title),
    )
    transcript.print(target.directory + " · " + (w.branch ?? t("branch")) + "\n" + identity(w) + "\n" + t("welcome"))
    render()
    timer = setInterval(render, 60)
    stream = subscribe(sdk, signal, async (event) => {
      if (event.type === "server.connected") {
        const [messages, status] = await Promise.all([
          runRequest("session.messages", sdk.session.messages(request, { signal })),
          runRequest("session.status", sdk.session.status({}, { signal })),
          pending.snapshot(),
        ])
        if (signal.aborted) return
        for (const row of messages) transcript.snapshot(row)
        const tail = messages.at(-1)?.info
        if (tail?.role === "assistant") lastReply = tail
        activity(status[sessionID])
        initialized = true
        ready.resolve()
        draw()
        return
      }
      if (sessionOf(event) !== sessionID) return
      transcript.observe(event)
      if (event.type === "message.updated" && event.properties.info.role === "assistant") {
        lastReply = event.properties.info
        if (!lastReply.time.completed) draft.cancel()
      }
      if (event.type === "agent.execution.lifecycle") activity(event.properties.status)
      if (event.type === "session.inbox.updated" && event.properties.view.revision >= w.inbox.revision) {
        w.inbox = event.properties.view
        if (queued()) draft.cancel()
      }
      if (
        event.type === "permission.replied" ||
        event.type === "permission.terminated" ||
        event.type === "question.replied" ||
        event.type === "question.rejected" ||
        event.type === "question.abandoned" ||
        event.type === "question.expired"
      )
        dialogs.remove(event.properties.requestID)
      await pending.observe(event)
      draw()
    }).catch((error) => {
      if (!signal.aborted) {
        fail(error)
        process.exitCode = 1
        exit()
      }
    })
    await ready.promise
    if (!exiting) {
      const text = args.command
        ? (await import("../../command")).Command.formatArguments(args.words)
        : args.words.join(" ")
      if (text || files.length || args.command) launch(text, false, files)
      else
        void refresh()
          .then(() => predict("catch_up"))
          .catch(fail)
    }
    return await completeSession.promise
  } finally {
    if (timer) clearInterval(timer)
    process.stdin.off("data", data).off("end", end)
    process.stdout.off("resize", draw)
    input.close()
    dismiss()
    dialogs.close()
    lifetime.abort()
    try {
      if (terminal.active) screen.draw()
    } finally {
      terminal.close()
    }
    await Promise.allSettled([stream, owned, history.flush()])
  }
}
