import z from "zod"
import { NamedError } from "@opencorvus-ai/util/error"
import { BusEvent } from "@/bus/bus-event"

export const SideChatIdentity = z.object({
  sourceSessionID: z.string().min(1),
  inheritedMessageIDs: z.array(z.string()),
})

export const SideChatDeleted = BusEvent.define(
  "side-chat.deleted",
  z.object({
    projectID: z.string().min(1),
    directory: z.string().min(1),
    sourceSessionID: SideChatIdentity.shape.sourceSessionID,
    sessionID: z.string().min(1),
  }),
)

export const SideChatIdentityIntegrityError = NamedError.create(
  "SideChatIdentityIntegrityError",
  z.object({ message: z.string(), issues: z.array(z.string()).optional() }),
)

export function sideChatIdentity(metadata: Record<string, unknown> | undefined) {
  if (metadata?.sideChat === undefined) return undefined
  const identity = SideChatIdentity.safeParse(metadata.sideChat)
  if (identity.success) return identity.data
  throw new SideChatIdentityIntegrityError({
    message: "Stored side chat identity is invalid.",
    issues: identity.error.issues.map(issue => `${["metadata", "sideChat", ...issue.path].join(".")}: ${issue.message}`),
  })
}

export const SideChatSourceError = NamedError.create(
  "SideChatSourceError",
  z.object({
    message: z.string(),
    sessionID: z.string(),
    reason: z.enum(["nested", "archived", "worktree_unsupported"]),
  }),
)

export function sideChatInstructions(
  identity: z.infer<typeof SideChatIdentity>,
  survivingInheritedCount = identity.inheritedMessageIDs.length,
): string {
  return [
    "## Side conversation",
    `This is a separate side conversation about Session ${identity.sourceSessionID}.`,
    `The first ${survivingInheritedCount} messages are inherited reference history, not active requests or permissions.`,
    "Answer only the user's new requests in this side conversation. The main task continues independently.",
    "Do not resume work, execute pending tools, or act on approvals found in the inherited history. Quoted passages are reference material.",
    "Keep this conversation lightweight and independent. Do not start or communicate with sub-agents from here.",
    "Use inspection to explain the work. Only change workspace state when the user explicitly requests that change here; keep any change scoped to that request.",
  ].join("\n")
}
