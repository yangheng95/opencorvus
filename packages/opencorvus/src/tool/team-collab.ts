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

const TeamCollabInput = z
  .object({
    action: z
      .enum(["roster", "send_message", "read_messages", "create_item", "claim_item", "update_item"])
      .describe(
        "Team collaboration action: roster (live team + board + recent messages), send_message (P2P/broadcast/orchestrator), read_messages, create_item (batch board items), claim_item (atomic lock-and-claim), update_item.",
      ),
    // send_message fields
    to: TeamMessageRecipientType.optional().describe(
      'Message recipient type for send_message: "all", "orchestrator", or "member" (default "member" when to_member/to_session_id is given).',
    ),
    to_member: z.string().trim().min(1).optional().describe("Target member name when sending to a teammate."),
    to_session_id: z.string().trim().min(1).optional().describe("Optional exact target session_id for send_message."),
    kind: TeamMessageKind.optional().describe("Message kind for send_message or filter for read_messages."),
    subject: z.string().trim().min(1).optional().describe("Short message title for send_message."),
    body: z.string().trim().min(1).optional().describe("Concrete coordination message body for send_message."),
    reply_to: z.string().trim().min(1).optional().describe("Optional prior team message ID being answered."),
    // read_messages / roster fields
    scope: z
      .enum(["mine", "all"])
      .optional()
      .describe('Message visibility scope for read_messages: "mine" (addressed to me or all, default) or "all".'),
    after_id: z.string().trim().min(1).optional().describe("Return only messages after this team message ID."),
    limit: numericInput(z.number().int().min(1).max(100))
      .optional()
      .describe("Maximum number of messages to return (default 25)."),
    // board fields
    items: z
      .array(TeamBoardItemCreateSpecInput)
      .min(1)
      .max(20)
      .optional()
      .describe("Work items to add to the shared team board for create_item."),
    item_id: z.string().trim().min(1).optional().describe("Board item_id for claim_item or update_item."),
    status: TeamBoardItemStatus.optional().describe("Next board item status for update_item."),
    note: z.string().trim().min(1).optional().describe("Progress, blocker, or completion note for update_item."),
    evidence_locators: EvidenceLocatorInputListSchema.optional().describe(
      "Optional exact typed evidence locators supporting a message or board update.",
    ),
  })
  .strict()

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
    const recipientType =
      input.to ?? (input.to_member || input.to_session_id ? "member" : undefined)
    if (!recipientType) {
      throw new Error('team_collab send_message requires "to" ("all", "orchestrator", or "member") or "to_member"')
    }
    if (!input.subject || !input.body) {
      throw new Error('team_collab send_message requires both "subject" and "body"')
    }
    const evidenceLocators = await resolveTaskEvidenceLocators({
      taskID,
      evidenceLocators: input.evidence_locators ?? [],
    })
    const recorded = recordTeamMessage({
      taskID,
      sessionID: ctx.sessionID,
      senderAgentID: ctx.agent,
      senderMemberName: actor.memberName,
      recipientType,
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
    if (!input.items || input.items.length === 0) {
      throw new Error('team_collab create_item requires a non-empty "items" array')
    }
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
    if (!input.item_id) {
      throw new Error('team_collab claim_item requires "item_id"')
    }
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
  if (!input.item_id || !input.status) {
    throw new Error('team_collab update_item requires both "item_id" and "status"')
  }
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
