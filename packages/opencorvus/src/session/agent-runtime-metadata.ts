import { AgentRoleContract } from "@/agent/role-contract"
import { DispatchAdapterContractRegistry } from "@/agent/dispatch-adapter-contract"
import { RuntimeTemplateRegistry } from "@/agent/runtime-template-registry"
import { SESSION_KINDS, type SessionKind } from "./session.sql"

function contractForSessionKind(kind: SessionKind) {
  return AgentRoleContract.isRoleID(kind) ? AgentRoleContract.get(kind) : undefined
}

function filterSessionKinds(
  predicate: (kind: SessionKind, contract: ReturnType<typeof contractForSessionKind>) => boolean,
): readonly SessionKind[] {
  return SESSION_KINDS.filter((kind) => predicate(kind, contractForSessionKind(kind)))
}

const templateKinds = [...new Set(RuntimeTemplateRegistry.ids.map(id =>
  DispatchAdapterContractRegistry.get(RuntimeTemplateRegistry.metadata(id).dispatchAdapterID).sessionKind,
))]

export namespace AgentRuntimeMetadata {
  export const AGENT_OWNED_SESSION_KINDS = [
    ...new Set([
      ...filterSessionKinds((kind, contract) => contract?.sessionKind === kind),
      ...templateKinds,
    ]),
  ]

  export const RUNTIME_CONTRACT_REQUIRED_AGENT_KINDS = templateKinds

  export const RUNTIME_CONTRACT_REQUIRED_AGENT_KIND_SET = new Set<SessionKind>(RUNTIME_CONTRACT_REQUIRED_AGENT_KINDS)
}
