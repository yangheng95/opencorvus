import type { AssistantMessage, FilePartInput, Session } from "@opencorvus-ai/sdk"
import { ExitCode } from "../exit"
import { Identifier } from "../../id/id"
import { VERSION } from "../../installation/version"
import { parseModelReference } from "../../provider/model-ref"
import { runRequest } from "../cmd/run-client"
import { enqueue, interrupt } from "../execution/actions"
import { resolveRunAgent } from "../execution/agent"
import { attachments, references } from "../execution/attachments"
import { randomUUID } from "node:crypto"
import { inboxLines, inboxSequence, laneName } from "../execution/inbox"
import { Activity, reconcile, sessionOf, subscribe } from "../execution/events"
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
import { ensureProviderModel, sessionSettings } from "./onboarding"
import { contextStats, cost, identity, nextMode, slash, type Workspace } from "./slash"
import { Transcript } from "./transcript"

function errorText(cause: unknown) {
  const error = runErrorObject(cause)
  return t("error", { message: String(error.data.message ?? error.name) })
}

export async function start(options: Options) {
  const root = new AbortController()
  const interrupt = () => {
    process.exitCode = ExitCode.INTERRUPTED
    root.abort()
  }
  process.on("SIGINT", interrupt)
  process.on("SIGTERM", interrupt)
  try {
    await withTarget(options, async (initial) => {
      let args = { ...options }
      let selected = await selectSession(initial, options, root.signal, async (target) => {
        const selected = await ensureProviderModel(target, args, root.signal)
        if (args.model) args.model = selected
      })
      for (;;) {
        const { target, session } = selected
        root.signal.throwIfAborted()
        const next = await runSession(target, session, args, root.signal)
        if (!next) return
        selected = next.selected
        args = { words: [], color: args.color, ...next.preferences }
      }
    })
  } catch (error) {
    if (root.signal.aborted || runErrorObject(error).name === "UICancelledError") return
    process.stderr.write(sanitize(errorText(error)) + "\n")
    process.exitCode = ExitCode.FAILURE
  } finally {
    process.off("SIGINT", interrupt)
    process.off("SIGTERM", interrupt)
  }
}

type Switch = {
  selected: Awaited<ReturnType<typeof selectSession>>
  preferences: Pick<Workspace, "agent" | "thinking">
}
async function runSession(target: Target, session: Session, args: Options, root: AbortSignal) {
  const { sdk } = target
  const sessionID = session.id
  const request = { sessionID }
  const lifetime = new AbortController()
  const signal = AbortSignal.any([root, lifetime.signal])
  const completeSession = Promise.withResolvers<Switch | undefined>()
  const { config, modelOverride, origin } = await sessionSettings(target, sessionID, args, signal)
  const [inbox, vcs, history, catalog, files, schema, agents] = await Promise.all([
    runRequest("session.inbox.get", sdk.session.inbox.get(request, { signal })),
    runRequest("vcs.get", sdk.vcs.get({}, { signal })),
    History.open(session.projectID),
    commands(sdk, slashHelp()),
    attachments(target, args.file ?? [], args.image ?? [], signal),
    args.outputSchema ? outputSchema(args.outputSchema) : undefined,
    runRequest("app.agents", sdk.app.agents({}, { signal })),
  ])
  signal.throwIfAborted()
  const w: Workspace = {
    target,
    session,
    config,
    origin,
    agents,
    inbox,
    branch: vcs.branch,
    modelOverride,
    variant: args.variant,
    agent: (await resolveRunAgent(args.agent ?? config.default_agent)) ?? "coding",
    thinking: !!args.thinking,
    catalog,
    last: "",
  }
  const screen = new Screen(args.color)
  const transcript = new Transcript(screen, w)
  const draft = new Composer()
  const dialogs = new Dialogs(sdk, draw, transcript.print, sessionID, transcript.invocation)
  const pending = interactions(
    sdk,
    sessionID,
    signal,
    () => {},
    () => true,
    dialogs.present,
    (id, item) => {
      dialogs.remove(id)
      transcript.releaseChildTool(item)
    },
    transcript.remember,
  )
  const ready = Promise.withResolvers<void>()
  let active: AbortController | undefined
  const owned = new Set<Promise<unknown>>()
  const sequence = inboxSequence()
  const activity = new Activity()
  let reconnecting = false,
    editing = false,
    initialized = false
  let dirty = true,
    exiting = false
  let popup: { items: Choice[]; index: number; start: number; kind: string } | undefined
  let completion: AbortController | undefined
  let lastInterrupt = 0
  let lastReply: AssistantMessage | undefined
  let metrics = 0
  const busy = () => !!active || activity.busy
  const queued = () => w.inbox.nextStep.length + w.inbox.nextTurn.length
  function fail(error: unknown) {
    if (!signal.aborted) {
      transcript.print(errorText(error))
      draw()
    }
  }
  function own(promise: Promise<unknown>) {
    owned.add(promise)
    void promise.catch(fail).finally(() => {
      owned.delete(promise)
      draw()
    })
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
    const selected = await selectSession(target, selection, signal, async (next) => {
      await ensureProviderModel(next, {}, signal)
    })
    const { agent, thinking } = w
    exit({ selected, preferences: { agent, thinking } })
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
  function activityChanged() {
    if (activity.busy) draft.cancel()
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
    if (editing || !terminal.active || (!dirty && !busy() && !dialogs.current)) return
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
    const hint = reconnecting ? t("reconnecting") : !initialized ? t("starting") : busy() ? t("busy") : t("idle")
    const footer = [
      transcript.style("2", truncateCells(sanitize(stats), width)),
      transcript.style("2", truncateCells(hint, width)),
    ]
    if (busy()) live.push(transcript.style("36", "⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏"[Math.floor(Date.now() / 100) % 10] + " " + t("working")))
    if (queued()) {
      for (const line of inboxLines(w.inbox, true))
        live.push(transcript.style("2", truncateCells(sanitize(line), width)))
    }
    live.push(transcript.style("2", "─".repeat(Math.min(width, 96))))
    if (!card && popup)
      live.push(
        ...menu(
          popup.kind === "/"
            ? popup.items.map((item) => ({ ...item, label: item.label ?? "/" + item.value }))
            : popup.items,
          popup.index,
          width,
        ),
      )
    const input = dialogs.input(draft)
    const before = (dialogs.prompt ? dialogs.prompt + "  " : "") + input.before
    const ghost = !card && draft.ghost ? transcript.style("2", sanitize(draft.ghost)) : ""
    const visible = screen.draw({
      live,
      card: card?.lines(width, Math.max(4, height - 8)),
      before,
      after: sanitize(input.after) + ghost,
      footer,
    })
    if (card?.id) dialogs.markRendered(visible ? card.id : undefined)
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
  function queue(text: string, lane: "next_step" | "next_turn", extra: FilePartInput[] = []) {
    const requestID = randomUUID()
    const { agent, modelOverride, variant } = w
    return sequence(async () => {
      const files = [...extra, ...(await references(target, text))]
      const result = await enqueue(
        sdk,
        {
          sessionID,
          lane,
          requestID,
          agent,
          variant,
          model: modelOverride ? parseModelReference(modelOverride) : undefined,
          parts: [...files, ...(text ? [{ type: "text" as const, text }] : [])],
        },
        signal,
      )
      if (result.view.revision >= w.inbox.revision) w.inbox = result.view
      transcript.print(
        t("receipt", {
          lane: laneName(result.item.lane),
          position: result.position + 1,
          revision: result.view.revision,
        }) +
          " · " +
          text,
      )
      draw()
    })
  }
  async function send(text: string, command?: string, extra: FilePartInput[] = [], shell = false) {
    if (busy()) throw new Error(t("wait"))
    const controller = (active = new AbortController())
    const messageID = Identifier.ascending("message")
    const { agent, modelOverride: model, variant } = w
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
        let stopping: Promise<boolean | void> | undefined
        const cancel = () => {
          stopping = interrupt(sdk, sessionID, messageID).catch(fail)
        }
        controller.signal.addEventListener("abort", cancel, { once: true })
        try {
          const result = await runRequest(
            "session.shell",
            sdk.session.shell(
              {
                sessionID,
                messageID,
                agent,
                model: model ? parseModelReference(model) : undefined,
                command: text,
              },
              { signal: controller.signal },
            ),
          )
          transcript.snapshot(result)
          if (result.info.error) throw result.info.error
        } finally {
          controller.signal.removeEventListener("abort", cancel)
          if (stopping) {
            const stopped = await stopping
            if (stopped !== undefined) transcript.print(t(stopped ? "stopped" : "notActive"))
          }
        }
      } else {
        const reply = await turn(
          sdk,
          { sessionID, messageID, agent, model, variant, command, text, files, format: schema?.format },
          {},
          transcript.emit,
          controller.signal,
          pending,
        )
        lastReply = reply.info
        const result = finalResult(reply, schema)
        if (args.outputLastMessage)
          await saveResult(args.outputLastMessage, schema ? JSON.stringify(result) : String(result))
        if (schema) transcript.print(JSON.stringify(result))
      }
    } catch (error) {
      if (!controller.signal.aborted) throw error
      if (!shell) transcript.print(t("stopped"))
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
    draw()
  }
  async function submit(text: string, tab = false, initial?: FilePartInput[]) {
    dismiss()
    const action = instruction(text)
    if (action.kind !== "shell" && action.kind !== "slash") void history.add(text).catch(fail)
    if (initial && args.command) return send(text, args.command, initial)
    if (action.kind === "slash") {
      const run = () => control(action.name, action.args, initial)
      return action.name === "queue" ? sequence(run) : run()
    }
    if (action.kind === "shell") return send(action.command, undefined, [], true)
    if (busy()) return queue(text, tab ? "next_turn" : "next_step", initial)
    return send(text, undefined, initial)
  }
  function launch(text: string, tab = false, initial?: FilePartInput[]) {
    own(submit(text, tab, initial))
  }
  async function key(key: Key) {
    if (editing || exiting) return
    if (key.name === "clear") return screen.clear()
    if (key.name === "interrupt" || key.name === "escape") {
      if (key.name === "escape" && dialogs.current) return dialogs.key(key)
      if (key.name === "escape" && (popup || draft.ghost)) return dismiss()
      if (busy()) {
        if (active) active.abort()
        else if (activity.inputMessageID) {
          const stopped = await interrupt(sdk, sessionID, activity.inputMessageID)
          transcript.print(t(stopped ? "stopped" : "notActive"))
        } else transcript.print(t("wait"))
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
    own(key(k))
  })
  const data = (chunk: Buffer) => {
    if (!editing) input.feed(chunk)
  }
  const end = () => exit()
  signal.throwIfAborted()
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
    stream = subscribe(
      sdk,
      signal,
      async (event) => {
        if (event.type === "server.connected") {
          const { messages, status, inbox, events } = await reconcile(sdk, sessionID, signal, pending)
          if (inbox.revision >= w.inbox.revision) w.inbox = inbox
          for (const row of messages) transcript.snapshot(row)
          const tail = messages.at(-1)?.info
          if (tail?.role === "assistant") lastReply = tail
          activity.snapshot(sessionID, status, events)
          activityChanged()
          initialized = true
          ready.resolve()
          draw()
          return
        }
        await pending.observe(event)
        if (sessionOf(event) !== sessionID) return
        transcript.observe(event)
        if (event.type === "message.updated" && event.properties.info.role === "assistant") {
          lastReply = event.properties.info
          if (!lastReply.time.completed) draft.cancel()
        }
        if (event.type === "agent.execution.lifecycle" && activity.observe(event.properties)) activityChanged()
        if (event.type === "session.inbox.updated" && event.properties.view.revision >= w.inbox.revision) {
          w.inbox = event.properties.view
          if (queued()) draft.cancel()
        }
        draw()
      },
      {
        reconnect: true,
        onState(state) {
          reconnecting = state === "reconnecting"
          draw()
        },
      },
    ).catch((error) => {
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
    await Promise.allSettled([...owned, history.flush()])
    lifetime.abort()
    try {
      if (terminal.active) screen.draw()
    } finally {
      terminal.close()
    }
    await stream
  }
}
