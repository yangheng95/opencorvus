import { Identifier } from "../id/id"
import type { Message } from "./message"
import { MessageStore } from "./message-store"
import { PanelSurface } from "@/panel/capability-schema"
import { reviewAdmittedDelivery, type HabitMemory } from "./habit-guard"
import type { Session } from "."
import type { Provider } from "../provider/provider"
import { Instance } from "../project/instance"
import { Plugin } from "../plugin"
import { DeclarativeHooks, type StopHookControlOutput } from "@/hooks"
import { NamedError } from "@opencorvus-ai/util/error"
import { SessionPromptState } from "./prompt/state"
import type { Config } from "@/config/config"
import { readStructuredOutputEnforcement, STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY } from "./completed-reply"
import { formatStructuredOutputEnforcementPrompt, missingStructuredOutputError } from "@/runtime/agent-loop"

const { log } = SessionPromptState

const MAX_CONSECUTIVE_STOP_HOOK_BLOCKS = 8

export async function prepareTurnCompletion(
  message: Message.Assistant,
  source: Message.User,
  abort: AbortSignal,
  isLastStep: boolean,
  committedToolControl: boolean,
  { session, config, model, habitMemory }: {
    session: Session.Info; config: Config.Info; model: Provider.Model; habitMemory: HabitMemory
  },
): Promise<Session.PersistMessageInput | { reply: Message.TextPart[] } | undefined> {
  if (message.error || message.finish === "error" || message.summary || abort.aborted) return
  const missing = source.format?.type === "json_schema" && message.structured === undefined ? source.format : undefined
  if (message.finish === "tool-calls" && !committedToolControl && !(missing && isLastStep)) return

  const { sessionID } = message
  const enforcement = readStructuredOutputEnforcement(source)
  function continuation(author: "orchestrator" | "hook", text: string, extra: Message.User["extra"]) {
    const id = Identifier.ascending("message")
    // A repair continues on the admitted surface with its own input identity.
    const surface = PanelSurface.safeParse(source.extra?.surface)
    return {
      info: {
        id, sessionID, role: "user", author, time: { created: Date.now() },
        agent: source.agent,
        model: source.model,
        variant: source.variant,
        format: source.format,
        tools: source.tools,
        includeMcpTools: source.includeMcpTools,
        extra: surface.success ? { ...extra, surface: surface.data } : extra,
      },
      parts: [{
        id: Identifier.ascending("part"), sessionID, messageID: id, type: "text", text,
        ...(author === "orchestrator" ? { kind: "control" as const, source: "system" as const } : {}),
      }],
    } satisfies Session.PersistMessageInput
  }

  if (missing) {
    const attempt = enforcement?.attempt ?? 0
    const maxRetries = missing.retryCount
    if (isLastStep || attempt >= maxRetries) {
      message.error = missingStructuredOutputError({ attempts: attempt })
      message.finish = "error"
      return
    }
    return continuation("orchestrator", formatStructuredOutputEnforcementPrompt({
      attempt: attempt + 1,
      maxRetries,
      previousFinish: message.finish,
    }), {
      [STRUCTURED_OUTPUT_ENFORCEMENT_EXTRA_KEY]: {
        attempt: attempt + 1,
        max_retries: maxRetries,
        origin_user_message_id: enforcement?.origin_user_message_id ?? source.id,
        previous_assistant_id: message.id,
      },
    })
  }

  const origin = enforcement
    ? MessageStore.info({ sessionID, messageID: enforcement.origin_user_message_id })
    : source
  const count = origin.role === "user" && origin.author === "hook" && origin.extra?.stop_hook?.block_count
  const stopHookBlockCount = typeof count === "number" && Number.isSafeInteger(count) && count > 0 ? count : 0
  const reply = MessageStore.textParts(message)
  const text = reply.map(part => part.text).join("\n").trim()
  const stopControl: StopHookControlOutput = { blocked: false }
  const feedback: string[] = []
  try {
    await Plugin.dispatchLifecycleHook({
      name: "session.stop",
      projectDir: Instance.directory,
      input: {
        sessionID, messageID: message.id, finish: message.finish, abortSignal: abort,
        stopHookActive: stopHookBlockCount > 0,
        stopHookBlockCount,
      },
      output: { text, feedback, stopControl },
    })
  } catch (error) {
    if (!(error instanceof DeclarativeHooks.DeclarativeHookBlockedError)) throw error
    stopControl.blocked = true
    stopControl.hookName = error.hookName
    stopControl.reason = error.reason
  }
  if (abort.aborted) return
  const stopLimitReached = stopHookBlockCount >= MAX_CONSECUTIVE_STOP_HOOK_BLOCKS
  if (!stopControl.blocked) {
    const result = await reviewAdmittedDelivery({
      session, config, model, message, source, abort, isLastStep, committedToolControl, stopLimitReached, replyText: text,
    }, habitMemory)
    if (abort.aborted) return
    if (result.action === "pass" && result.unavailable) {
      log.warn("habit delivery review unavailable, allowing delivery", {
        sessionID, messageID: message.id, ...result.unavailable,
      })
    }
    if (result.action === "intercept") {
      return continuation("hook", result.promptText, {
        stop_hook: {
          hook: "habit-delivery-guard",
          block_count: stopHookBlockCount + 1,
          habit_guard_block_count: result.review.attempt,
          blocked_message_id: message.id,
          origin_user_message_id: source.id,
        },
        habit_guard: result.review,
      })
    }
    if (result.action === "attach") message.habitGuard = result.review
    return { reply }
  }
  if (stopLimitReached) {
    log.warn("stop hook consecutive block cap reached; allowing turn completion", { sessionID, messageID: message.id, stopHookBlockCount })
    return { reply }
  }
  const hook = stopControl.hookName ?? "Stop"
  const reason = (stopControl.reason ?? "Stop hook requested continuation before finishing.").trim()
  const context = feedback.length > 0 ? `\n\n${feedback.join("\n\n")}` : ""
  const blocked = `[Stop hook "${hook}" blocked completion]\n${reason}${context}`
  if (isLastStep) {
    // A blocked answer cannot become a successful reply just because no
    // further provider step is authorized.
    message.error = new NamedError.Unknown({ message: blocked }).toObject()
    message.finish = "error"
    return
  }
  return continuation("hook", blocked, {
    stop_hook: {
      hook,
      block_count: stopHookBlockCount + 1,
      blocked_message_id: message.id,
      origin_user_message_id: source.id,
    },
  })
}
