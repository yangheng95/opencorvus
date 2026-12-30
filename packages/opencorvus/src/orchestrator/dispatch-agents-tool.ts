import { DispatchOutcome, DispatchOutcomeSchema } from "@/agent/dispatch-outcome"
import {
  findDispatchLineageByCollectionMember,
} from "@/engine/dispatch-lineage"
import { findDispatchSettlementByDispatchID } from "@/engine/dispatch-settlement"
import { ControlLeaseFenceLostError } from "@/engine/control-lease"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { MessageStore } from "@/session/message-store"
import { Session } from "@/session"
import { isExecutionCancellationError } from "@/session/prompt/cancellation"
import { ToolPartProgressTable } from "@/session/session.sql"
import { Database, asc, eq } from "@/storage/db"
import { toolFailureCauseFromUnknown } from "@/session/tool-failure-cause"
import { rawToolResultOutput } from "@/session/tool-result-normalization"
import { bindToolDecisionDeclaration } from "@/tool/execution-mode"
import { orchestratorDecisionToolResultCommits } from "@/engine/decision-tool-names"
import { jsonSchema, tool } from "ai"
import type { JSONSchema7 } from "@ai-sdk/provider"
import { isDeepStrictEqual } from "node:util"
import z from "zod"
import {
  createDispatchAgentsInputSchema,
  detectOwnedPathOverlaps,
  type PersistedDispatchCollectionMemberInputSchema,
  readDispatchCollectionProgress,
  writeDispatchCollectionProgress,
  type DispatchCollectionMemberResult,
} from "./dispatch-agents-contract"
import { requireOrchestratorToolExecutionContext } from "./tool-execution-context"
import { dispatchAgentExecutionContract, type DispatchAgentExecutionContract } from "./dispatch-agent-tool"

type DispatchAgentTool = {
  inputSchema: unknown
  execute?: unknown
}

type DispatchAgentsRuntime = {
  afterMemberSettled?: (input: { outerToolPartID: string; memberIndex: number }) => void | Promise<void>
}

function persistedMemberProgress(outerToolPartID: string): DispatchCollectionMemberResult[] {
  const settled = new Map<number, DispatchCollectionMemberResult>()
  const facts = Database.use((db) =>
    db
      .select({ metadata: ToolPartProgressTable.metadata })
      .from(ToolPartProgressTable)
      .where(eq(ToolPartProgressTable.request_part_id, outerToolPartID))
      .orderBy(asc(ToolPartProgressTable.time_created), asc(ToolPartProgressTable.id))
      .all(),
  )
  for (const fact of facts) {
    for (const member of readDispatchCollectionProgress(fact.metadata)) {
      const existing = settled.get(member.member_index)
      if (existing && !isDeepStrictEqual(existing, member)) {
        throw new Error(
          `dispatch_agents persisted member checkpoint ${member.member_index} conflicts in outer ${outerToolPartID}`,
        )
      }
      settled.set(member.member_index, member)
    }
  }
  return [...settled.values()].sort((left, right) => left.member_index - right.member_index)
}

const productionRuntime: DispatchAgentsRuntime = {}

function readMemberSettlementAfterFailure(input: {
  outer: ReturnType<typeof requireOrchestratorToolExecutionContext>
  member: { index: number; name: string; target: string }
  memberCount: number
}): DispatchOutcome | undefined {
  const taskID = taskIDForSession(input.outer.orchestratorSessionID)
  if (!taskID) return undefined
  return Database.immediateTransaction(() => {
    const lineage = findDispatchLineageByCollectionMember({
      taskID,
      toolPartID: input.outer.toolPartID,
      toolCallID: input.outer.toolCallID,
      memberIndex: input.member.index,
      memberCount: input.memberCount,
    })
    if (!lineage) return undefined
    if (lineage.payload.target_agent_id !== input.member.target) {
      throw new Error(
        `dispatch_agents committed member ${input.member.index} target ${lineage.payload.target_agent_id} does not match ${input.member.target}`,
      )
    }
    return findDispatchSettlementByDispatchID({ taskID, dispatchID: lineage.dispatchID })?.payload.outcome
  })
}

/**
 * Execute the one real model-authored dispatch collection occurrence.
 *
 * The persisted outer Tool request owns the complete ordered member set. Each
 * immutable dispatch lineage binds that real Tool identity plus its member
 * index; the Host never manufactures child Tool calls or a second frontier
 * state. Individual workers still use the canonical dispatch_agent runtime.
 */
function createDispatchAgentsToolWithRuntime(
  dispatchAgentTool: DispatchAgentTool,
  runtime: DispatchAgentsRuntime,
  child: DispatchAgentExecutionContract,
) {
  const executeMember = dispatchAgentTool.execute
  if (typeof executeMember !== "function") throw new Error("dispatch_agents requires an executable dispatch_agent Tool")
  const inputSchema = createDispatchAgentsInputSchema(child.inputSchema)
  const providerInputSchema = jsonSchema<z.infer<typeof inputSchema>>(
    z.toJSONSchema(inputSchema, { target: "draft-7", cycles: "ref", reused: "ref" }) as unknown as JSONSchema7,
    {
      validate(value) {
        const parsed = inputSchema.safeParse(value)
        return parsed.success ? { success: true, value: parsed.data } : { success: false, error: parsed.error }
      },
    },
  )

  const collectionTool = tool({
    description:
      "Describe and submit one complete dependency-ready Agent frontier in this visible Tool call. team is the structured Task-local team/workflow description and aligns by index with dispatches. The persisted call is the one collection occurrence; each member binds its exact index to this call and starts through the canonical dispatch runtime. The Host does not choose members, infer dependencies, add work, or manufacture nested Tool calls. Use one call for all currently independent members; use a later call only after real predecessor evidence opens another frontier.",
    inputSchema: providerInputSchema,
    execute: async (rawInput, options) => {
      const parsed = inputSchema.parse(rawInput)
      const outer = requireOrchestratorToolExecutionContext(options, "dispatch_agents")
      if (outer.visibleToolName !== "dispatch_agents") {
        throw new Error(`dispatch_agents cannot execute under visible Tool ${outer.visibleToolName}`)
      }
      const persistedMessage = await MessageStore.get({
        sessionID: outer.orchestratorSessionID,
        messageID: outer.orchestratorMessageID,
      })
      const persistedPart = persistedMessage.parts.find((part) => part.id === outer.toolPartID)
      if (
        !persistedPart ||
        persistedPart.type !== "tool" ||
        persistedPart.tool !== "dispatch_agents" ||
        persistedPart.callID !== outer.toolCallID ||
        (persistedPart.state.status !== "running" && persistedPart.state.status !== "completed") ||
        !isDeepStrictEqual(persistedPart.state.input, parsed)
      ) {
        throw new Error(
          `dispatch_agents persisted occurrence ${outer.toolPartID}/${outer.toolCallID} does not match its exact collection input`,
        )
      }
      if (persistedPart.state.status === "completed") {
        return {
          title: persistedPart.state.title,
          output: rawToolResultOutput(persistedPart.state.output, persistedPart.state.metadata),
          metadata: persistedPart.state.metadata,
        }
      }
      const optionRecord = options && typeof options === "object" && !Array.isArray(options) ? options : {}
      const outerMeta =
        (optionRecord as { opencorvus?: unknown }).opencorvus &&
        typeof (optionRecord as { opencorvus?: unknown }).opencorvus === "object" &&
        !Array.isArray((optionRecord as { opencorvus?: unknown }).opencorvus)
          ? (optionRecord as { opencorvus: Record<string, unknown> }).opencorvus
          : {}
      const callerSignal =
        (optionRecord as { abortSignal?: unknown }).abortSignal instanceof AbortSignal
          ? (optionRecord as { abortSignal: AbortSignal }).abortSignal
          : undefined
      // Include checkpointed siblings when resuming this same persisted collection.
      const dispatches = parsed.dispatches as z.output<typeof PersistedDispatchCollectionMemberInputSchema>[]
      const joinMode = parsed.join_mode ?? "all"
      const writeCount = dispatches.filter(({ dispatch }) =>
        dispatch.turn.kind === "initial" && child.ownsWorktreeUsage(dispatch.target),
      ).length
      const ownershipOverlaps = detectOwnedPathOverlaps(
        parsed.team.map((teamMember) => ({
          name: teamMember.name,
          target: teamMember.target,
          ownedPaths: teamMember.owned_paths,
          writable: child.ownsWorktreeUsage(teamMember.target),
        })),
      )
      const members = dispatches.map((request, index) => ({
        index,
        request,
        teamMember: parsed.team[index]!,
        name: parsed.team[index]!.name,
        target: parsed.team[index]!.target,
      }))
      const persistedMetadata = persistedPart.state.metadata
      const settledByIndex = new Map<number, DispatchCollectionMemberResult>()
      for (const settled of persistedMemberProgress(outer.toolPartID)) {
        const member = members[settled.member_index]
        if (!member || settled.name !== member.name || settled.target !== member.target) {
          throw new Error(
            `dispatch_agents persisted member checkpoint ${settled.member_index} does not match outer ${outer.toolPartID}`,
          )
        }
        settledByIndex.set(settled.member_index, settled)
      }
      let checkpointWrites = Promise.resolve()
      const checkpoint = (result: DispatchCollectionMemberResult) => {
        const write = checkpointWrites.then(async () => {
          const snapshot = [...settledByIndex.values(), result]
          await Session.appendToolProgress({
            sessionID: outer.orchestratorSessionID,
            messageID: outer.orchestratorMessageID,
            partID: outer.toolPartID,
            title: `Settled frontier (${snapshot.length}/${members.length})`,
            metadata: writeDispatchCollectionProgress(persistedMetadata, snapshot),
          })
          settledByIndex.set(result.member_index, result)
        })
        // Report failure to this member only. Later writes start from committed progress.
        checkpointWrites = write.catch(() => undefined)
        return write
      }

      // Every member enters the shared transactional Session budget. Do not
      // queue replays or continuations behind siblings waiting for new slots.
      const settled = await Promise.allSettled(
        members.map(async (member): Promise<DispatchCollectionMemberResult> => {
          const persisted = settledByIndex.get(member.index)
          if (persisted) return persisted
          let result: DispatchCollectionMemberResult
          try {
            const outcome = DispatchOutcomeSchema.parse(
              await executeMember(member.request, {
                ...(optionRecord as object),
                toolCallId: outer.toolCallID,
                opencorvus: {
                  ...outerMeta,
                  sessionID: outer.orchestratorSessionID,
                  messageID: outer.orchestratorMessageID,
                  toolCallID: outer.toolCallID,
                  toolPartID: outer.toolPartID,
                  visibleToolName: "dispatch_agents",
                  collectionMember: {
                    index: member.index,
                    count: members.length,
                    writeCount,
                    member: member.teamMember,
                    roster: parsed.team,
                    joinMode,
                    ownershipOverlaps,
                  },
                },
              }),
            )
            result = {
              member_index: member.index,
              name: member.name,
              target: member.target,
              status: "completed",
              outcome,
            }
          } catch (error) {
            if (isExecutionCancellationError(error) || error instanceof ControlLeaseFenceLostError || callerSignal?.aborted) throw error
            const committedOutcome = readMemberSettlementAfterFailure({
              outer,
              member,
              memberCount: members.length,
            })
            result = committedOutcome
              ? {
                  member_index: member.index,
                  name: member.name,
                  target: member.target,
                  status: "completed",
                  outcome: committedOutcome,
                }
              : {
                  member_index: member.index,
                  name: member.name,
                  target: member.target,
                  status: "failed",
                  failure: toolFailureCauseFromUnknown({
                    error,
                    originSite: "orchestrator.dispatch-agents.member",
                    classification: "tool-execution",
                    kind: "tool-execute-error",
                    data: {
                      outerToolPartID: outer.toolPartID,
                      memberIndex: member.index,
                      target: member.target,
                    },
                  }),
                }
          }
          await checkpoint(result)
          await runtime.afterMemberSettled?.({ outerToolPartID: outer.toolPartID, memberIndex: member.index })
          return result
        }),
      )
      callerSignal?.throwIfAborted()
      const errors = settled.flatMap((entry) => entry.status === "rejected" ? [entry.reason] : [])
      if (errors.length === 1) throw errors[0]
      if (errors.length) throw new AggregateError(errors, `Dispatch collection ${outer.toolPartID} failed`)
      const results = settled.flatMap((entry) => entry.status === "fulfilled" ? [entry.value] : [])
      const completedCount = results.filter((result) => result.status === "completed").length
      return {
        title: `Settled frontier (${completedCount}/${members.length})`,
        output: JSON.stringify({ members: results }),
        metadata: {
          frontier_size: members.length,
          completed_count: completedCount,
          join_mode: joinMode,
          ...(ownershipOverlaps.length > 0 ? { ownership_overlaps: ownershipOverlaps } : {}),
          member_names: members.map((member) => member.name),
          targets: members.map((member) => member.target),
          members: results,
        },
      }
    },
  })

  return bindToolDecisionDeclaration(collectionTool, {
    command: "dispatch_agents",
    commits: () => true,
    completionCommits: (args, result) => orchestratorDecisionToolResultCommits("dispatch_agents", args, result),
  })
}

export function createDispatchAgentsTool(dispatchAgentTool: DispatchAgentTool) {
  return createDispatchAgentsToolWithRuntime(
    dispatchAgentTool,
    productionRuntime,
    dispatchAgentExecutionContract(dispatchAgentTool),
  )
}

export const DispatchAgentsToolTestHooks = Object.freeze({
  create: createDispatchAgentsToolWithRuntime,
  readMemberSettlementAfterFailure,
})
