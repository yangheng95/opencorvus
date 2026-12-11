import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { AgentRunError, buildHardErrorFromFinalMessage } from "@/agent/run-error"
import { CapabilityRules } from "@/capability/rules"
import { Session } from "@/session"
import { SessionStatus } from "@/session/status"
import { dispatchRuntimeDeclarativeHook } from "@/hooks/runtime"
import { Message } from "@/session/message"
import { isCompletedReplyToUserMessage } from "@/session/completed-reply"
import z from "zod"
import { Tool } from "./tool"
import {
  WORK_ARTIFACT_DELIVER_TOOL_ID,
  WORK_ARTIFACT_INSPECT_TOOL_ID,
  WORK_ARTIFACT_VALIDATE_TOOL_ID,
  WORK_PARENT_ONLY_TOOL_IDS,
} from "@/work/harness"
import { EffectiveConfig } from "@/config/effective"
import { isWorkspaceReadOnlyBuiltin } from "@/permission/invocation"
import { Provider } from "@/provider/provider"
import { GLOBAL_TOOL_IDS } from "./tool-id-catalog"
import { createExecutionCancellationOrigin, isExecutionCancellationError } from "@/session/prompt/cancellation"
import { PANEL_LEAF_TOOL_IDS } from "@/panel/action-ids"

const DELEGATE_AGENT_TOOL_ID = "delegate_agent" as const

const LOCAL_DELEGATE_DISABLED_TOOLS = [
  DELEGATE_AGENT_TOOL_ID,
  ...PANEL_LEAF_TOOL_IDS,
  "schedule",
  "mission_state",
  "question",
  "memory",
  ...WORK_PARENT_ONLY_TOOL_IDS,
] as const

const LOCAL_DELEGATE_READ_ONLY_DISABLED_TOOLS = [
  ...new Set([
    ...LOCAL_DELEGATE_DISABLED_TOOLS,
    ...GLOBAL_TOOL_IDS.filter((toolID) => !isWorkspaceReadOnlyBuiltin(toolID, {})),
  ]),
] as const

const DelegateAgentParameters = z
  .object({
    instruction: z
      .string()
      .trim()
      .min(1)
      .describe(
        "A complete, self-contained brief with the objective, relevant context, scope, constraints, evidence requirements, and expected output.",
      ),
    read_only: z
      .boolean()
      .optional()
      .describe(
        "When true, restricts the child session to read-only inspection and research tools (denies file writes, edits, patches, shell commands, and workspace mutations). Recommended for parallel exploration and code review.",
      ),
    model: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Optional configured model override in `providerID/modelID` format (for example a faster/lighter model for bounded exploration). Omit to inherit the exact parent model.",
      ),
  })
  .strict()

const DelegateAgentOutcomeSchema = z
  .object({
    kind: z.literal("terminal_success"),
    session_id: z.string().min(1),
    final_message_id: z.string().min(1),
    handoff: z.string().min(1),
  })
  .strict()

type ParentModel = {
  providerID: string
  id: string
}

function requireParentModel(value: unknown): ParentModel {
  if (!value || typeof value !== "object") {
    throw new Error("delegate_agent requires the exact parent model in tool context")
  }
  const model = value as Record<string, unknown>
  if (typeof model.providerID !== "string" || !model.providerID.trim()) {
    throw new Error("delegate_agent parent model is missing providerID")
  }
  if (typeof model.id !== "string" || !model.id.trim()) {
    throw new Error("delegate_agent parent model is missing canonical model id")
  }
  return { providerID: model.providerID, id: model.id }
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new DOMException("delegate_agent aborted", "AbortError")
}

function delegatedInstruction(input: {
  instruction: string
  parentAgent: "coding" | "chat" | "work"
  readOnly?: boolean
}): string {
  return [
    `You are a session-local child of the ${input.parentAgent} assistant.`,
    "Complete the bounded instruction below in this independent context.",
    "",
    input.readOnly
      ? "This is a read-only delegated investigation, not an engine task or expert-squad dispatch. Do not create or manage tasks, goals, Mission state, schedules, or further child agents. Workspace mutation and shell tools are disabled; inspect files and report verified findings only."
      : "This is not an engine task or expert-squad dispatch. Do not create or manage tasks, goals, Mission state, schedules, or further child agents. You share the parent's workspace, so preserve unrelated changes and modify files only when the brief clearly requires it.",
    ...(input.parentAgent === "work"
      ? [
          "",
          input.readOnly
            ? `You may inspect Work Artifacts with ${WORK_ARTIFACT_INSPECT_TOOL_ID}, while write/validation/delivery tools are unavailable in read-only mode. Report review findings to the parent; do not claim final delivery.`
            : `You may inspect and validate Work Artifacts with ${WORK_ARTIFACT_INSPECT_TOOL_ID} and ${WORK_ARTIFACT_VALIDATE_TOOL_ID}, but ${WORK_ARTIFACT_DELIVER_TOOL_ID} is parent-owned and unavailable. Report review findings to the parent; do not claim final delivery.`,
        ]
      : []),
    "",
    "Use ordinary visible narrative while you work: report confirmed facts, the next action, changed assumptions, blockers, and verification outcomes without exposing private chain-of-thought. Finish with a concise evidence-backed handoff for the parent assistant, including files changed, validation performed, and unresolved issues.",
    "Answer and hand off in the language used by the delegated instruction's authored request. Runtime scaffolding and quoted source material do not change that language.",
    "",
    "## Delegated instruction",
    input.instruction,
  ].join("\n")
}

export const DelegateAgentTool = Tool.define(DELEGATE_AGENT_TOOL_ID, {
  description:
    "Delegate one bounded, self-contained piece of the current Coding, Chat, or Work request to a real session-local child agent. Use it for context isolation, independent investigation or review (set read_only: true to enforce read-only inspection and optionally specify a configured model override), and non-overlapping work. It is not Task Orchestrator dispatch: it creates no task, goal, expert-squad projection, worktree, or scheduler lifecycle. The parent remains responsible for synthesis, verification, and final Work deliverable publication.",
  parameters: DelegateAgentParameters,
  async execute(input, ctx) {
    const executionAuthority = Tool.requireExecutionAuthority(ctx)
    if (executionAuthority.kind !== "conversation") {
      throw new Error("delegate_agent is only available to standalone conversation execution.")
    }
    if (
      !PrimaryAssistantRegistry.isID(ctx.agent) ||
      (ctx.agent !== "coding" && ctx.agent !== "chat" && ctx.agent !== "work")
    ) {
      throw new Error(`delegate_agent is available only to coding, chat, or work, found ${JSON.stringify(ctx.agent)}`)
    }
    if (ctx.abort.aborted) {
      throw abortError(ctx.abort)
    }
    const parent = await Session.get(ctx.sessionID)
    const readOnly = input.read_only === true
    let model: ParentModel
    if (input.model) {
      const parsed = Provider.parseModel(input.model)
      const config = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      const resolved = await Provider.getModel(parsed.providerID, parsed.modelID, { config })
      model = { providerID: resolved.providerID, id: resolved.id }
    } else {
      model = requireParentModel(ctx.extra?.model)
    }
    const disabledTools = readOnly ? LOCAL_DELEGATE_READ_ONLY_DISABLED_TOOLS : LOCAL_DELEGATE_DISABLED_TOOLS
    const deniedPermissions: CapabilityRules.Ruleset = disabledTools.map((permission) => ({
      permission,
      pattern: "*",
      action: "deny" as const,
    }))
    const childPermission = CapabilityRules.merge(parent.permission ?? [], deniedPermissions)
    const { SessionPrompt } = await import("@/session/prompt")
    const child = await Session.createNext({
      kind: "assistant",
      parentID: parent.id,
      directory: parent.directory,
      title: `Delegated: ${input.instruction.slice(0, 80)}`,
      permission: childPermission,
      metadata: {
        delegation: {
          kind: "session-local",
          parentAgent: ctx.agent,
          parentMessageID: ctx.messageID,
          parentToolCallID: ctx.callID,
          ...(readOnly ? { readOnly: true } : {}),
          ...(input.model ? { model: `${model.providerID}/${model.id}` } : {}),
        },
      },
    })
    let rawParentOrigin: ReturnType<typeof createExecutionCancellationOrigin> | undefined
    const childCancellationOrigin = () => {
      if (isExecutionCancellationError(ctx.abort.reason)) {
        return { ...ctx.abort.reason.origin, targetSessionID: child.id }
      }
      rawParentOrigin ??= createExecutionCancellationOrigin({
        actor: "runtime",
        source: "delegate_agent.parent_signal",
        surface: "agent",
        requestID: ctx.callID,
        reason: "delegate_agent parent signal aborted",
        targetSessionID: child.id,
        messageID: ctx.messageID,
        toolCallID: ctx.callID,
      })
      return rawParentOrigin
    }
    const abortChild = () => SessionPrompt.cancel(child.id, child.directory, childCancellationOrigin())
    let promptGenerationOwner: AbortSignal | undefined
    let inputMessageID: string | undefined
    let finalMessageID: string | undefined
    let abortListenerInstalled = false
    try {
      ctx.metadata({
        title: child.title,
        metadata: { childSessionID: child.id, parentSessionID: parent.id, agent: ctx.agent },
      })
      ctx.abort.addEventListener("abort", abortChild, { once: true })
      abortListenerInstalled = true
      if (ctx.abort.aborted) {
        abortChild()
        throw abortError(ctx.abort)
      }
      const result = await SessionPrompt.prompt(
        {
          sessionID: child.id,
          model: { providerID: model.providerID, modelID: model.id },
          agent: ctx.agent,
          author: ctx.agent,
          tools: Object.fromEntries(disabledTools.map((toolID) => [toolID, false])),
          parts: [
            {
              type: "text",
              text: delegatedInstruction({
                instruction: input.instruction,
                parentAgent: ctx.agent,
                readOnly,
              }),
            },
          ],
        },
        {
          beforeLoop: async () => {
            await Session.setPermission({ sessionID: child.id, permission: childPermission })
          },
        },
      )
      if (result.info.role !== "assistant" || result.info.sessionID !== child.id) {
        throw new AgentRunError(child.kind, `${ctx.agent} returned a Message outside its child assistant reply`)
      }
      inputMessageID = result.info.parentID
      finalMessageID = result.info.id
      promptGenerationOwner = SessionPrompt.messageOwner(child.id, result.info.id)
      if (!promptGenerationOwner && SessionPrompt.hasGeneration(child.id)) {
        throw new Error(
          `delegate_agent child ${child.id} final message ${result.info.id} has no prompt generation receipt`,
        )
      }
      if (ctx.abort.aborted) throw abortError(ctx.abort)
      const hardError = buildHardErrorFromFinalMessage({ kind: child.kind, agentName: ctx.agent, finalMessage: result })
      if (hardError) throw hardError
      if (result.info.error && Message.AbortedError.isInstance(result.info.error)) {
        throw new Message.AbortedError(result.info.error.data, { cause: result.info.error })
      }
      if (!isCompletedReplyToUserMessage(result, inputMessageID)) {
        throw new AgentRunError(child.kind, `${ctx.agent} returned an unsettled child reply`)
      }
      const handoff = result.parts
        .filter((part): part is Extract<(typeof result.parts)[number], { type: "text" }> => part.type === "text")
        .map((part) => part.text.trim())
        .filter(Boolean)
        .join("\n\n")
      if (!handoff) throw new AgentRunError(child.kind, `${ctx.agent} returned an empty text handoff`)
      const output = JSON.stringify(
        DelegateAgentOutcomeSchema.parse({
          kind: "terminal_success",
          session_id: child.id,
          final_message_id: result.info.id,
          handoff,
        }),
      )
      await SessionStatus.set(
        child.id,
        { type: "terminal", reason: "completed", final_message_id: finalMessageID },
        { promptGenerationOwner, inputMessageID },
      )
      await dispatchRuntimeDeclarativeHook({
        name: "subagent.stop",
        projectDir: parent.directory,
        input: {
          sessionID: child.id,
          parentSessionID: parent.id,
          agent: ctx.agent,
          finalMessageID,
        },
        output: { text: handoff },
      })
      return {
        title: child.title,
        metadata: { childSessionID: child.id, parentSessionID: parent.id, agent: ctx.agent },
        output,
      }
    } catch (error) {
      if (
        ctx.abort.aborted ||
        isExecutionCancellationError(error) ||
        (error != null && Message.AbortedError.isInstance(error))
      ) {
        if (ctx.abort.aborted) SessionPrompt.cancel(child.id, child.directory, childCancellationOrigin())
        await SessionStatus.set(
          child.id,
          {
            type: "terminal",
            reason: "aborted",
            error: ctx.abort.aborted ? abortError(ctx.abort).message : (error as Error).message,
            ...(finalMessageID ? { final_message_id: finalMessageID } : {}),
          },
          { promptGenerationOwner, inputMessageID },
        )
      } else {
        await SessionStatus.set(
          child.id,
          {
            type: "terminal",
            reason: "error",
            error: error instanceof Error ? error.message : String(error),
            ...(finalMessageID ? { final_message_id: finalMessageID } : {}),
          },
          { promptGenerationOwner, inputMessageID },
        )
      }
      throw error
    } finally {
      if (abortListenerInstalled) ctx.abort.removeEventListener("abort", abortChild)
    }
  },
})
