import { SessionPromptState } from "./prompt/state"
import { type TurnStepOutcome } from "@/runtime/agent-loop"

export const { log, state, finish, flushCallbacks, enterLoop, touch, attachedReplyTargets } = SessionPromptState

export interface StepHookEvent {
  step: number
  turn: TurnStepOutcome
}
export type StepHook = (event: StepHookEvent) => void | Promise<void>

const ephemeralStepHooks = new Map<string, Set<{ hook: StepHook }>>()

export function setStepHook(sessionID: string, hook: StepHook | undefined): void {
  if (!hook) {
    ephemeralStepHooks.delete(sessionID)
    return
  }
  ephemeralStepHooks.set(sessionID, new Set([{ hook }]))
}

export async function fireStepHook(sessionID: string, event: StepHookEvent): Promise<void> {
  const hooks = ephemeralStepHooks.get(sessionID)
  if (!hooks) return
  for (const { hook } of [...hooks]) {
    try {
      await hook(event)
    } catch (err) {
      log.warn("step-hook threw; loop continues", {
        sessionID,
        step: event.step,
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
}

export async function withStepHook<T>(sessionID: string, hook: StepHook, fn: () => Promise<T>): Promise<T> {
  const hooks = ephemeralStepHooks.get(sessionID) ?? new Set<{ hook: StepHook }>()
  const registration = { hook }
  hooks.add(registration)
  ephemeralStepHooks.set(sessionID, hooks)
  try {
    return await fn()
  } finally {
    hooks.delete(registration)
    if (!hooks.size && ephemeralStepHooks.get(sessionID) === hooks) ephemeralStepHooks.delete(sessionID)
  }
}
