import { AgentProfileRegistry } from "@/agent/profile"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { AgentRunError, buildHardErrorFromFinalMessage } from "@/agent/run-error"
import { EffectiveConfig } from "@/config/effective"
import { Provider } from "@/provider/provider"
import { SubagentRuntime } from "@/runtime/subagent-runtime"
import { Session } from "@/session"
import {
  WORK_ARTIFACT_DELIVER_TOOL_ID,
  WORK_ARTIFACT_INSPECT_TOOL_ID,
  WORK_ARTIFACT_VALIDATE_TOOL_ID,
} from "@/work/harness"
import z from "zod"
import { Tool } from "./tool"

const DELEGATE_AGENT_TOOL_ID = "delegate_agent" as const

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
    const profile = AgentProfileRegistry.resolveDelegatedProfile({ readOnly })
    const childPermission = AgentProfileRegistry.mergeDelegatedPermissions(profile, parent.permission)
    const handle = await SubagentRuntime.spawn({
      kind: "assistant",
      parentID: parent.id,
      parentSessionID: parent.id,
      directory: parent.directory,
      projectDirectory: parent.directory,
      title: `Delegated: ${input.instruction.slice(0, 80)}`,
      agent: ctx.agent,
      author: ctx.agent,
      model: { providerID: model.providerID, modelID: model.id },
      promptText: delegatedInstruction({
        instruction: input.instruction,
        parentAgent: ctx.agent,
        readOnly,
      }),
      tools: profile.toolSet.defaultSwitches,
      permission: childPermission,
      metadata: {
        delegation: {
          kind: "session-local",
          profileID: profile.id,
          parentAgent: ctx.agent,
          parentMessageID: ctx.messageID,
          parentToolCallID: ctx.callID,
          ...(readOnly ? { readOnly: true } : {}),
          ...(input.model ? { model: `${model.providerID}/${model.id}` } : {}),
        },
      },
      signal: ctx.abort,
      fallbackCancellation: {
        actor: "runtime",
        source: "delegate_agent.parent_signal",
        surface: "agent",
        requestID: ctx.callID,
        reason: "delegate_agent parent signal aborted",
        messageID: ctx.messageID,
        toolCallID: ctx.callID,
      },
      onSessionStarted: (child) => {
        ctx.metadata({
          title: child.title,
          metadata: { childSessionID: child.id, parentSessionID: parent.id, agent: ctx.agent },
        })
      },
      classifyFinalMessageError: ({ session, agent, finalMessage }) =>
        buildHardErrorFromFinalMessage({ kind: session.kind, agentName: agent, finalMessage }),
      createRunError: (kind, message) => new AgentRunError(kind, message),
    })
    const outcome = await SubagentRuntime.awaitResult(handle)
    const output = JSON.stringify(
      DelegateAgentOutcomeSchema.parse({
        kind: "terminal_success",
        session_id: outcome.session.id,
        final_message_id: outcome.finalMessageID,
        handoff: outcome.handoff,
      }),
    )
    return {
      title: outcome.session.title,
      metadata: { childSessionID: outcome.session.id, parentSessionID: parent.id, agent: ctx.agent },
      output,
    }
  },
})
