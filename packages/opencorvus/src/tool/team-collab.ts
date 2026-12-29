import { EvidenceLocatorInputListSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import { resolveTaskEvidenceLocators } from "@/engine/evidence-locator"
import { taskIDForSession } from "@/engine/task-session-lineage"
import {
  claimTeamBoardItem,
  createTeamBoardItems,
  listTaskTeamMessages,
  projectTaskTeamSnapshot,
  recordTeamMessage,
  resolveSessionTeamActor,
  TeamBoardItemPriority,
  TeamBoardItemStatus,
  TeamMessageKind,
  TeamMessageRecipientType,
  updateTeamBoardItem,
} from "@/engine/team-collaboration"
import { Session } from "@/session"
import { validateSessionRuntimeContractForContinuation } from "@/session/runtime-contract-validation"
import { numericInput } from "@opencorvus-ai/util/fn"
import z from "zod"
import { Tool } from "./tool"

const TeamBoardItemCreateSpecInput = z
  .object({
    temp_id: z
      .string()
      .min(1)
      .optional()
      .describe("Optional temporary key referenced by depends_on within the same create_item batch."),
    title: z.string().trim().min(1).describe("Short concrete work item title."),
    description: z.string().trim().min(1).optional().describe("Acceptance scope and handoff context."),
    priority: TeamBoardItemPriority.optional().describe("Work item priority (default normal)."),
    depends_on: z
      .array(z.string().min(1))
      .optional()
      .describe("Existing item_ids or same-batch temp_ids that must be completed before claiming."),
    owned_paths: z
      .array(z.string().trim().min(1))
      .optional()
      .describe("Workspace paths or globs owned by this work item."),
    assignee: z
      .string()
      .trim()
      .min(1)
      .optional()
      .describe("Optional intended dynamic member name. Omit to leave open for any ready teammate to claim."),
  })
  .strict()

export const TeamCollabInput = z
  .discriminatedUnion("action", [
    z
      .object({
        action: z
          .literal("roster")
          .describe("Inspect live team members, shared board state, and recent team messages."),
        limit: numericInput(z.number().int().min(1).max(100))
          .optional()
          .describe("Maximum number of recent messages to include (default 25)."),
      })
      .strict(),
    z
      .object({
        action: z
          .literal("send_message")
          .describe('Send a durable message to a teammate ("member"), broadcast ("all"), or "orchestrator".'),
        to: TeamMessageRecipientType.describe(
          'Message recipient type: "all", "orchestrator", or "member" (supply to_member or to_session_id when "member").',
        ),
        to_member: z.string().trim().min(1).optional().describe("Target member name when sending to a teammate."),
        to_session_id: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional exact target session_id when sending to a teammate."),
        kind: TeamMessageKind.optional().describe("Message kind for send_message."),
        subject: z.string().trim().min(1).describe("Short message title for send_message."),
        body: z.string().trim().min(1).describe("Concrete coordination message body for send_message."),
        reply_to: z.string().trim().min(1).optional().describe("Optional prior team message ID being answered."),
        evidence_locators: EvidenceLocatorInputListSchema.optional().describe(
          "Optional exact typed evidence locators supporting the message.",
        ),
      })
      .strict(),
    z
      .object({
        action: z
          .literal("read_messages")
          .describe("Read durable team messages addressed to you or across the full task channel."),
        scope: z
          .enum(["mine", "all"])
          .optional()
          .describe('Message visibility scope: "mine" (addressed to me or all, default) or "all".'),
        after_id: z.string().trim().min(1).optional().describe("Return only messages after this team message ID."),
        kind: TeamMessageKind.optional().describe("Optional message kind filter."),
        limit: numericInput(z.number().int().min(1).max(100))
          .optional()
          .describe("Maximum number of messages to return (default 25)."),
      })
      .strict(),
    z
      .object({
        action: z.literal("create_item").describe("Add one or more work items to the shared team board."),
        items: z
          .array(TeamBoardItemCreateSpecInput)
          .min(1)
          .max(20)
          .describe("Work items to add to the shared team board."),
      })
      .strict(),
    z
      .object({
        action: z.literal("claim_item").describe("Atomically lock and claim a ready shared board item."),
        item_id: z.string().trim().min(1).describe("Board item_id to claim."),
      })
      .strict(),
    z
      .object({
        action: z.literal("update_item").describe("Update the status, notes, and evidence of a shared board item."),
        item_id: z.string().trim().min(1).describe("Board item_id to update."),
        status: TeamBoardItemStatus.describe("Next board item status."),
        note: z.string().trim().min(1).optional().describe("Progress, blocker, or completion note."),
        evidence_locators: EvidenceLocatorInputListSchema.optional().describe(
          "Optional exact typed evidence locators supporting the board update.",
        ),
      })
      .strict(),
  ])
  .superRefine((input, ctx) => {
    if (input.action === "send_message" && input.to === "member" && !input.to_member && !input.to_session_id) {
      ctx.addIssue({
        code: "custom",
        path: ["to_member"],
        message: 'team_collab send_message with to="member" requires "to_member" or "to_session_id"',
      })
    }
  })

type TeamCollabParams = z.infer<typeof TeamCollabInput>

export async function executeTeamCollab(
  params: TeamCollabParams,
  ctx: Tool.Context,
): Promise<{ title: string; output: string; metadata: Record<string, unknown> }> {
  const input = TeamCollabInput.parse(params)
  const executionAuthority = Tool.requireExecutionAuthority(ctx)
  if (executionAuthority.kind !== "task") {
    throw new Error("team_collab requires explicit Task execution authority")
  }
  const taskID = executionAuthority.taskID
  if (!ctx.callID) throw new Error("team_collab requires the current tool call id")

  const session = await Session.get(ctx.sessionID)
  const runtimeContract = validateSessionRuntimeContractForContinuation({
    sessionID: ctx.sessionID,
    expectedSessionKind: session.kind,
    expectedAgentID: ctx.agent,
    expectedTaskID: taskID,
    requireRuntimeContract: true,
    requireWorkerTurnDescriptor: session.kind !== "orchestrator",
  })
  if (
    !runtimeContract ||
    (runtimeContract.identity.identityKind !== "projected-worker" &&
      runtimeContract.identity.identityKind !== "projected-scheduler")
  ) {
    throw new Error(`team_collab requires a projected Task scheduler or worker runtime for ${ctx.sessionID}`)
  }

  const owningTask = taskIDForSession(ctx.sessionID)
  if (owningTask && owningTask !== taskID) {
    throw new Error(`team_collab session ${ctx.sessionID} belongs to task ${owningTask}, not ${taskID}`)
  }

  const actor = resolveSessionTeamActor({
    taskID,
    sessionID: ctx.sessionID,
    agentID: ctx.agent,
  })
  const correlationID = `team_collab:${input.action}:${ctx.sessionID}:${ctx.messageID}:${ctx.callID}`

  if (input.action === "roster") {
    const snapshot = projectTaskTeamSnapshot(taskID, { messageLimit: input.limit ?? 25 })
    return {
      title: `team roster (${snapshot.members.length} members, ${snapshot.board.counts.total} items)`,
      output: JSON.stringify({
        task_id: taskID,
        viewer: {
          member_name: actor.memberName,
          agent_id: actor.agentID,
          session_id: ctx.sessionID,
        },
        members: snapshot.members,
        board: snapshot.board,
        recent_messages: snapshot.messages,
      }),
      metadata: {
        action: "roster",
        taskID,
        memberCount: snapshot.members.length,
        boardItemCount: snapshot.board.counts.total,
        messageCount: snapshot.messages.length,
      },
    }
  }

  if (input.action === "send_message") {
    const evidenceLocators = await resolveTaskEvidenceLocators({
      taskID,
      evidenceLocators: input.evidence_locators ?? [],
    })
    const recorded = recordTeamMessage({
      taskID,
      sessionID: ctx.sessionID,
      senderAgentID: ctx.agent,
      senderMemberName: actor.memberName,
      recipientType: input.to,
      recipientMemberName: input.to_member,
      recipientSessionID: input.to_session_id,
      kind: input.kind ?? "finding",
      subject: input.subject,
      body: input.body,
      replyToMessageID: input.reply_to,
      evidenceLocators,
      correlationID,
    })
    const targetLabel =
      recorded.item.recipientType === "member"
        ? (recorded.item.recipientMemberName ?? recorded.item.recipientSessionID ?? "member")
        : recorded.item.recipientType
    return {
      title: `team message -> ${targetLabel}`,
      output: JSON.stringify({
        message_id: recorded.id,
        replayed: !recorded.createdNow,
        message: recorded.item,
      }),
      metadata: {
        action: "send_message",
        taskID,
        messageID: recorded.id,
        recipientType: recorded.item.recipientType,
        recipientMemberName: recorded.item.recipientMemberName,
        kind: recorded.item.kind,
        subject: recorded.item.subject,
      },
    }
  }

  if (input.action === "read_messages") {
    const scope = input.scope ?? "mine"
    const messages = listTaskTeamMessages(taskID, {
      scope,
      viewerSessionID: ctx.sessionID,
      viewerMemberName: actor.memberName,
      viewerIsOrchestrator: actor.isOrchestrator,
      afterID: input.after_id,
      kind: input.kind,
      limit: input.limit ?? 25,
    })
    return {
      title: `team messages (${messages.length})`,
      output: JSON.stringify({
        task_id: taskID,
        scope,
        viewer_member_name: actor.memberName,
        count: messages.length,
        last_id: messages.at(-1)?.id ?? null,
        messages,
      }),
      metadata: {
        action: "read_messages",
        taskID,
        scope,
        count: messages.length,
      },
    }
  }

  if (input.action === "create_item") {
    const created = createTeamBoardItems({
      taskID,
      sessionID: ctx.sessionID,
      actorAgentID: ctx.agent,
      actorMemberName: actor.memberName,
      items: input.items.map((item) => ({
        tempID: item.temp_id,
        title: item.title,
        description: item.description,
        priority: item.priority,
        dependsOn: item.depends_on,
        ownedPaths: item.owned_paths,
        assigneeMemberName: item.assignee,
      })),
      correlationID,
    })
    return {
      title: `team board +${created.createdItemIDs.length} item(s)`,
      output: JSON.stringify({
        event_id: created.eventID,
        replayed: !created.createdNow,
        created_item_ids: created.createdItemIDs,
        ready_item_ids: created.board.readyItemIDs,
        board: created.board,
      }),
      metadata: {
        action: "create_item",
        taskID,
        createdItemIDs: created.createdItemIDs,
        totalItems: created.board.counts.total,
      },
    }
  }

  if (input.action === "claim_item") {
    const claimed = claimTeamBoardItem({
      taskID,
      sessionID: ctx.sessionID,
      actorAgentID: ctx.agent,
      actorMemberName: actor.memberName,
      itemID: input.item_id,
      correlationID,
    })
    return {
      title: `claim ${claimed.item.itemID}`,
      output: JSON.stringify({
        claimed_now: claimed.claimedNow,
        item: claimed.item,
        ready_item_ids: claimed.board.readyItemIDs,
      }),
      metadata: {
        action: "claim_item",
        taskID,
        itemID: claimed.item.itemID,
        ownerMemberName: claimed.item.ownerMemberName,
      },
    }
  }

  // update_item
  const evidenceLocators = await resolveTaskEvidenceLocators({
    taskID,
    evidenceLocators: input.evidence_locators ?? [],
  })
  const updated = updateTeamBoardItem({
    taskID,
    sessionID: ctx.sessionID,
    actorAgentID: ctx.agent,
    actorMemberName: actor.memberName,
    itemID: input.item_id,
    status: input.status,
    note: input.note,
    evidenceLocators,
    correlationID,
  })
  return {
    title: `${updated.item.itemID} -> ${updated.item.status}`,
    output: JSON.stringify({
      event_id: updated.eventID,
      replayed: !updated.createdNow,
      item: updated.item,
      newly_ready_item_ids: updated.newlyReadyItemIDs,
      counts: updated.board.counts,
    }),
    metadata: {
      action: "update_item",
      taskID,
      itemID: updated.item.itemID,
      status: updated.item.status,
      newlyReadyItemIDs: updated.newlyReadyItemIDs,
    },
  }
}

export const TeamCollabTool = Tool.define("team_collab", {
  description: `Task-scoped dynamic team collaboration: inspect live roster, send/read peer-to-peer or broadcast messages, and coordinate work on the shared team board with atomic lock-and-claim and dependency checks.

Actions:
- roster: live members, shared board state, and recent team messages.
- send_message: send a durable finding, interface contract, question, handoff, warning, or reply to a teammate (to="member", to_member), broadcast (to="all"), or orchestrator (to="orchestrator").
- read_messages: read messages addressed to you (scope="mine") or the full task channel (scope="all").
- create_item: add shared team board work items with optional depends_on, owned_paths, and assignee.
- claim_item: atomically claim a ready board item after verifying dependencies are completed and no teammate already owns it.
- update_item: update status (open/in_progress/blocked/completed/cancelled), notes, and evidence_locators for an item you own (or any item as orchestrator).`,
  parameters: TeamCollabInput,
  async execute(params, ctx) {
    return executeTeamCollab(params, ctx)
  },
})
