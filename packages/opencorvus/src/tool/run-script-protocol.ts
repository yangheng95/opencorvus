export const MAX_RPC_CALLS = 100
export const PTC_TOOL_NAMES = ["read", "glob", "search_code", "list", "code_intel", "todo", "memory"] as const
export type PtcToolName = (typeof PTC_TOOL_NAMES)[number]

export type SandboxOutcome =
  | { kind: "empty" }
  | { kind: "json"; raw: string }
  | { kind: "unserializable"; detail: string }
  | { kind: "script_error"; message: string }
  | { kind: "aborted" }
  | { kind: "timeout" }

export type ScriptInput = { code: string; deadlineAt: number }
export type WorkerMessage =
  | { kind: "stdout"; text: string }
  | { kind: "stderr"; text: string }
  | { kind: "rpc"; id: number; tool: string; argsJson: string }
  | { kind: "outcome"; outcome: SandboxOutcome }
export type RpcResponse = { id: number; ok: boolean; payload: string }
