import type { AssistantMessage, FilePartInput } from "@opencorvus-ai/sdk"
import { Identifier } from "../../id/id"
import { parseModelReference } from "../../provider/model-ref"
import { runRequest } from "../cmd/run-client"
import { enqueue, interrupt, interruptionMessage, validateSubmission } from "../execution/actions"
import { attachments, prepareInput, uploadBufferAttachments } from "../execution/attachments"
import { randomUUID } from "node:crypto"
import { type inboxSequence, laneName } from "../execution/inbox"
import type { interactions } from "../execution/interactions"
import type { Options } from "../execution/run"
import type { Selection } from "../execution/session"
import { turn } from "../execution/turn"
import { finalResult, type outputSchema, saveResult } from "../output/result"
import { runErrorObject } from "../run-error"
import type { Input } from "../terminal/input"
import type { lifecycle } from "../terminal/lifecycle"
import type { Screen } from "../terminal/screen"
import { type Composer, instruction } from "./composer"
import type { Dialogs } from "./dialogs"
import type { History } from "./history"
import { local, slashHelp, t } from "./i18n"
import { connectProvider } from "./onboarding"
import { slash, type Workspace } from "./slash"
import type { Transcript } from "./transcript"

export class SubmissionState {
  active?: AbortController
  sideTurn?: AbortController
  sidePreview = ""
  editing = false
  exiting = false
  lastReply?: AssistantMessage
}

export function createSubmission(context: {
  w: Workspace
  state: SubmissionState
  root: AbortSignal
  signal: AbortSignal
  args: Options
  schema?: Awaited<ReturnType<typeof outputSchema>>
  transcript: Transcript
  draft: Composer
  history: History
  sequence: ReturnType<typeof inboxSequence>
  terminal: ReturnType<typeof lifecycle>
  screen: Screen
  input: Input
  pending: ReturnType<typeof interactions>
  dialogs: Dialogs
  busy(): boolean
  dismiss(): void
  draw(): void
  refresh(): Promise<void>
  refreshSettings(): Promise<void>
  refreshCatalog(): Promise<void>
  predict(trigger: "live"): void
  exit(): void
  edit(action?: "editor" | "expand" | "paste", args?: string): Promise<void>
  open(selection: Selection): Promise<void>
  fail(error: unknown): void
}) {
  const {
    w,
    state,
    root,
    signal,
    args,
    schema,
    transcript,
    draft,
    history,
    sequence,
    terminal,
    screen,
    input,
    pending,
    dialogs,
    busy,
    dismiss,
    draw,
    refresh,
    refreshSettings,
    refreshCatalog,
    predict,
    exit,
    edit,
    open,
    fail,
  } = context
  const { target, session } = w
  const { sdk } = target
  const sessionID = session.id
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
    const controller = (state.active = new AbortController())
    const messageID = Identifier.ascending("message")
    transcript.begin(messageID)
    let reported: unknown
    const receipt = (row: Parameters<Transcript["snapshot"]>[0]) => {
      transcript.snapshot(row)
      if (row.info.role === "assistant") reported = row.info.error
    }
    const { agent, modelOverride: model, variant } = w
    state.lastReply = undefined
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
        state.lastReply = reply.info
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
      if (delivery && !state.exiting) throw error
    } finally {
      state.active = undefined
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
      busy: busy() || !!state.sideTurn,
      sideBusy: !!state.sideTurn,
      print: transcript.print,
      applyTheme: (theme) => {
        screen.theme = theme
      },
      reveal: transcript.reveal,
      inspect: transcript.inspect,
      rename: (session) => terminal.setTitle(target.directory + " · " + session.title),
      login: async () => {
        state.editing = true
        input.close()
        try {
          await screen.flush()
          terminal.suspend()
          await connectProvider(target, signal)
        } finally {
          terminal.resume()
          state.editing = false
          draw()
        }
        await refreshSettings()
        await refreshCatalog()
      },
      sideChat: async (side, text) => {
        const controller = new AbortController()
        const isolated = AbortSignal.any([signal, controller.signal])
        if (state.sideTurn || state.exiting) throw new Error(t("wait"))
        state.sideTurn = controller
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
              state.sidePreview = preview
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
          state.sidePreview = ""
          if (state.sideTurn === controller) state.sideTurn = undefined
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
  return { launch, submit, control }
}
