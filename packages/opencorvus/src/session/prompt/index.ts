import { SessionCommand } from "../command-exec"
import { SessionLoop } from "../loop"
import { SessionShell } from "../shell-exec"
import { PromptInput as PromptInputSchema, type PromptInput as PromptInputType } from "./schema"
import { SessionPromptState } from "./state"
import {
  continuePersistedUserMessage,
  persistNoReplyUserMessageSequence,
  runSessionPrompt,
  type NoReplyUserMessageSequenceEntry,
} from "./run"
import type { PersistedUserMessageReceipt, PromptContinuation, UserMessagePersistenceHooks } from "./parts"
import type { ExecutionCancellationOrigin } from "./cancellation"

export namespace SessionPrompt {
  export const assertNoOwnedPrompt = SessionPromptState.assertNoOwnedPrompt
  export const cancel = (sessionID: string, directory: string | undefined, origin: ExecutionCancellationOrigin) => {
    return SessionPromptState.cancel(sessionID, directory, { origin })
  }
  export const hasOwnedPrompt = SessionPromptState.hasOwnedPrompt
  export const waitForFinish = SessionPromptState.waitForFinish
  export const release = SessionPromptState.release
  export const messageOwner = SessionPromptState.messageOwner
  export const promptOwner = SessionPromptState.promptOwner
  export const hasGeneration = SessionPromptState.hasGeneration
  export const withPromptOwnerCapture = SessionPromptState.withPromptOwnerCapture
  export const capturePromptOwner = SessionPromptState.capturePromptOwner
  export const waitForOwnedFinish = SessionPromptState.waitForOwnedFinish

  export const loop = (...args: Parameters<typeof SessionLoop.loop>) => SessionLoop.loop(...args)
  export const drainInbox = (...args: Parameters<typeof SessionLoop.drainInbox>) => SessionLoop.drainInbox(...args)
  export const getSessionRuntimeContract = (...args: Parameters<typeof SessionLoop.getSessionRuntimeContract>) => SessionLoop.getSessionRuntimeContract(...args)
  export const validateSessionRuntimeContractForContinuation = (...args: Parameters<typeof SessionLoop.validateSessionRuntimeContractForContinuation>) => SessionLoop.validateSessionRuntimeContractForContinuation(...args)
  export const withStepHook = <T>(...args: Parameters<typeof SessionLoop.withStepHook<T>>) => SessionLoop.withStepHook<T>(...args)
  export const { ShellInput, shell } = SessionShell
  export type ShellInput = SessionShell.ShellInput
  export const CommandInput = SessionCommand.CommandInput
  export type CommandInput = SessionCommand.CommandInput

  export const PromptInput = PromptInputSchema
  export type PromptInput = PromptInputType

  export async function persistNoReplySequence(entries: readonly NoReplyUserMessageSequenceEntry[]) {
    return persistNoReplyUserMessageSequence(
      entries.map((entry) => ({
        ...entry,
        input: PromptInput.parse(entry.input),
      })),
    )
  }

  async function runPrompt(input: PromptInputType, hooks?: UserMessagePersistenceHooks) {
    return runSessionPrompt(input, { ...hooks, loop })
  }

  export async function continuePersistedPrompt(
    input: PromptInputType,
    receipt: PersistedUserMessageReceipt,
    hooks: PromptContinuation,
  ) {
    return continuePersistedUserMessage(PromptInput.parse(input), receipt, { ...hooks, loop })
  }

  export const prompt = Object.assign(
    (input: PromptInputType, hooks?: UserMessagePersistenceHooks) => runPrompt(PromptInput.parse(input), hooks),
    {
      force: (input: PromptInputType, hooks?: UserMessagePersistenceHooks) => runPrompt(input, hooks),
      schema: PromptInput,
    },
  )

  export const command = (input: CommandInput) => SessionCommand.command(input, runPrompt)
}
