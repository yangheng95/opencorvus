import { AgentRoleContract } from "@/agent/role-contract"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import type { Session } from "@/session"

export const MissionPublicSessionOperation = z.enum([
  "session.create",
  "session.fork",
  "session.rewind",
  "session.prompt",
  "session.prompt_async",
  "session.init",
  "session.summarize",
  "session.command",
  "session.shell",
  "session.abort",
  "session.delete",
  "session.archive",
  "session.update",
  "task_queue.prompt",
  "task_queue.compaction",
])
export type MissionPublicSessionOperation = z.infer<typeof MissionPublicSessionOperation>

const MissionCanonicalOperation = z.enum([
  "mission.wake",
  "mission.createDraft",
  "mission.abort",
  "mission.delete",
  "mission.setArchived",
  "mission.rename",
])

export const MissionSessionAuthorityError = NamedError.create(
  "MissionSessionAuthorityError",
  z
    .object({
      message: z.string(),
      operation: MissionPublicSessionOperation,
      canonicalOperation: MissionCanonicalOperation,
      sessionID: z.string().optional(),
      missionID: z.string().optional(),
    })
    .strict(),
)

export const RootSessionExecutionAuthorityError = NamedError.create(
  "RootSessionExecutionAuthorityError",
  z
    .object({
      message: z.string(),
      operation: MissionPublicSessionOperation,
      sessionID: z.string(),
    })
    .strict(),
)

export const PublicSessionKindAuthorityError = NamedError.create(
  "PublicSessionKindAuthorityError",
  z
    .object({
      message: z.string(),
      operation: MissionPublicSessionOperation,
      kind: z.string(),
    })
    .strict(),
)

const ROOT_SESSION_EXECUTION_OPERATIONS: ReadonlySet<MissionPublicSessionOperation> = new Set([
  "session.rewind",
  "session.prompt",
  "session.prompt_async",
  "session.init",
  "session.summarize",
  "session.command",
  "session.shell",
  "session.abort",
  "session.archive",
  "session.update",
  "task_queue.prompt",
  "task_queue.compaction",
])

const canonicalOperation: Record<MissionPublicSessionOperation, z.infer<typeof MissionCanonicalOperation>> = {
  "session.create": "mission.createDraft",
  "session.fork": "mission.wake",
  "session.rewind": "mission.wake",
  "session.prompt": "mission.wake",
  "session.prompt_async": "mission.wake",
  "session.init": "mission.wake",
  "session.summarize": "mission.wake",
  "session.command": "mission.wake",
  "session.shell": "mission.wake",
  "session.abort": "mission.abort",
  "session.delete": "mission.delete",
  "session.archive": "mission.setArchived",
  "session.update": "mission.rename",
  "task_queue.prompt": "mission.wake",
  "task_queue.compaction": "mission.wake",
}

function missionID(session: Pick<Session.Info, "metadata">): string | undefined {
  const mission = session.metadata?.mission
  if (!mission || typeof mission !== "object" || Array.isArray(mission)) return
  const value = (mission as Record<string, unknown>).id
  return typeof value === "string" && value.trim() ? value.trim() : undefined
}

function authorityError(
  operation: MissionPublicSessionOperation,
  identity: { sessionID?: string; missionID?: string } = {},
): InstanceType<typeof MissionSessionAuthorityError> {
  const canonical = canonicalOperation[operation]
  return new MissionSessionAuthorityError({
    message: `${operation} cannot control a Mission Session; use ${canonical}.`,
    operation,
    canonicalOperation: canonical,
    ...identity,
  })
}

export function assertPublicSessionCreateAuthority(kind: Session.Info["kind"]): void {
  if (kind === "mission") throw authorityError("session.create")
  const requiresRuntimeContract =
    RuntimeTemplateRegistry.isWorkerSessionKind(kind) ||
    (AgentRoleContract.isRoleID(kind) &&
      AgentRoleContract.get(kind).sessionKind === kind &&
      AgentRoleContract.get(kind).runtimeContractRequired)
  if (requiresRuntimeContract) {
    throw new PublicSessionKindAuthorityError({
      message: `session.create cannot create a managed worker session of kind "${kind}" without a runtime contract; create an "assistant" session or launch a Task/Mission instead.`,
      operation: "session.create",
      kind,
    })
  }
}

export function isInteractivePublicSessionKind(kind: Session.Info["kind"]): boolean {
  if (kind === "mission" || kind === "root") return false
  if (RuntimeTemplateRegistry.isWorkerSessionKind(kind)) return false
  if (
    AgentRoleContract.isRoleID(kind) &&
    AgentRoleContract.get(kind).sessionKind === kind &&
    AgentRoleContract.get(kind).runtimeContractRequired
  ) {
    return false
  }
  return true
}

export function assertPublicSessionOperationAuthority(
  session: Pick<Session.Info, "id" | "kind" | "metadata">,
  operation: MissionPublicSessionOperation,
): void {
  const error = publicSessionOperationAuthorityError(session, operation)
  if (error) throw error
  if (session.kind === "root" && ROOT_SESSION_EXECUTION_OPERATIONS.has(operation)) {
    throw new RootSessionExecutionAuthorityError({
      message: `${operation} cannot execute directly on a root container session; use an assistant session or the Task API.`,
      operation,
      sessionID: session.id,
    })
  }
  if (
    ROOT_SESSION_EXECUTION_OPERATIONS.has(operation) &&
    !isInteractivePublicSessionKind(session.kind)
  ) {
    throw new PublicSessionKindAuthorityError({
      message: `${operation} cannot execute directly on a managed session of kind "${session.kind}"; use an assistant session or the owning Task/Mission API.`,
      operation,
      kind: session.kind,
    })
  }
}

export function publicSessionOperationAuthorityError(
  session: Pick<Session.Info, "id" | "kind" | "metadata">,
  operation: MissionPublicSessionOperation,
): InstanceType<typeof MissionSessionAuthorityError> | undefined {
  if (session.kind !== "mission") return
  return authorityError(operation, { sessionID: session.id, missionID: missionID(session) })
}
