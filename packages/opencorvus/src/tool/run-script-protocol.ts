export const MAX_RPC_CALLS = 100
export const PTC_MUTATION_ONLY_TOOL_NAMES = ["apply_patch", "edit", "write"] as const
export const PTC_TOOL_NAMES = [
  "read",
  "glob",
  "search_code",
  "list",
  "code_intel",
  "todo",
  "memory",
  "webfetch",
  "websearch",
  "external_code_search",
  "process",
  "delegate_agent",
  "artifact_search",
  "artifact_read",
  "work_artifact_inspect",
  "get_continuous_goal",
  "browser_observe",
  "computer_discover",
  "computer_observe",
  ...PTC_MUTATION_ONLY_TOOL_NAMES,
] as const
export type PtcToolName = (typeof PTC_TOOL_NAMES)[number]

export type PtcToolSource = "builtin" | "mcp" | "extension"

export interface PtcToolDescriptor {
  readonly name: string
  readonly source: PtcToolSource
}

export type SandboxOutcome =
  | { kind: "empty" }
  | { kind: "json"; raw: string }
  | { kind: "unserializable"; detail: string }
  | { kind: "script_error"; message: string }
  | { kind: "aborted" }
  | { kind: "timeout" }

export type ScriptInput = {
  code: string
  deadlineAt: number
  availableTools?: readonly PtcToolDescriptor[]
}
export type WorkerMessage =
  | { kind: "stdout"; text: string }
  | { kind: "stderr"; text: string }
  | { kind: "rpc"; id: number; tool: string; argsJson: string }
  | { kind: "outcome"; outcome: SandboxOutcome }
export type RpcResponse = { id: number; ok: boolean; payload: string }
