import { AgentProfileRegistry } from "@/agent/profile"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { EffectiveConfig } from "@/config/effective"
import { runWithInitializedIndependentProject } from "@/project/independent-project-execution"
import { Instance } from "@/project/instance"
import { Provider } from "@/provider/provider"
import {
  DEFAULT_SUBAGENT_WAIT_MS,
  MAX_SUBAGENT_WAIT_MS,
  SubagentSessionIDSchema,
  SubagentSessionIDsSchema,
  validateSubagentTargets,
} from "@/runtime/harness-protocol"
import {
  SubagentRuntime,
  type ManagedSubagentRunSnapshot,
  type SubagentRunHandle,
  type SubagentTurnExecutionInput,
} from "@/runtime/subagent-runtime"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { BackgroundWakeup } from "@/session/background-wakeup"
import { SessionEventLog } from "@/session/event-log"
import { SessionPromptState } from "@/session/prompt/state"
import { waitManagedSubagents } from "@/session/subagent-wait"
import { rollbackCreatedWorktree } from "@/worktree/rollback"
import {
  applyManagedSubagent,
  assertOwnedChildSession,
  assertSubagentWorktreeResumable,
  cancelManagedSubagent,
  createSubagentWorktree,
  discardManagedSubagent,
  inspectSubagentWorktree,
  readSessionDelegationMetadata,
  removeSubagentWorktree,
  SubagentWorktreeSummarySchema,
  type SessionLocalDelegationMetadata,
  type SubagentWorktreeState,
  type SubagentWorktreeSummary,
} from "@/session/subagent-worktree"
import { deriveTitle } from "@/title/derive"
import {
  WORK_ARTIFACT_DELIVER_TOOL_ID,
  WORK_ARTIFACT_INSPECT_TOOL_ID,
  WORK_ARTIFACT_VALIDATE_TOOL_ID,
} from "@/work-artifact/profile-registry"
import z from "zod"
import { numericInput } from "@opencorvus-ai/util/fn"
import { createToolWaitDeadline, observeToolExecutionDeadline } from "./execution-deadline"
import { LIVE_OUTPUT_PREVIEW_BYTES } from "./live-metadata-sink"
import { Tool } from "./tool"
import { Truncate } from "./truncation"

const DELEGATE_AGENT_TOOL_ID = "delegate_agent" as const
const WORKTREE_CONTEXT =
  "A worktree starts with the parent's uncommitted changes and non-ignored new files. Top-level node_modules and .venv may be shared."

const DelegateAgentParameters = z
  .object({
    action: z
      .enum(["spawn", "resume", "wait", "cancel", "discard", "apply", "list"])
      .optional()
      .describe("Default 'spawn'. Use 'list' for status and 'wait' for results. For truncated results read full_output_path when available or wait by individual session_id for a batch."),
    offset: numericInput(z.number().int().nonnegative())
      .optional()
      .describe("List only. Start at this zero-based position. Continue with next_offset while has_more is true."),
    instruction: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Brief for spawn or follow-up for resume"),
    session_id: SubagentSessionIDSchema
      .optional()
      .describe("One child for resume, wait, cancel, discard or apply. For wait choose this or session_ids."),
    session_ids: SubagentSessionIDsSchema
      .optional()
      .describe("Batch wait only. Supply instead of session_id."),
    read_only: z
      .boolean()
      .optional()
      .describe("Spawn or resume without writes or shell. Defaults to false on spawn. Resume preserves earlier restrictions."),
    fork_context: z
      .boolean()
      .optional()
      .describe("Fork parent transcript on spawn"),
    background: z
      .boolean()
      .optional()
      .describe("Spawn or resume and return session_id immediately. Access and workspace stay the same."),
    wait_ms: numericInput(z.number().int().min(0).max(MAX_SUBAGENT_WAIT_MS))
      .optional()
      .describe(`Only for wait, in ms (default ${DEFAULT_SUBAGENT_WAIT_MS}, max ${MAX_SUBAGENT_WAIT_MS})`),
    model: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("`providerID/modelID` override for spawn or resume"),
    isolation: z
      .enum(["shared", "worktree"])
      .optional()
      .describe(`Spawn only. Shared workspace by default. ${WORKTREE_CONTEXT}`),
    cleanup: z
      .boolean()
      .optional()
      .describe("Clean up isolated worktree after successful apply (default true)"),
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
    validateSubagentTargets(ctx, action, value.session_id, value.session_ids, value.wait_ms, ["session_id", "session_ids", "wait_ms"])
    function only(fields: (keyof typeof value)[], ...actions: (typeof action)[]) {
      if (actions.includes(action)) return
      for (const field of fields) {
        if (value[field] !== undefined) ctx.addIssue({
          code: "custom",
          path: [field],
          message: `${field} can only be specified when action is '${actions.join("' or '")}'`,
        })
      }
    }
    only(["instruction", "background", "model", "read_only"], "spawn", "resume")
    only(["isolation", "fork_context"], "spawn")
    only(["cleanup"], "apply")
    only(["offset"], "list")
    if (action === "spawn" && value.isolation === "worktree" && value.read_only === true) {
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
    hook_feedback: z.array(z.string()).optional(),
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
  readOnly: boolean
  forked: boolean
  resume: boolean
  worktreeDirectory?: string
}): string {
  if (input.resume && !input.readOnly) return input.instruction
  const access = input.readOnly
    ? "Read-only delegation. Inspect and report findings without workspace changes or shell commands."
    : input.worktreeDirectory
      ? `Work in the detached Git worktree at ${input.worktreeDirectory}. ${WORKTREE_CONTEXT} Preserve inherited edits and leave your verified changes here for the parent to inspect.`
      : "You share the parent's workspace. Preserve unrelated changes and modify files only when the brief clearly requires it."
  const scope = [access]
  if (input.parentAgent === "work") {
    scope.push(input.readOnly
      ? `You may inspect Work Artifacts with ${WORK_ARTIFACT_INSPECT_TOOL_ID}. Leave changes, validation and delivery to the parent.`
      : `You may inspect and validate Work Artifacts with ${WORK_ARTIFACT_INSPECT_TOOL_ID} and ${WORK_ARTIFACT_VALIDATE_TOOL_ID}. Only the parent can use ${WORK_ARTIFACT_DELIVER_TOOL_ID}.`)
  }
  if (input.resume) return [...scope, "", input.instruction].join("\n")
  return [
    `You are a session-local child of the ${input.parentAgent} assistant.`,
    input.forked
      ? "You were forked from the parent conversation history; use prior messages purely as inherited context and complete only the bounded delegated instruction below."
      : "Complete the bounded instruction below in this independent context.",
    "",
    "This is not an engine task or expert-squad dispatch. Do not create or manage tasks, goals, Mission state, schedules, or further child agents.",
    ...scope,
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
  returned?: number
  offset?: number
  hasMore?: boolean
  nextOffset?: number | null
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
  return SessionEventLog.subscribeWake(input.childSessionID, batch => {
    const throughSeq = batch.at(-1)!.seq
    if (throughSeq <= cursorSeq) return
    // A gap may contain calls from another writer, even if this batch has none.
    if (batch[0]!.seq === cursorSeq + 1 && !batch.some(event => event.kind === "tool_call")) {
      cursorSeq = throughSeq
      return
    }
    const events = SessionEventLog.list(input.childSessionID, {
      afterSeq: cursorSeq, throughSeq, kinds: ["tool_call"],
    })
    cursorSeq = throughSeq
    if (!events.length) return
    childToolCalls += events.length
    for (const { payload } of events) {
      if (typeof payload.tool === "string" && payload.tool) latestChildTool = payload.tool
    }
    input.publishMetadata({
      title: latestChildTool ? `${input.baseTitle} · ${latestChildTool}` : input.baseTitle,
      metadata: { ...input.baseMetadata, childToolCalls, ...(latestChildTool ? { latestChildTool } : {}) },
    })
  })
}

function childMetadata({ parentSessionID, agent }: DelegateAgentMetadata, childSessionID: string, directory?: string | null) {
  return {
    parentSessionID, agent, childSessionID,
    ...(directory !== undefined && { isolation: "worktree" as const, worktreeDirectory: directory }),
  }
}

function subagentBatchOutput(header: object, subagents: readonly ManagedSubagentRunSnapshot[]) {
  return Truncate.structuredOutput({ ...header, subagents }, () => ({
    ...header,
    subagents: subagents.map(({ sessionID, status, finalMessageID }) => ({ sessionID, status, finalMessageID })),
  }))
}

function worktreePreview(worktree?: SubagentWorktreeSummary) {
  if (!worktree) return
  return {
    isolation: worktree.isolation, state: worktree.state, worktree_path: worktree.worktree_path,
    has_changes: worktree.has_changes, cleaned_up: worktree.cleaned_up, base_head_unknown: worktree.base_head_unknown,
    changed_file_count: worktree.changed_files.length, commit_count: worktree.commits.length,
  }
}

function completedSubagentResult(
  parent: DelegateAgentMetadata,
  child: { id: string; title: string },
  finalMessageID: string,
  handoff: string,
  worktree?: SubagentWorktreeSummary,
  hookFeedback?: readonly string[],
) {
  const identity = { kind: "terminal_success", session_id: child.id, final_message_id: finalMessageID }
  const feedback = hookFeedback?.length ? [...hookFeedback] : undefined
  return {
    title: child.title,
    metadata: childMetadata(parent, child.id, worktree?.worktree_path),
    ...Truncate.structuredOutput(
      DelegateAgentOutcomeSchema.parse({
        ...identity,
        handoff,
        ...(feedback ? { hook_feedback: feedback } : {}),
        worktree,
      }),
      recoverable => ({
        ...identity,
        handoff_preview: Truncate.headTailPreview(handoff, { maxBytes: LIVE_OUTPUT_PREVIEW_BYTES, recoverable }),
        ...(feedback ? { hook_feedback: feedback } : {}),
        worktree: worktreePreview(worktree),
      }),
    ),
  }
}

async function settleManagedSubagentRun(input: {
  parentDirectory: string
  originMessageID: string
  agent: "coding" | "chat" | "work"
  handle: SubagentRunHandle
  background: boolean
  worktreeDirectory?: string
  publishMetadata: (payload: { title?: string; metadata?: DelegateAgentMetadata }) => void
}) {
  const delegation = readSessionDelegationMetadata(input.handle.session)
  const registered = SubagentRuntime.registerManagedRun(input.handle, input.background
    ? (snapshot, isConsumed) => BackgroundWakeup.notifySubagentSettled({
        directory: input.parentDirectory,
        originMessageID: input.originMessageID,
        inspectWorktree: () => inspectSubagentWorktree(delegation),
        snapshot,
        isConsumed,
      })
    : undefined)
  const owner = { parentSessionID: registered.parentSessionID, agent: input.agent }
  const metadata = childMetadata(owner, registered.sessionID, input.worktreeDirectory)
  if (input.background) {
    return {
      title: registered.title,
      metadata: { ...metadata, background: true, forked: registered.forked },
      output: JSON.stringify({
        kind: "running",
        session_id: registered.sessionID,
        status: "running",
        read_only: registered.readOnly,
        isolation: input.worktreeDirectory ? "worktree" : "shared",
        forked: registered.forked,
        ...(input.worktreeDirectory
          ? { worktree_path: input.worktreeDirectory }
          : {}),
      }),
    }
  }

  const unsubProgress = subscribeLiveChildProgress({
    childSessionID: registered.sessionID,
    baseTitle: registered.title,
    baseMetadata: metadata,
    publishMetadata: input.publishMetadata,
  })
  let outcome: Awaited<ReturnType<typeof SubagentRuntime.awaitResult>>
  try {
    outcome = await SubagentRuntime.awaitResult(input.handle)
  } finally {
    unsubProgress()
  }

  return completedSubagentResult(
    owner,
    outcome.session,
    outcome.finalMessageID,
    outcome.handoff,
    await inspectSubagentWorktree(delegation),
    outcome.hookFeedback,
  )
}

export const DelegateAgentTool = Tool.define<typeof DelegateAgentParameters, DelegateAgentMetadata>(DELEGATE_AGENT_TOOL_ID, {
  description:
    "Manage session-local child agents. Spawn or resume a child, list status, or wait for results. `apply` merges isolated worktree edits, `cancel` keeps the worktree, and `discard` deletes it.",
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
    const owner = { parentSessionID: parent.id, agent: ctx.agent } as const
    const action = input.action ?? "spawn"

    if (action === "list") {
      const { runs, total, returned, offset, hasMore, nextOffset } = SubagentRuntime.listManagedRunPage(parent.id, input.offset)
      const header = { kind: "subagent_list", count: total, returned, offset, has_more: hasMore, next_offset: nextOffset }
      return {
        title: `Subagents (${returned === total ? total : `${returned}/${total}`})`,
        metadata: { ...owner, count: total, returned, offset, hasMore, nextOffset },
        ...subagentBatchOutput(header, runs.map(({ handoff, error, ...summary }) => summary)),
      }
    }

    if (action === "wait") {
      const waitMs = input.wait_ms ?? DEFAULT_SUBAGENT_WAIT_MS
      using deadline = createToolWaitDeadline(waitMs, ctx.abort)
      await observeToolExecutionDeadline(ctx.extra, deadline)
      const waited = await waitManagedSubagents({
        delivery: ctx.delivery,
        parentSessionID: parent.id,
        sessionIDs: input.session_ids ?? [input.session_id!],
        waitMs,
        signal: deadline.signal,
      })
      if (waited.snapshots.length === 1 && waited.snapshots[0]?.status === "completed") {
        const single = waited.snapshots[0]
        if (single.finalMessageID && single.handoff) {
          return completedSubagentResult(
            owner, { id: single.sessionID, title: single.title },
            single.finalMessageID, single.handoff, waited.worktrees[single.sessionID], single.hookFeedback,
          )
        }
      }
      const header = {
        kind: waited.allSettled ? "wait_settled" : "wait_pending",
        all_settled: waited.allSettled,
        timed_out: waited.timedOut,
      }
      const subagents = waited.snapshots.map(snap => {
        const worktree = waited.worktrees[snap.sessionID]
        return worktree ? { ...snap, worktree } : snap
      })
      const title = waited.allSettled
        ? `Subagents settled (${waited.snapshots.length})`
        : `Subagents running (${waited.snapshots.filter(s => s.status === "running").length}/${waited.snapshots.length})`
      return {
        title,
        metadata: { ...owner, allSettled: waited.allSettled, timedOut: waited.timedOut },
        ...subagentBatchOutput(header, subagents),
      }
    }

    if (action === "cancel") {
      const reason = `Interrupted via delegate_agent(action="cancel") by parent session ${parent.id}`
      const { snapshot, worktree, ...receipt } = await cancelManagedSubagent({
        delivery: ctx.delivery,
        parentSessionID: parent.id,
        sessionID: input.session_id!,
        reason,
        cancellation: {
          actor: "runtime",
          source: "delegate_agent.cancel",
          surface: "agent",
          requestID: ctx.callID,
          reason,
          messageID: ctx.messageID,
          toolCallID: ctx.callID,
        },
      })
      return {
        title: receipt.cancelled ? `Cancelled ${receipt.session_id}` : `Already settled ${receipt.session_id}`,
        metadata: childMetadata(owner, receipt.session_id, worktree?.worktree_path),
        ...Truncate.structuredOutput({ ...receipt, worktree }, () => ({ ...receipt, worktree: worktreePreview(worktree) })),
      }
    }

    if (action === "apply") {
      const effectiveCfg = await EffectiveConfig.effective({ sessionID: ctx.sessionID })
      const sandboxPolicy = Sandbox.resolvePolicy(Instance.worktree, {
        config: effectiveCfg.sandbox,
        securityPreset: effectiveCfg.security_preset,
        cwd: Instance.directory,
      })
      const receipt = await applyManagedSubagent({
        delivery: ctx.delivery,
        parentSessionID: parent.id,
        sessionID: input.session_id!,
        messageID: ctx.messageID,
        signal: ctx.abort,
        cleanup: input.cleanup,
        sandboxPolicy,
      })
      return {
        title: receipt.applied
          ? `Applied ${receipt.session_id} (${receipt.applied_files.length + receipt.deleted_files.length} files)`
          : `Apply conflict ${receipt.session_id} (${receipt.conflicts.length} files)`,
        metadata: childMetadata(owner, receipt.session_id, receipt.worktree_path),
        ...Truncate.structuredOutput(receipt, recoverable => {
          const { applied_files, deleted_files, conflicts, checkpoint_warning, ...decision } = receipt
          return {
            ...decision, applied_file_count: applied_files.length, deleted_file_count: deleted_files.length,
            conflict_count: conflicts.length, first_conflict: conflicts[0],
            checkpoint_warning: checkpoint_warning && Truncate.headTailPreview(checkpoint_warning, { maxBytes: LIVE_OUTPUT_PREVIEW_BYTES, recoverable }),
          }
        }),
      }
    }

    if (action === "discard") {
      const reason = `Discarded via delegate_agent(action="discard") by parent session ${parent.id}`
      const { snapshot, ...receipt } = await discardManagedSubagent({
        delivery: ctx.delivery,
        parentSessionID: parent.id,
        sessionID: input.session_id!,
        reason,
        cancellation: {
          actor: "runtime",
          source: "delegate_agent.discard",
          surface: "agent",
          requestID: ctx.callID,
          reason,
          messageID: ctx.messageID,
          toolCallID: ctx.callID,
        },
      })
      return {
        title: `Discarded ${receipt.session_id}`,
        metadata: childMetadata(owner, receipt.session_id, receipt.had_worktree ? null : undefined),
        ...Truncate.structuredOutput(receipt, () => {
          const { discarded_commits, discarded_files, ...decision } = receipt
          return { ...decision, discarded_commit_count: discarded_commits.length, discarded_file_count: discarded_files.length }
        }),
      }
    }

    const background = input.background === true

    const resumed = action === "resume" ? await assertOwnedChildSession(parent.id, input.session_id!) : undefined
    if (resumed && SubagentRuntime.getManagedRun(parent.id, resumed.child.id)?.status === "running") {
      throw new Error(
        `Subagent session '${resumed.child.id}' is still running; call delegate_agent with action='wait' or action='cancel' before resuming it.`,
      )
    }

    // Reserve before the first await following the ownership check. Registration
    // runs synchronously before returning the foreground or background promise.
    using start = resumed ? SessionPromptState.claimPromptStartReservation(resumed.child.id) : undefined
    const inherited = resumed?.delegation
    const readOnly = inherited?.readOnly === true || input.read_only === true
    const forkContext = resumed ? inherited?.forked === true : input.fork_context === true
    const inheritedDirectory = resumed ? assertSubagentWorktreeResumable(resumed.child, resumed.delegation) : undefined
    const inheritedModel = typeof inherited?.model === "string" && inherited.model.trim() ? inherited.model : undefined
    const model = await resolveTargetModel(input.model ?? inheritedModel, ctx.sessionID, ctx.extra?.model)
    const profile = AgentProfileRegistry.resolveDelegatedProfile({ readOnly })
    const createdWorktree = !resumed && input.isolation === "worktree" ? await createSubagentWorktree(Instance.worktree) : undefined
    const worktreeDirectory = inheritedDirectory ?? createdWorktree?.worktreeDir
    const childDirectory = worktreeDirectory ?? resumed?.child.directory ?? parent.directory
    const delegation: SessionLocalDelegationMetadata = inherited
      ? {
          ...inherited,
          parentAgent: ctx.agent,
          parentMessageID: ctx.messageID,
          parentToolCallID: ctx.callID,
          parentDirectory: parent.directory,
          background,
        }
      : {
          kind: "session-local",
          profileID: profile.id,
          parentAgent: ctx.agent,
          parentMessageID: ctx.messageID,
          parentToolCallID: ctx.callID,
          parentDirectory: parent.directory,
          ...(background ? { background: true } : {}),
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
                worktreeParentBaselineDigests: createdWorktree.parentBaselineDigests,
                worktreeState: "active" satisfies SubagentWorktreeState,
              }
            : {}),
        }
    if (resumed) {
      await Session.mergeMetadata({
        sessionID: resumed.child.id,
        patch: { delegation: delegation as Record<string, unknown> },
      })
    }
    const commonTurnInput: SubagentTurnExecutionInput = {
      agent: ctx.agent,
      author: ctx.agent,
      model: { providerID: model.providerID, modelID: model.id },
      promptText: delegatedInstruction({
        instruction: input.instruction!,
        parentAgent: ctx.agent,
        readOnly,
        forked: forkContext,
        worktreeDirectory,
        resume: Boolean(resumed),
      }),
      tools: { ...ctx.executionSurface?.switches, ...profile.toolSet.defaultSwitches },
      permission: AgentProfileRegistry.mergeDelegatedPermissions(profile, parent.permission),
      signal: background ? undefined : ctx.abort,
      // Detached background subagents outlive the parent HTTP turn and therefore
      // must own a fresh, independent project execution lease through terminal
      // status publication regardless of shared vs worktree isolation.
      withExecutionContext: background
        ? async <T>(fn: () => Promise<T>): Promise<T> =>
            await runWithInitializedIndependentProject({ directory: childDirectory, fn })
        : worktreeDirectory
          ? async <T>(fn: () => Promise<T>): Promise<T> => await Instance.provide({ directory: worktreeDirectory, fn })
          : undefined,
      fallbackCancellation: {
        actor: "runtime",
        source: "delegate_agent.parent_signal",
        surface: "agent",
        requestID: ctx.callID,
        reason: background ? "delegate_agent background run cancelled" : "delegate_agent parent signal aborted",
        messageID: ctx.messageID,
        toolCallID: ctx.callID,
      },
      onSessionStarted: (child) => {
        ctx.metadata({
          title: child.title,
          metadata: childMetadata(owner, child.id, worktreeDirectory),
        })
      },
    }

    let handle: SubagentRunHandle
    try {
      if (resumed) {
        handle = await SubagentRuntime.resume({
          ...commonTurnInput,
          sessionID: resumed.child.id,
          delegation: { parentID: parent.id, profileID: profile.id, readOnly },
        })
      } else if (forkContext) {
        handle = await SubagentRuntime.fork({
          ...commonTurnInput,
          sourceSessionID: parent.id,
          directory: childDirectory,
          purpose: "subagent",
          title: deriveTitle(input.instruction!, "Delegated (fork): "),
          metadata: { delegation },
        })
      } else {
        handle = await SubagentRuntime.spawn({
          ...commonTurnInput,
          kind: "assistant",
          parentID: parent.id,
          directory: childDirectory,
          title: deriveTitle(input.instruction!, "Delegated: "),
          metadata: { delegation },
        })
      }
    } catch (spawnError) {
      if (!createdWorktree) throw spawnError
      const { baseWorktree, worktreeDir } = createdWorktree
      return rollbackCreatedWorktree(worktreeDir, spawnError, () => removeSubagentWorktree(baseWorktree, worktreeDir))
    }

    return settleManagedSubagentRun({
      parentDirectory: parent.directory,
      originMessageID: ctx.messageID,
      agent: ctx.agent,
      handle,
      background,
      worktreeDirectory,
      publishMetadata: (payload) => ctx.metadata(payload),
    })
  },
})
