import { AgentProfileRegistry } from "@/agent/profile"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { AgentRunError, buildHardErrorFromFinalMessage } from "@/agent/run-error"
import { EffectiveConfig } from "@/config/effective"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import { SubagentRuntime, type SubagentRunHandle } from "@/runtime/subagent-runtime"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import {
  assertOwnedChildSession,
  assertSubagentWorktreeResumable,
  cancelManagedSubagent,
  createSubagentWorktree,
  discardManagedSubagent,
  inspectSubagentWorktree,
  removeSubagentWorktree,
  SubagentWorktreeSummarySchema,
  type SessionLocalDelegationMetadata,
  type SubagentWorktreeState,
  type SubagentWorktreeSummary,
} from "@/session/subagent-worktree"
import {
  WORK_ARTIFACT_DELIVER_TOOL_ID,
  WORK_ARTIFACT_INSPECT_TOOL_ID,
  WORK_ARTIFACT_VALIDATE_TOOL_ID,
} from "@/work/harness"
import z from "zod"
import { createToolExecutionDeadline, observeToolExecutionDeadline } from "./execution-deadline"
import { Tool } from "./tool"

const DELEGATE_AGENT_TOOL_ID = "delegate_agent" as const
const DEFAULT_SUBAGENT_WAIT_MS = 30_000
const MAX_SUBAGENT_WAIT_MS = 120_000

const DelegateAgentParameters = z
  .object({
    action: z
      .enum(["spawn", "resume", "wait", "cancel", "discard", "list"])
      .optional()
      .describe(
        "Subagent lifecycle action: 'spawn' (default) creates or forks a child session; 'resume' sends a follow-up instruction to an existing child session_id in its original execution directory; 'wait' awaits one or more background child sessions; 'cancel' stops a running child session while preserving any worktree artifacts; 'discard' explicitly abandons a child's isolated worktree and reclaims its environment; 'list' inspects child sessions owned by this session.",
      ),
    instruction: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Complete, self-contained brief for 'spawn', or follow-up prompt for 'resume'. Required when action is 'spawn' (or omitted) or 'resume'.",
      ),
    session_id: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Target child session ID returned by a prior spawn (used by 'resume', 'wait', 'cancel', or 'discard').",
      ),
    session_ids: z
      .array(z.string().trim().min(1))
      .min(1)
      .max(16)
      .optional()
      .describe("Batch of child session IDs to await together when action is 'wait'."),
    read_only: z
      .boolean()
      .optional()
      .describe(
        "When true, restricts the child session to read-only inspection and research tools (denies file writes, edits, patches, shell commands, and workspace mutations). Recommended for parallel exploration and code review.",
      ),
    fork_context: z
      .boolean()
      .optional()
      .describe(
        "When true on 'spawn', forks the current parent session transcript into the child session so it inherits prior findings and KV cache prefix instead of starting from an empty transcript.",
      ),
    background: z
      .boolean()
      .optional()
      .describe(
        "When true on 'spawn' or 'resume', starts the child turn asynchronously in the background and immediately returns its session_id; use action='wait' to collect results, action='cancel' to interrupt while preserving artifacts, or action='discard' to reclaim its worktree.",
      ),
    wait_ms: z
      .number()
      .int()
      .min(0)
      .max(MAX_SUBAGENT_WAIT_MS)
      .optional()
      .describe("Maximum milliseconds to wait on action='wait' before returning current status (default 30000, max 120000)."),
    model: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe(
        "Optional configured model override in `providerID/modelID` format (for example a faster/lighter model for bounded exploration). Omit to inherit the exact parent model.",
      ),
    isolation: z
      .enum(["shared", "worktree"])
      .optional()
      .describe(
        "Workspace isolation mode on 'spawn': 'shared' (default) runs inside the parent's working directory; 'worktree' creates an isolated Git worktree detached at HEAD so parallel writable subagents never collide on files or the Git index. Isolated worktrees remain active across completion and cancellation so they can be inspected or resumed; call action='discard' to explicitly abandon and remove the worktree.",
      ),
  })
  .strict()
  .superRefine((value, ctx) => {
    const action = value.action ?? "spawn"
    if ((action === "spawn" || action === "resume") && !value.instruction) {
      ctx.addIssue({
        code: "custom",
        path: ["instruction"],
        message: `instruction is required when action is '${action}'`,
      })
    }
    if ((action === "resume" || action === "cancel" || action === "discard") && !value.session_id) {
      ctx.addIssue({
        code: "custom",
        path: ["session_id"],
        message: `session_id is required when action is '${action}'`,
      })
    }
    if (action === "wait" && !value.session_id && (!value.session_ids || value.session_ids.length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["session_id"],
        message: "session_id or session_ids is required when action is 'wait'",
      })
    }
    if (value.isolation !== undefined && action !== "spawn") {
      ctx.addIssue({
        code: "custom",
        path: ["isolation"],
        message: "isolation can only be specified when action is 'spawn'",
      })
    }
    if (value.isolation === "worktree" && value.read_only === true) {
      ctx.addIssue({
        code: "custom",
        path: ["isolation"],
        message: "isolation='worktree' cannot be combined with read_only=true",
      })
    }
  })

const DelegateAgentOutcomeSchema = z
  .object({
    kind: z.literal("terminal_success"),
    session_id: z.string().min(1),
    final_message_id: z.string().min(1),
    handoff: z.string().min(1),
    worktree: SubagentWorktreeSummarySchema.optional(),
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

async function resolveTargetModel(
  modelOverride: string | undefined,
  sessionID: string,
  extraModel: unknown,
): Promise<ParentModel> {
  if (modelOverride) {
    const parsed = Provider.parseModel(modelOverride)
    const config = await EffectiveConfig.effective({ sessionID })
    const resolved = await Provider.getModel(parsed.providerID, parsed.modelID, { config })
    return { providerID: resolved.providerID, id: resolved.id }
  }
  return requireParentModel(extraModel)
}

function delegatedInstruction(input: {
  instruction: string
  parentAgent: "coding" | "chat" | "work"
  readOnly?: boolean
  forked?: boolean
  worktreeDirectory?: string
}): string {
  return [
    `You are a session-local child of the ${input.parentAgent} assistant.`,
    input.forked
      ? "You were forked from the parent conversation history; use prior messages purely as inherited context and complete only the bounded delegated instruction below."
      : "Complete the bounded instruction below in this independent context.",
    "",
    input.readOnly
      ? "This is a read-only delegated investigation, not an engine task or expert-squad dispatch. Do not create or manage tasks, goals, Mission state, schedules, or further child agents. Workspace mutation and shell tools are disabled; inspect files and report verified findings only."
      : input.worktreeDirectory
        ? `This is an isolated Git-worktree delegated execution, not an engine task or expert-squad dispatch. Do not create or manage tasks, goals, Mission state, schedules, or further child agents. Your bound working directory is ${input.worktreeDirectory} (detached Git worktree at HEAD), so your file edits will not collide with the parent or sibling subagents; leave your verified changes in place for the parent assistant to inspect.`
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

type DelegateAgentMetadata = {
  parentSessionID: string
  agent: "coding" | "chat" | "work"
  childSessionID?: string
  count?: number
  allSettled?: boolean
  timedOut?: boolean
  background?: boolean
  forked?: boolean
  isolation?: "shared" | "worktree"
  worktreeDirectory?: string | null
  childToolCalls?: number
  latestChildTool?: string
}

function subscribeLiveChildProgress(input: {
  childSessionID: string
  baseTitle: string
  baseMetadata: DelegateAgentMetadata
  publishMetadata: (payload: { title?: string; metadata?: DelegateAgentMetadata }) => void
}): () => void {
  let cursorSeq = SessionEventLog.latestSeq(input.childSessionID)
  let childToolCalls = 0
  let latestChildTool: string | undefined
  return SessionEventLog.subscribeWake(input.childSessionID, () => {
    try {
      const events = SessionEventLog.list(input.childSessionID, { afterSeq: cursorSeq })
      if (events.length === 0) return
      let updated = false
      for (const ev of events) {
        if (ev.seq > cursorSeq) cursorSeq = ev.seq
        if (ev.kind === "tool_call") {
          childToolCalls += 1
          if (typeof ev.payload.tool === "string" && ev.payload.tool) {
            latestChildTool = ev.payload.tool
          }
          updated = true
        }
      }
      if (updated) {
        input.publishMetadata({
          title: latestChildTool ? `${input.baseTitle} · ${latestChildTool}` : input.baseTitle,
          metadata: {
            ...input.baseMetadata,
            childToolCalls,
            ...(latestChildTool ? { latestChildTool } : {}),
          },
        })
      }
    } catch {
      // Non-fatal UI progress telemetry.
    }
  })
}

export const DelegateAgentTool = Tool.define<typeof DelegateAgentParameters, DelegateAgentMetadata>(DELEGATE_AGENT_TOOL_ID, {
  description:
    "Manage session-local child agents for the current Coding, Chat, or Work request (`action`: `spawn` | `resume` | `wait` | `cancel` | `discard` | `list`). Use `spawn` (optionally with `read_only: true`, `isolation: 'worktree'` for parallel writable Git worktree isolation, `fork_context: true` to inherit parent context, `background: true` for non-blocking parallel work, or `model` override), `resume` to send follow-up instructions to an existing `session_id` in its original execution directory, `wait` (`session_id` / `session_ids`, `wait_ms`) to collect background results, `cancel` to stop a running child while preserving its worktree artifacts, `discard` to explicitly abandon and remove an isolated worktree, and `list` to inspect owned child sessions.",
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
    const action = input.action ?? "spawn"

    if (action === "list") {
      const runs = SubagentRuntime.listManagedRuns(parent.id)
      return {
        title: `Subagents (${runs.length})`,
        metadata: { parentSessionID: parent.id, agent: ctx.agent, count: runs.length },
        output: JSON.stringify({ kind: "subagent_list", count: runs.length, subagents: runs }),
      }
    }

    if (action === "wait") {
      const targetIDs = input.session_ids ? [...new Set(input.session_ids)] : [input.session_id!]
      const ownedByID = new Map<string, SessionLocalDelegationMetadata>()
      for (const id of targetIDs) {
        const owned = await assertOwnedChildSession(parent.id, id)
        ownedByID.set(id, owned.delegation)
      }
      const waitMs = Math.min(input.wait_ms ?? DEFAULT_SUBAGENT_WAIT_MS, MAX_SUBAGENT_WAIT_MS)
      using deadline = createToolExecutionDeadline({
        timeoutMs: Math.max(1_000, waitMs + 2_000),
        settlementMs: 5_000,
        signal: ctx.abort,
      })
      await using _hold = await observeToolExecutionDeadline(ctx.extra, deadline)
      const waited = await SubagentRuntime.waitManagedRuns({
        parentSessionID: parent.id,
        sessionIDs: targetIDs,
        waitMs,
        signal: ctx.abort,
      })
      const worktreeSummaries = new Map<string, SubagentWorktreeSummary>()
      for (const snap of waited.snapshots) {
        if (snap.status === "running") continue
        const delegation = ownedByID.get(snap.sessionID)
        if (!delegation) continue
        const summary = await inspectSubagentWorktree(delegation)
        if (summary) worktreeSummaries.set(snap.sessionID, summary)
      }
      if (targetIDs.length === 1 && waited.allSettled && waited.snapshots[0]?.status === "completed") {
        const single = waited.snapshots[0]
        if (single.finalMessageID && single.handoff) {
          const wtSummary = worktreeSummaries.get(single.sessionID)
          return {
            title: single.title,
            metadata: {
              childSessionID: single.sessionID,
              parentSessionID: parent.id,
              agent: ctx.agent,
              ...(wtSummary ? { isolation: "worktree" as const, worktreeDirectory: wtSummary.worktree_path } : {}),
            },
            output: JSON.stringify(
              DelegateAgentOutcomeSchema.parse({
                kind: "terminal_success",
                session_id: single.sessionID,
                final_message_id: single.finalMessageID,
                handoff: single.handoff,
                ...(wtSummary ? { worktree: wtSummary } : {}),
              }),
            ),
          }
        }
      }
      return {
        title: waited.allSettled
          ? `Subagents settled (${waited.snapshots.length})`
          : `Subagents running (${waited.snapshots.filter((s) => s.status === "running").length}/${waited.snapshots.length})`,
        metadata: { parentSessionID: parent.id, agent: ctx.agent, allSettled: waited.allSettled, timedOut: waited.timedOut },
        output: JSON.stringify({
          kind: waited.allSettled ? "wait_settled" : "wait_pending",
          all_settled: waited.allSettled,
          timed_out: waited.timedOut,
          subagents: waited.snapshots.map((snap) => {
            const wt = worktreeSummaries.get(snap.sessionID)
            return wt ? { ...snap, worktree: wt } : snap
          }),
        }),
      }
    }

    if (action === "cancel") {
      const targetID = input.session_id!
      const receipt = await cancelManagedSubagent({
        parentSessionID: parent.id,
        sessionID: targetID,
        reason: `Interrupted via delegate_agent(action="cancel") by parent session ${parent.id}`,
      })
      return {
        title: receipt.cancelled ? `Cancelled ${receipt.session_id}` : `Already settled ${receipt.session_id}`,
        metadata: {
          childSessionID: receipt.session_id,
          parentSessionID: parent.id,
          agent: ctx.agent,
          ...(receipt.worktree
            ? { isolation: "worktree" as const, worktreeDirectory: receipt.worktree.worktree_path }
            : {}),
        },
        output: JSON.stringify({
          kind: receipt.kind,
          session_id: receipt.session_id,
          status: receipt.status,
          cancelled: receipt.cancelled,
          already_settled: receipt.already_settled,
          ...(receipt.worktree ? { worktree: receipt.worktree } : {}),
        }),
      }
    }

    if (action === "discard") {
      const targetID = input.session_id!
      const receipt = await discardManagedSubagent({
        parentSessionID: parent.id,
        sessionID: targetID,
        reason: `Discarded via delegate_agent(action="discard") by parent session ${parent.id}`,
      })
      return {
        title: `Discarded ${receipt.session_id}`,
        metadata: {
          childSessionID: receipt.session_id,
          parentSessionID: parent.id,
          agent: ctx.agent,
          ...(receipt.had_worktree ? { isolation: "worktree" as const, worktreeDirectory: null } : {}),
        },
        output: JSON.stringify({
          kind: receipt.kind,
          session_id: receipt.session_id,
          status: receipt.status,
          had_worktree: receipt.had_worktree,
          worktree_cleaned_up: receipt.worktree_cleaned_up,
          worktree_path: receipt.worktree_path,
          discarded_commits: receipt.discarded_commits,
          discarded_files: receipt.discarded_files,
        }),
      }
    }

    const background = input.background === true
    const backgroundController = background ? new AbortController() : undefined
    const runSignal = backgroundController ? backgroundController.signal : ctx.abort

    if (action === "resume") {
      const targetID = input.session_id!
      const { child, delegation } = await assertOwnedChildSession(parent.id, targetID)
      const activeManaged = SubagentRuntime.getManagedRun(parent.id, targetID)
      if (activeManaged?.status === "running") {
        throw new Error(
          `Subagent session '${targetID}' is still running; call delegate_agent with action='wait' or action='cancel' before resuming it.`,
        )
      }
      const inheritedReadOnly = delegation.readOnly === true
      const readOnly = inheritedReadOnly || input.read_only === true
      // Strictly validate isolated worktree presence & match; never fall back to parent.directory.
      const inheritedWorktreeDir = assertSubagentWorktreeResumable(child, delegation)
      const executionDirectory = inheritedWorktreeDir ?? child.directory
      const inheritedModel = typeof delegation.model === "string" && delegation.model.trim() ? delegation.model : undefined
      const model = await resolveTargetModel(input.model ?? inheritedModel, ctx.sessionID, ctx.extra?.model)
      const profile = AgentProfileRegistry.resolveDelegatedProfile({ readOnly })
      const childPermission = AgentProfileRegistry.mergeDelegatedPermissions(profile, parent.permission)
      const handle = await SubagentRuntime.resume({
        sessionID: child.id,
        parentSessionID: parent.id,
        projectDirectory: executionDirectory,
        agent: ctx.agent,
        author: ctx.agent,
        model: { providerID: model.providerID, modelID: model.id },
        promptText: input.instruction!,
        tools: profile.toolSet.defaultSwitches,
        permission: childPermission,
        signal: runSignal,
        ...(inheritedWorktreeDir
          ? {
              withExecutionContext: async <T>(fn: () => Promise<T>): Promise<T> =>
                await Instance.provide({ directory: inheritedWorktreeDir, fn }),
            }
          : {}),
        fallbackCancellation: {
          actor: "runtime",
          source: "delegate_agent.parent_signal",
          surface: "agent",
          requestID: ctx.callID,
          reason: background ? "delegate_agent background run cancelled" : "delegate_agent parent signal aborted",
          messageID: ctx.messageID,
          toolCallID: ctx.callID,
        },
        onSessionStarted: (started) => {
          ctx.metadata({
            title: started.title,
            metadata: {
              childSessionID: started.id,
              parentSessionID: parent.id,
              agent: ctx.agent,
              ...(inheritedWorktreeDir ? { isolation: "worktree" as const, worktreeDirectory: inheritedWorktreeDir } : {}),
            },
          })
        },
        classifyFinalMessageError: ({ session, agent, finalMessage }) =>
          buildHardErrorFromFinalMessage({ kind: session.kind, agentName: agent, finalMessage }),
        createRunError: (kind, message) => new AgentRunError(kind, message),
      })
      const registered = SubagentRuntime.registerManagedRun({
        parentSessionID: parent.id,
        handle,
        agent: ctx.agent,
        model: { providerID: model.providerID, modelID: model.id },
        readOnly,
        forked: delegation.forked === true,
        controller: backgroundController,
      })
      if (background) {
        return {
          title: handle.session.title,
          metadata: {
            childSessionID: handle.session.id,
            parentSessionID: parent.id,
            agent: ctx.agent,
            background: true,
            ...(inheritedWorktreeDir ? { isolation: "worktree" as const, worktreeDirectory: inheritedWorktreeDir } : {}),
          },
          output: JSON.stringify({
            kind: "running",
            session_id: registered.sessionID,
            status: "running",
            read_only: registered.readOnly,
            ...(inheritedWorktreeDir ? { isolation: "worktree", worktree_path: inheritedWorktreeDir } : {}),
          }),
        }
      }
      const unsubResumeProgress = subscribeLiveChildProgress({
        childSessionID: handle.session.id,
        baseTitle: handle.session.title,
        baseMetadata: {
          childSessionID: handle.session.id,
          parentSessionID: parent.id,
          agent: ctx.agent,
          ...(inheritedWorktreeDir ? { isolation: "worktree", worktreeDirectory: inheritedWorktreeDir } : {}),
        },
        publishMetadata: (payload) => ctx.metadata(payload),
      })
      let outcome: Awaited<ReturnType<typeof SubagentRuntime.awaitResult>>
      try {
        outcome = await SubagentRuntime.awaitResult(handle)
      } finally {
        unsubResumeProgress()
      }
      const wtSummary = await inspectSubagentWorktree(delegation)
      return {
        title: outcome.session.title,
        metadata: {
          childSessionID: outcome.session.id,
          parentSessionID: parent.id,
          agent: ctx.agent,
          ...(wtSummary ? { isolation: "worktree" as const, worktreeDirectory: wtSummary.worktree_path } : {}),
        },
        output: JSON.stringify(
          DelegateAgentOutcomeSchema.parse({
            kind: "terminal_success",
            session_id: outcome.session.id,
            final_message_id: outcome.finalMessageID,
            handoff: outcome.handoff,
            ...(wtSummary ? { worktree: wtSummary } : {}),
          }),
        ),
      }
    }

    // action === "spawn" (or omitted)
    const readOnly = input.read_only === true
    const forkContext = input.fork_context === true
    const worktreeIsolated = input.isolation === "worktree"
    const model = await resolveTargetModel(input.model, ctx.sessionID, ctx.extra?.model)
    const profile = AgentProfileRegistry.resolveDelegatedProfile({ readOnly })
    const childPermission = AgentProfileRegistry.mergeDelegatedPermissions(profile, parent.permission)
    const createdWorktree = worktreeIsolated ? await createSubagentWorktree(Instance.worktree) : undefined
    const childDirectory = createdWorktree ? createdWorktree.worktreeDir : parent.directory
    const delegationInner: SessionLocalDelegationMetadata & Record<string, unknown> = {
      kind: "session-local",
      profileID: profile.id,
      parentAgent: ctx.agent,
      parentMessageID: ctx.messageID,
      parentToolCallID: ctx.callID,
      ...(readOnly ? { readOnly: true } : {}),
      ...(forkContext ? { forked: true } : {}),
      ...(input.model ? { model: `${model.providerID}/${model.id}` } : {}),
      ...(createdWorktree
        ? {
            worktreeIsolation: true,
            worktreeDirectory: createdWorktree.worktreeDir,
            baseWorktree: createdWorktree.baseWorktree,
            baseHead: createdWorktree.baseHead,
            worktreeBaselineDigests: createdWorktree.baselineDigests,
            worktreeState: "active" satisfies SubagentWorktreeState,
          }
        : {}),
    }
    const delegationMetadata = {
      delegation: delegationInner,
    }
    const commonTurnInput = {
      parentSessionID: parent.id,
      projectDirectory: childDirectory,
      agent: ctx.agent,
      author: ctx.agent,
      model: { providerID: model.providerID, modelID: model.id },
      promptText: delegatedInstruction({
        instruction: input.instruction!,
        parentAgent: ctx.agent,
        readOnly,
        forked: forkContext,
        ...(createdWorktree ? { worktreeDirectory: createdWorktree.worktreeDir } : {}),
      }),
      tools: profile.toolSet.defaultSwitches,
      permission: childPermission,
      signal: runSignal,
      ...(createdWorktree
        ? {
            withExecutionContext: async <T>(fn: () => Promise<T>): Promise<T> =>
              await Instance.provide({ directory: createdWorktree.worktreeDir, fn }),
          }
        : {}),
      fallbackCancellation: {
        actor: "runtime" as const,
        source: "delegate_agent.parent_signal" as const,
        surface: "agent",
        requestID: ctx.callID,
        reason: background ? "delegate_agent background run cancelled" : "delegate_agent parent signal aborted",
        messageID: ctx.messageID,
        toolCallID: ctx.callID,
      },
      onSessionStarted: (child: Session.Info) => {
        ctx.metadata({
          title: child.title,
          metadata: {
            childSessionID: child.id,
            parentSessionID: parent.id,
            agent: ctx.agent,
            ...(createdWorktree ? { isolation: "worktree" as const, worktreeDirectory: createdWorktree.worktreeDir } : {}),
          },
        })
      },
      classifyFinalMessageError: ({
        session,
        agent,
        finalMessage,
      }: {
        session: Session.Info
        agent: string
        finalMessage: Parameters<typeof buildHardErrorFromFinalMessage>[0]["finalMessage"]
      }) => buildHardErrorFromFinalMessage({ kind: session.kind, agentName: agent, finalMessage }),
      createRunError: (kind: Session.Info["kind"], message: string) => new AgentRunError(kind, message),
    }

    let handle: SubagentRunHandle
    try {
      if (forkContext) {
        handle = await SubagentRuntime.fork({
          ...commonTurnInput,
          sourceSessionID: parent.id,
          directory: childDirectory,
          purpose: "fork",
          title: `Delegated (fork): ${input.instruction!.slice(0, 72)}`,
          metadata: delegationMetadata,
        })
      } else {
        handle = await SubagentRuntime.spawn({
          ...commonTurnInput,
          kind: "assistant",
          parentID: parent.id,
          directory: childDirectory,
          title: `Delegated: ${input.instruction!.slice(0, 80)}`,
          metadata: delegationMetadata,
        })
      }
    } catch (spawnError) {
      if (createdWorktree) {
        await removeSubagentWorktree(createdWorktree.baseWorktree, createdWorktree.worktreeDir).catch(() => undefined)
      }
      throw spawnError
    }

    const registered = SubagentRuntime.registerManagedRun({
      parentSessionID: parent.id,
      handle,
      agent: ctx.agent,
      model: { providerID: model.providerID, modelID: model.id },
      readOnly,
      forked: forkContext,
      controller: backgroundController,
    })

    if (background) {
      return {
        title: handle.session.title,
        metadata: {
          childSessionID: handle.session.id,
          parentSessionID: parent.id,
          agent: ctx.agent,
          background: true,
          ...(forkContext ? { forked: true } : {}),
          ...(createdWorktree ? { isolation: "worktree" as const, worktreeDirectory: createdWorktree.worktreeDir } : {}),
        },
        output: JSON.stringify({
          kind: "running",
          session_id: registered.sessionID,
          status: "running",
          read_only: registered.readOnly,
          forked: registered.forked,
          ...(createdWorktree ? { isolation: "worktree", worktree_path: createdWorktree.worktreeDir } : {}),
        }),
      }
    }

    const unsubProgress = subscribeLiveChildProgress({
      childSessionID: handle.session.id,
      baseTitle: handle.session.title,
      baseMetadata: {
        childSessionID: handle.session.id,
        parentSessionID: parent.id,
        agent: ctx.agent,
        ...(createdWorktree ? { isolation: "worktree", worktreeDirectory: createdWorktree.worktreeDir } : {}),
      },
      publishMetadata: (payload) => ctx.metadata(payload),
    })

    let outcome: Awaited<ReturnType<typeof SubagentRuntime.awaitResult>>
    try {
      outcome = await SubagentRuntime.awaitResult(handle)
    } finally {
      unsubProgress()
    }

    const wtSummary = await inspectSubagentWorktree(delegationInner)
    const output = JSON.stringify(
      DelegateAgentOutcomeSchema.parse({
        kind: "terminal_success",
        session_id: outcome.session.id,
        final_message_id: outcome.finalMessageID,
        handoff: outcome.handoff,
        ...(wtSummary ? { worktree: wtSummary } : {}),
      }),
    )
    return {
      title: outcome.session.title,
      metadata: {
        childSessionID: outcome.session.id,
        parentSessionID: parent.id,
        agent: ctx.agent,
        ...(wtSummary ? { isolation: "worktree" as const, worktreeDirectory: wtSummary.worktree_path } : {}),
      },
      output,
    }
  },
})
