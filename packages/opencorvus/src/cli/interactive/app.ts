import { setTimeout as delay } from "node:timers/promises"
import type { AssistantMessage, FilePartInput, Session } from "@opencorvus-ai/sdk"
import { ExitCode } from "../exit"
import { Identifier } from "../../id/id"
import { VERSION } from "../../installation/version"
import { parseModelReference } from "../../provider/model-ref"
import { runRequest } from "../cmd/run-client"
import { enqueue, interrupt, interruptionMessage, validateSubmission } from "../execution/actions"
import { resolveRunAgent } from "../execution/agent"
import { attachments, droppedFile, prepareInput, uploadBufferAttachments } from "../execution/attachments"
import { randomUUID } from "node:crypto"
import { inboxLines, inboxSequence, laneName } from "../execution/inbox"
import { Activity, reconcile, sessionOf, subscribe } from "../execution/events"
import { interactions } from "../execution/interactions"
import type { Options } from "../execution/run"
import { resolveReview, reviewSummary } from "../execution/review"
import { sessionAgent, sessionTitle, selectSession, type Selection } from "../execution/session"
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
import { acceptCompletion, commands, complete, token, type Popup } from "./completion"
import { Dialogs, menu } from "./dialogs"
import { editDraft, readClipboardImage } from "./editor"
import { History } from "./history"
import { local, slashHelp, t } from "./i18n"
import { connectProvider, ensureProviderModel, sessionSettings } from "./onboarding"
import { identity, nextPreset, slash, type Workspace } from "./slash"
import { paint } from "../terminal/theme"
import { checklist, statusBar } from "./status"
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
      validateSubmission(options.command, options.outputSchema)
      const comparison = options.review && (await resolveReview(initial, options.review, root.signal))
      if (comparison) process.stderr.write(reviewSummary(comparison) + "\n")
      const prompt = options.words.join(" ")
      let args: Options = {
        ...options,
        title: await sessionTitle(options, prompt),
        words: comparison ? [JSON.stringify({ ...comparison, focus: prompt })] : options.words,
      }
      let selected = await selectSession(initial, args, root.signal, async (target) => {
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

export function preferences(w: Workspace, args: Options, theme: Screen["theme"]) {
  return {
    agent: sessionAgent(w.session) ? args.agent : w.agent,
    thinking: w.thinking,
    model: w.modelOverride,
    variant: w.variant,
    theme,
    outputSchema: args.outputSchema,
    outputLastMessage: args.outputLastMessage,
  }
}

type Switch = {
  selected: Awaited<ReturnType<typeof selectSession>>
  preferences: ReturnType<typeof preferences>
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
    commands(sdk, slashHelp(), signal),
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
    agent: sessionAgent(session) ?? (await resolveRunAgent(args.agent ?? config.default_agent)) ?? "coding",
    thinking: !!args.thinking,
    catalog,
    last: "",
  }
  const screen = new Screen(args.color)
  screen.theme = args.theme ?? "auto"
  const transcript = new Transcript(screen, w)
  const draft = new Composer()
  const dialogs = new Dialogs(sdk, draw, transcript.print, sessionID, transcript.invocation)
  const pending = interactions(
    sdk,
    sessionID,
    signal,
    () => {},
    () => true,
    (request) => {
      dialogs.present(request)
      terminal.bell()
    },
    (id, item) => {
      dialogs.remove(id)
      transcript.releaseChildTool(item)
    },
    transcript.remember,
  )
  const ready = Promise.withResolvers<void>()
  let sidePreview = ""
  let sideTurn: AbortController | undefined
  let active: AbortController | undefined
  const owned = new Set<Promise<unknown>>()
  const sequence = inboxSequence()
  const activity = new Activity()
  let reconnecting = false,
    editing = false,
    initialized = false
  let dirty = true,
    exiting = false
  let importing: Promise<void> | undefined
  let popup: Popup | undefined
  let searching = false
  let shortcuts = false
  let lastEscape = 0
  let catalogVersion = 0
  let workingSince: number | undefined
  let completion: AbortController | undefined
  let lastInterrupt = 0
  let lastReply: AssistantMessage | undefined
  let metrics = 0
  const busy = () => !!active || activity.busy
  const queued = () => w.inbox.nextStep.length + w.inbox.nextTurn.length
  function fail(error: unknown) {
    if (!signal.aborted && runErrorObject(error).name !== "UICancelledError") {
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
    lifetime.abort()
    dismiss()
    active?.abort()
    sideTurn?.abort()
    completeSession.resolve(next)
    ready.resolve()
  }
  async function open(selection: Selection) {
    if (busy()) throw new Error(t("wait"))
    const selected = await selectSession(target, selection, signal, async (next) => {
      await ensureProviderModel(next, { model: w.modelOverride }, signal)
    })
    exit({ selected, preferences: preferences(w, args, screen.theme) })
  }
  function predict(trigger: "live" | "catch_up") {
    if (
      signal.aborted ||
      !initialized ||
      busy() ||
      queued() ||
      !lastReply ||
      dialogs.current ||
      !draft.empty ||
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
    if (activity.busy) {
      transcript.begin(activity.inputMessageID ?? null)
      draft.cancel()
    } else if (initialized && !active) {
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
    const format = screen.terminal
    const { width } = format
    const now = Date.now()
    const card = dialogs.current
    const working = busy()
    if (working) workingSince ??= now
    else if (workingSince !== undefined) {
      if (now - workingSince > 10000) terminal.bell()
      workingSince = undefined
    }
    terminal.status(card?.request ? "attention" : working ? "busy" : "idle")
    const live = transcript.rows()
    if (sidePreview) live.push("/btw · " + sanitize(sidePreview))
    const connection = reconnecting ? "reconnecting" : !initialized ? "starting" : "connected"
    const stats = statusBar(w, format, connection, working ? transcript.telemetry?.summary(now) : undefined)
    const hint = (working ? t("busy") : t("idle")) + (format.columns >= 140 ? "  ·  " + t("wideKeys") : "")
    const footer = [stats, paint(format, "muted", truncateCells(hint, width))]
    if (queued()) {
      for (const line of inboxLines(w.inbox, true))
        live.push(paint(format, "muted", truncateCells(sanitize(line), width)))
    }
    if (!card && (w.showTodos ?? transcript.todos.length > 0)) live.push(...checklist(transcript.todos, format))
    if (working && transcript.telemetry) live.push(transcript.telemetry.line(activity.status, format, now))
    if (!card && searching) live.push(paint(format, "muted", t("searching")))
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
    const display = input.display
    const before = (dialogs.prompt ? dialogs.prompt + "  " : "") + display.before
    const ghost = !card && draft.ghost ? paint(format, "muted", sanitize(draft.ghost)) : ""
    const visible = screen.draw({
      live,
      card: card ? (columns, rows) => card.lines(columns, rows) : shortcuts ? t("shortcuts").split("\n") : undefined,
      chips: card ? undefined : display.chips,
      before,
      after: sanitize(display.after) + ghost,
      footer,
    })
    if (card?.id) dialogs.markRendered(visible ? card.id : undefined)
  }
  function dismiss() {
    completion?.abort()
    searching = false
    popup = undefined
    draft.cancel()
  }
  function changed() {
    dismiss()
    const current = token(draft.text, draft.cursor)
    if (!current) return
    const c = (completion = new AbortController())
    searching = current.kind === "@"
    const lookup = async () => {
      if (current.kind === "@" && target.remote) await delay(70, undefined, { signal: c.signal })
      const items = await complete(sdk, current, w.catalog, c.signal)
      if (!c.signal.aborted && items.length) popup = { ...current, items, index: 0, navigated: false }
    }
    void lookup()
      .catch((error) => {
        if (!c.signal.aborted) fail(error)
      })
      .finally(() => {
        if (!c.signal.aborted) {
          searching = false
          draw()
        }
      })
  }
  let settingsVersion = 0
  async function refreshSettings() {
    const version = ++settingsVersion
    const [settings, agents] = await Promise.all([
      runRequest("session.config.get", sdk.session.config.get(request, { signal })),
      runRequest("app.agents", sdk.app.agents({}, { signal })),
    ])
    if (version !== settingsVersion || signal.aborted) return
    Object.assign(w, settings, { agents })
    draw()
  }
  async function refreshCatalog() {
    const version = ++catalogVersion
    const items = await commands(sdk, slashHelp(), signal)
    if (version !== catalogVersion || signal.aborted) return
    w.catalog = items
    if (popup?.kind === "/") changed()
    draw()
  }
  // Serialize only asynchronous document imports. In particular, never hold
  // an input lock while waiting for a picker or a server response.
  function importDraft(work: Promise<void>) {
    const done = () => {
      importing = undefined
    }
    importing = work.then(done, done)
    return work
  }
  async function edit(action: "editor" | "expand" | "paste" = "editor", args?: string) {
    if (editing) return
    dismiss()
    if (args !== undefined) {
      if (draft.empty && args) draft.set(args)
      else draft.prepareEdit()
    }
    if (action === "expand") return draft.expandPaste()
    if (action === "paste") {
      return importDraft(
        readClipboardImage().then((image) => {
          if (image) draft.attach({ kind: "image", ...image })
          else transcript.print(t("noImage"))
        }),
      )
    }
    editing = true
    input.close()
    await screen.flush()
    try {
      const text = await editDraft(draft.materialize(), terminal, undefined, signal)
      draft.replace(0, draft.text.length, normalize(text))
    } finally {
      editing = false
      draw()
    }
  }
  type Delivery = { files: typeof draft.attachments; accepted: () => void }
  async function parts(text: string, extra: FilePartInput[], delivery: Delivery | undefined, signal: AbortSignal) {
    const result = (await prepareInput(target, text, extra)).files
    for (const file of delivery?.files ?? []) {
      const added =
        file.kind === "image"
          ? await uploadBufferAttachments(target, [file], signal)
          : await attachments(target, [file.path], [], signal)
      result.push(...added)
    }
    return result
  }
  function queue(text: string, lane: "next_step" | "next_turn", extra: FilePartInput[] = [], delivery?: Delivery) {
    const requestID = randomUUID()
    const { agent, modelOverride, variant } = w
    return sequence(async () => {
      const files = await parts(text, extra, delivery, signal)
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
        root,
      )
      delivery?.accepted()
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
  async function send(text: string, command?: string, extra: FilePartInput[] = [], shell = false, delivery?: Delivery) {
    if (busy()) throw new Error(t("wait"))
    validateSubmission(command, schema)
    const controller = (active = new AbortController())
    const messageID = Identifier.ascending("message")
    transcript.begin(messageID)
    let reported: unknown
    const receipt = (row: Parameters<Transcript["snapshot"]>[0]) => {
      transcript.snapshot(row)
      if (row.info.role === "assistant") reported = row.info.error
    }
    const { agent, modelOverride: model, variant } = w
    lastReply = undefined
    dismiss()
    try {
      const files = shell ? [] : await parts(text, extra, delivery, controller.signal)
      controller.signal.throwIfAborted()
      transcript.user(
        messageID,
        shell ? t("shell") + " · !" + text : command ? "/" + command + " " + text : text,
        shell,
      )
      if (shell) {
        let stopping: ReturnType<typeof interrupt> | undefined
        const cancel = () => {
          stopping = interrupt(sdk, sessionID, messageID)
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
          delivery?.accepted()
          receipt(result)
          if (result.info.error) throw result.info.error
        } finally {
          controller.signal.removeEventListener("abort", cancel)
          if (stopping) {
            const stopped = await stopping
            transcript.print(interruptionMessage(stopped))
          }
        }
      } else {
        const reply = await turn(
          sdk,
          { sessionID, messageID, agent, model, variant, command, text, files, format: schema?.format },
          {},
          transcript.emit,
          controller.signal,
          { waiting: pending.waiting, receipt },
          delivery?.accepted,
        )
        lastReply = reply.info
        const result = finalResult(reply, schema)
        if (args.outputLastMessage)
          await saveResult(args.outputLastMessage, schema ? JSON.stringify(result) : String(result))
        if (schema) transcript.print(JSON.stringify(result))
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        terminal.status("error")
        if (reported && error === reported) return
        throw error
      }
      if (!shell) transcript.print(String(runErrorObject(error).data.message))
      if (delivery && !exiting) throw error
    } finally {
      active = undefined
      draw()
      void refresh()
        .then(() => predict("live"))
        .catch(fail)
    }
  }
  async function control(name: string, args: string, files?: FilePartInput[], delivery?: Delivery) {
    await slash(w, name, args, {
      pick: dialogs.pick,
      terminal: screen.terminal,
      busy: busy() || !!sideTurn,
      sideBusy: !!sideTurn,
      print: transcript.print,
      applyTheme: (theme) => {
        screen.theme = theme
      },
      reveal: transcript.reveal,
      inspect: transcript.inspect,
      rename: (session) => terminal.setTitle(target.directory + " · " + session.title),
      login: async () => {
        editing = true
        input.close()
        try {
          await screen.flush()
          terminal.suspend()
          await connectProvider(target, signal)
        } finally {
          terminal.resume()
          editing = false
          draw()
        }
        await refreshSettings()
        await refreshCatalog()
      },
      sideChat: async (side, text) => {
        const controller = new AbortController()
        const isolated = AbortSignal.any([signal, controller.signal])
        if (sideTurn || exiting) throw new Error(t("wait"))
        sideTurn = controller
        try {
          transcript.print(local("Side chat · ", "旁支会话 · ") + side.id)
          const requests = new Set<string>()
          let preview = ""
          await turn(
            sdk,
            {
              sessionID: side.id,
              messageID: Identifier.ascending("message"),
              text,
              files: [],
              agent: w.agent,
              model: w.modelOverride,
              variant: w.variant,
            },
            {},
            (event) => {
              if (event.type === "text_delta") {
                preview = event.value
                draw()
              }
              if (event.type === "text" && event.part.type === "text") {
                preview = ""
                transcript.print("/btw · " + event.part.text)
              }
              sidePreview = preview
            },
            isolated,
            (pending) => {
              requests.add(pending.id)
              dialogs.present(pending)
            },
          ).finally(() => {
            for (const id of requests) dialogs.remove(id)
          })
        } finally {
          sidePreview = ""
          if (sideTurn === controller) sideTurn = undefined
          draw()
        }
      },
      clear: () => screen.clear(),
      exit: () => exit(),
      edit,
      open,
      signal,
      mutationSignal: root,
      steer: (msg) => queue(msg, "next_step", [], delivery),
      command: () => send(args, name, files, false, delivery),
    })
    draw()
  }
  async function submit(text: string, tab = false, initial?: FilePartInput[], delivery?: Delivery) {
    dismiss()
    const action = instruction(text)
    if (delivery?.files.length) {
      if (action.kind === "shell") throw new Error(t("attachmentPrompt"))
      if (
        action.kind === "slash" &&
        !["review", "init", "steer"].includes(action.name) &&
        slashHelp().some((c) => c.value === action.name)
      )
        throw new Error(t("attachmentPrompt"))
    }
    if (initial && args.command) return send(text, args.command, initial)
    if (action.kind === "slash") {
      const run = () => control(action.name, action.args, initial, delivery)
      return action.name === "queue" ? sequence(run) : run()
    }
    if (action.kind === "shell") return send(action.command, undefined, [], true, delivery)
    if (busy()) return queue(text, tab ? "next_turn" : "next_step", initial, delivery)
    return send(text, undefined, initial, false, delivery)
  }
  function launch(tab: boolean) {
    dismiss()
    history.reset()
    const action = instruction(draft.text)
    if (action.kind === "slash" && ["editor", "paste", "expand"].includes(action.name))
      return control(action.name, action.args)
    return draft
      .submit((text, files, accept) => {
        const accepted = () => {
          accept()
          if (action.kind === "prompt") void history.add(text).catch(fail)
        }
        return submit(text, tab, undefined, { files, accepted })
      })
      .catch((error) => {
        // Restoring a failed draft can move the token being completed.
        dismiss()
        throw error
      })
  }
  async function key(key: Key) {
    if (editing || exiting) return
    const help = key.name === "text" && key.text === "?"
    const priorEscape = lastEscape
    lastEscape = 0
    if (shortcuts && !dialogs.current) {
      if (help || key.name === "escape" || key.name === "enter" || key.name === "interrupt") shortcuts = false
      return
    }
    if (key.name === "clear") return screen.clear()
    if (key.name === "interrupt" || key.name === "escape") {
      if (key.name === "escape" && dialogs.current) return dialogs.key(key)
      if (key.name === "escape" && (popup || searching || (busy() && draft.ghost))) return dismiss()
      if (sideTurn) return sideTurn.abort()
      if (busy()) {
        if (active) active.abort()
        else if (activity.inputMessageID) {
          const stopped = await interrupt(sdk, sessionID, activity.inputMessageID)
          transcript.print(interruptionMessage(stopped))
        } else transcript.print(t("wait"))
        return
      }
      if (dialogs.current) return dialogs.key({ name: "escape" })
      if (key.name === "escape") {
        if (initialized && draft.empty) {
          if (Date.now() - priorEscape <= 600) return control("rewind", "")
          lastEscape = Date.now()
        }
        return dismiss()
      }
      dismiss()
      if (!draft.empty) {
        draft.set("")
        lastInterrupt = 0
        return
      }
      if (Date.now() - lastInterrupt < 1200) return exit()
      lastInterrupt = Date.now()
      return transcript.print(t("exitHint"))
    }
    if (dialogs.current) return dialogs.key(key)
    if (key.name === "eof" && draft.empty) return exit()
    if (!initialized) return
    if (help && draft.empty && !popup && !busy()) {
      dismiss()
      shortcuts = true
      return
    }
    if (key.name === "toggleTodos") {
      w.showTodos = !(w.showTodos ?? transcript.todos.length > 0)
      return
    }
    if (key.name === "editor") return edit()
    if (key.name === "pasteImage") return edit("paste")
    if (key.name === "backtab") return control("mode", nextPreset(w))
    if (key.name === "search") {
      dismiss()
      const entry = await dialogs.pick(t("history"), [], undefined, (query) => history.search(query))
      if (entry) draft.set(entry)
      return
    }
    if (popup) {
      const n = popup.items.length
      if (key.name === "up" || key.name === "down") {
        popup.navigated = true
        popup.index = (popup.index + (key.name === "up" ? -1 : 1) + n) % n
        return
      }
      if (key.name === "tab" || key.name === "enter") {
        const result = acceptCompletion(draft, popup, w.catalog, key.name)
        dismiss()
        if (result === "accept") return
      }
    }
    if (searching && (key.name === "enter" || key.name === "tab")) return
    if (key.name === "tab" && draft.ghost) return draft.edit(key)
    if (key.name === "enter" && draft.before.endsWith("\\")) {
      draft.edit(key)
      return changed()
    }
    if (key.name === "enter" || key.name === "tab") {
      if ((!draft.text.trim() && !draft.attachments.length) || (key.name === "tab" && !busy())) return
      return launch(key.name === "tab")
    }
    if (key.name === "up" || key.name === "down" || key.name === "historyPrev" || key.name === "historyNext") {
      const up = key.name === "up" || key.name === "historyPrev"
      if (
        (key.name === "up" || key.name === "down") &&
        draft.moveVertical(up ? -1 : 1, screen.terminal.width, screen.leaderWidth)
      )
        return dismiss()
      const entry = history.recall(up ? 1 : -1, draft.snapshot())
      if (typeof entry === "string") draft.set(entry)
      else draft.restore(entry)
      return dismiss()
    }
    history.reset()
    if (key.name === "paste") {
      dismiss()
      return importDraft(
        droppedFile(key.text).then((file) => {
          if (file) draft.attach(file)
          else {
            draft.edit(key)
            changed()
          }
        }),
      )
    }
    draft.edit(key.name === "eof" ? { name: "delete" } : key)
    changed()
  }

  function dispatch(k: Key): void {
    if (exiting) return
    if (importing) return own(importing.then(() => dispatch(k)))
    own(key(k))
  }
  const input = new Input(dispatch)
  const data = (chunk: Buffer) => {
    if (!editing) input.feed(chunk)
  }
  const end = () => exit()
  signal.throwIfAborted()
  const terminal = lifecycle(end)
  let timer: ReturnType<typeof setInterval> | undefined
  let stream: Promise<void> | undefined
  try {
    terminal.setTitle(target.directory + " · " + session.title)
    process.stdout.on("resize", draw)
    process.stdin.on("data", data).on("end", end)
    screen.commit(
      paint(screen.terminal, "accent", "◆ OpenCorvus", [1]) +
        "  " +
        sanitize(VERSION) +
        "  ·  " +
        sanitize(session.title),
    )
    transcript.print(target.directory + " · " + (w.branch ?? t("branch")) + "\n" + identity(w) + "\n" + t("welcome"))
    render()
    timer = setInterval(render, 60)
    stream = subscribe(
      sdk,
      signal,
      async (event) => {
        if (
          event.type === "mcp.tools.changed" ||
          event.type === "config.changed" ||
          event.type === "project.config.changed" ||
          (event.type === "server.connected" && initialized)
        )
          void Promise.all([refreshSettings(), refreshCatalog()]).catch(fail)
        if (event.type === "vcs.branch.updated") {
          w.branch = event.properties.branch
          draw()
        }
        if (event.type === "server.connected") {
          const { messages, status, inbox, events, todos } = await reconcile(sdk, sessionID, signal, pending)
          if (inbox.revision >= w.inbox.revision) w.inbox = inbox
          activity.snapshot(sessionID, status, events)
          if (activity.busy)
            transcript.begin(
              activity.inputMessageID ?? null,
              messages.find((m) => m.info.id === activity.inputMessageID)?.info.time.created,
            )
          transcript.reconcile(messages, todos)
          const tail = messages.at(-1)?.info
          if (tail?.role === "assistant") lastReply = tail
          activityChanged()
          initialized = true
          ready.resolve()
          draw()
          return
        }
        await pending.observe(event)
        if (event.type === "session.updated" && event.properties.info.id === sessionID) {
          w.session = event.properties.info
          w.agent = sessionAgent(w.session, w.agent)!
          void refreshSettings().catch(fail)
          terminal.setTitle(target.directory + " · " + w.session.title)
        }
        if (sessionOf(event) !== sessionID) return
        transcript.observe(event)
        if (event.type === "message.updated" && event.properties.info.role === "assistant") {
          lastReply = event.properties.info
          if (!lastReply.time.completed) draft.cancel()
        }
        if (event.type === "agent.execution.lifecycle" && activity.observe(event.properties)) {
          const status = event.properties.status
          if (status.type === "terminal" && status.reason === "error") terminal.status("error")
          activityChanged()
        }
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
      const text =
        args.command && !args.review
          ? (await import("../../command")).Command.formatArguments(args.words)
          : args.words.join(" ")
      if (text || files.length || args.command) {
        if (!args.command && instruction(text).kind === "prompt") void history.add(text).catch(fail)
        own(submit(text, false, files))
      } else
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
      if (terminal.active) await screen.flush()
    } finally {
      terminal.close()
    }
    // Observations have been cancelled. Join admitted writes and local
    // history only after handing terminal ownership back to the operator.
    await Promise.allSettled([...owned])
    await history.flush().catch(fail)
    await stream
  }
}
