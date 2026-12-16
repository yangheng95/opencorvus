import type { SessionAgentRuntime } from "@/agent/session-agent-runtime"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import {
  createHarnessGrantSet,
  harnessLeafAccess,
  type HarnessGrantSet,
} from "@/capability/harness-projection"
import type { Config } from "@/config/config"
import { ConversationCapability } from "@/conversation/capability"
import { currentMissionExecutionClosure } from "@/mission/execution-closure"
import { missionVisibleExpertSquadIDs, requireMissionSession } from "@/mission/session"
import { InstanceLifecycleContext } from "@/project/instance-lifecycle-context"
import type { Session } from "@/session"
import { SessionInbox } from "@/session/inbox"
import { claimAndAdmitSessionInbox } from "@/session/inbox-admission"
import type { Message } from "@/session/message"
import type { SessionRuntimeContract } from "@/session/runtime-contract"
import { SessionWakeReason } from "@/session/wake-reason"
import { canonicalDigestSource } from "@/util/canonical-digest"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"

export function isInboxEligibleSession(session: Pick<Session.Info, "kind">): boolean {
  return session.kind === "assistant" || session.kind === "mission"
}

/** A wake can be committed before its owner starts. A later occurrence retains it as history. */
export function isPriorConversationWake(session: Pick<Session.Info, "id" | "kind">, user: Message.User): boolean {
  if (session.kind !== "mission" || !user.extra?.wake_reason) return false
  const wake = SessionWakeReason.safeParse(user.extra.wake_reason)
  if (!wake.success || !("openedEventID" in wake.data)) return false
  return currentMissionExecutionClosure(session.id)?.eventID !== wake.data.openedEventID
}

export function recoverDeadInboxOwnerOnStart(session: Pick<Session.Info, "id" | "kind">): void {
  if (!isInboxEligibleSession(session)) return
  SessionInbox.recoverDeadOwnerClaim(session.id)
}

export function hasPendingConversationInbox(session: Pick<Session.Info, "id" | "kind">): boolean {
  return isInboxEligibleSession(session) && SessionInbox.hasPending(session.id)
}

export async function tryAdmitNextTurnInbox(input: {
  session: Session.Info
  resumeMissionFrom?: string
  ownerGeneration: string | undefined
  abort: AbortSignal
  hasPendingControls: boolean
  runRuntimeContractTurn: boolean
}): Promise<boolean> {
  if (
    !isInboxEligibleSession(input.session) ||
    input.abort.aborted ||
    !input.ownerGeneration ||
    input.hasPendingControls ||
    input.runRuntimeContractTurn ||
    !SessionInbox.hasPending(input.session.id)
  ) {
    return false
  }
  const admittedBatch = await claimAndAdmitSessionInbox({
    session: input.session,
    target: "next_turn",
    resumeMissionFrom: input.resumeMissionFrom,
    ownerGeneration: input.ownerGeneration,
    abort: input.abort,
  })
  return Boolean(admittedBatch)
}

export async function tryAdmitNextStepInbox(input: {
  session: Session.Info
  ownerGeneration: string | undefined
  abort: AbortSignal
  pendingCompaction?: boolean
}): Promise<boolean> {
  if (
    !isInboxEligibleSession(input.session) ||
    input.abort.aborted ||
    !input.ownerGeneration ||
    input.pendingCompaction ||
    !SessionInbox.hasPendingNextStep(input.session.id)
  ) {
    return false
  }
  const steeredBatch = await claimAndAdmitSessionInbox({
    session: input.session,
    target: "next_step",
    ownerGeneration: input.ownerGeneration,
    abort: input.abort,
  })
  return Boolean(steeredBatch)
}

export async function settleInboxOnLoopExit(input: {
  session: Pick<Session.Info, "id" | "kind">
  directory: string
}): Promise<void> {
  if (!isInboxEligibleSession(input.session)) return
  const sessionID = input.session.id
  if (!SessionInbox.hasPending(sessionID, { includeClaim: true })) return
  // The turn's serving lease ends before this detached finalizer runs.
  // Publish under the original project and observe any successor on re-entry.
  await InstanceLifecycleContext.use().reenter({
    directory: input.directory,
    admission: "identity",
    fn: () => {
      SessionInbox.recoverDeadOwnerClaim(sessionID)
      if (SessionInbox.hasPending(sessionID)) SessionInbox.publishCurrentView(sessionID)
    },
  })
}

export async function resolveMissionSearchAuthority(sessionID: string): Promise<{
  productPillar: Awaited<ReturnType<typeof requireMissionSession>>["productPillar"]
  heldExpertSquadCount: number
}> {
  const mission = await requireMissionSession(sessionID)
  return {
    productPillar: mission.productPillar,
    heldExpertSquadCount: missionVisibleExpertSquadIDs(mission).length,
  }
}

export async function resolveOccurrenceHarnessGrants(input: {
  runtimeContract?: SessionRuntimeContract
  agentID: string
  session: Session.Info
  agent: SessionAgentRuntime
  config: Config.Info
  includeMcpTools?: boolean
}): Promise<HarnessGrantSet> {
  if (input.runtimeContract) return input.runtimeContract.harnessGrants
  if (ConversationCapability.isAgentID(input.agentID)) {
    return ConversationCapability.harnessGrants(input.agentID, {
      config: input.config,
      includeMcpTools: input.includeMcpTools,
    })
  }
  if (input.agentID === "mission" && input.session.kind === "mission") {
    return (await import("@/mission-skill/runtime")).MissionSkillRuntime.harnessGrants({
      agentID: input.agentID,
      sessionKind: input.session.kind,
      runtime: input.agent,
      config: input.config,
      includeMcpTools: input.includeMcpTools,
    })
  }
  const mcpServerRefs = input.includeMcpTools === false ? [] : Object.keys(input.config.mcp ?? {}).sort()
  const toolIDs = [...AgentToolPool.visibleToolIDs(input.agent.tools)].sort()
  return createHarnessGrantSet({
    context: { kind: "conversation", agent_id: input.agentID },
    owner_revision: canonicalDigestSource("native-conversation-harness-grants-v2", {
      agent_id: input.agentID,
      tool_ids: toolIDs,
      mcp_server_refs: mcpServerRefs,
    }).sha256,
    grants: [
      ...toolIDs.map((toolID) => {
        const ref = capabilityRef({
          kind: "tool" as const,
          source: "platform" as const,
          owner_ref: "tool-registry",
          local_ref: toolID,
        })
        return { ref, access: harnessLeafAccess(ref) }
      }),
      ...mcpServerRefs.map((serverID) => ({
        ref: capabilityRef({
          kind: "mcp_server" as const,
          source: "project" as const,
          owner_ref: "mcp-config",
          local_ref: serverID,
        }),
        access: "discover_execute" as const,
        descendant_scope: ["mcp_tool" as const, "mcp_prompt" as const, "mcp_resource" as const],
      })),
    ],
  })
}
