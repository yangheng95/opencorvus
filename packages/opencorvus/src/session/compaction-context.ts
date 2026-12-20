import { createHash } from "node:crypto"
import { WorkerTurnDescriptor } from "@/agent/worker-turn-descriptor"
import { findDispatchLineageBySession } from "@/engine/dispatch-lineage-reader"
import { taskIDForSession } from "@/engine/task-session-lineage"
import { CompactionTaskAuthorityError } from "./assistant-contract"
import type { Message } from "./message"
import { get as getSession } from "./ownership-reader"
import { isHostRuntimeContextPart } from "./runtime-context-part"

/** Resolve the retained anchor against the durable worker turn before projecting its control text. */
export async function projectCompactionAnchor(anchor: Message.WithParts): Promise<Message.WithParts> {
  const rawDescriptorRef = anchor.info.role === "user" ? anchor.info.extra?.workerTurnDescriptor : undefined
  const descriptorRef =
    rawDescriptorRef &&
    typeof rawDescriptorRef === "object" &&
    !Array.isArray(rawDescriptorRef) &&
    typeof (rawDescriptorRef as { id?: unknown }).id === "string" &&
    typeof (rawDescriptorRef as { hash?: unknown }).hash === "string"
      ? (rawDescriptorRef as { id: string; hash: string })
      : undefined
  const latestDescriptor = WorkerTurnDescriptor.latestForSession(anchor.info.sessionID)
  const taskID = taskIDForSession(anchor.info.sessionID)
  const dispatchLineage = taskID
    ? findDispatchLineageBySession({ taskID, sessionID: anchor.info.sessionID })
    : undefined
  let inheritedReference = false
  if (descriptorRef && anchor.info.copySources && !taskID && !latestDescriptor) {
    // A copied anchor remains historical through further forks of a side chat.
    inheritedReference = (await getSession(anchor.info.sessionID)).kind === "assistant"
  }
  const failAuthority = (message: string): never => {
    throw new CompactionTaskAuthorityError({
      message,
      sessionID: anchor.info.sessionID,
      anchorMessageID: anchor.info.id,
    })
  }
  if (!inheritedReference && (descriptorRef || latestDescriptor || dispatchLineage)) {
    const currentDescriptor =
      latestDescriptor ?? failAuthority("projected worker compaction Session has no current descriptor")
    const exactDescriptorRef =
      descriptorRef ?? failAuthority("projected worker compaction anchor has no descriptor reference")
    const descriptor =
      WorkerTurnDescriptor.get({ id: exactDescriptorRef.id, sessionID: anchor.info.sessionID }) ??
      failAuthority("projected worker compaction anchor descriptor does not exist")
    if (descriptor.hash !== exactDescriptorRef.hash) {
      failAuthority("projected worker compaction anchor descriptor hash does not match")
    }
    const authority =
      descriptor.payload.dispatchTurn?.task_authority ??
      failAuthority("projected worker compaction anchor descriptor has no Task authority")
    if (authority.initial_user_message_id !== anchor.info.id) {
      failAuthority("projected worker compaction anchor does not match persisted Task authority")
    }
    const currentAuthority = currentDescriptor.payload.dispatchTurn?.task_authority
    if (!currentAuthority || JSON.stringify(currentAuthority) !== JSON.stringify(authority)) {
      failAuthority("projected worker compaction anchor Task authority does not match the latest Turn descriptor")
    }
    const controlParts = new Map(authority.initial_control_text_parts.map((item) => [item.part_id, item]))
    const actualControlTextParts = anchor.parts.filter(
      (item): item is Message.TextPart =>
        item.type === "text" && (controlParts.has(item.id) || !isHostRuntimeContextPart(item)),
    )
    if (actualControlTextParts.length !== controlParts.size) {
      failAuthority("projected worker compaction text-Part set does not match persisted authority")
    }
    const projectedParts = anchor.parts.filter((item) => {
      if (item.type !== "text") return false
      if (!controlParts.has(item.id) && isHostRuntimeContextPart(item)) return true
      const expected = controlParts.get(item.id)
      return expected?.text_sha256 === createHash("sha256").update(item.text).digest("hex")
    })
    const matchedControlCount = projectedParts.filter((item) => controlParts.has(item.id)).length
    if (matchedControlCount !== controlParts.size) {
      failAuthority("projected worker compaction control-text content does not match persisted authority")
    }
    return { ...anchor, parts: projectedParts }
  }
  return anchor
}
