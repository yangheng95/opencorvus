export const MAX_RPC_CALLS = 100

type PtcToolSource = "builtin" | "mcp" | "extension"

export type PtcToolUnavailableReason = "requires_allow_mutations" | "direct_tool_only"

export interface PtcUnavailableToolDescriptor {
  readonly name: string
  readonly source: PtcToolSource
  readonly reason: PtcToolUnavailableReason
}

export interface PtcToolDescriptor {
  readonly name: string
  readonly source: PtcToolSource
  readonly writable?: boolean
  readonly description?: string
  readonly inputSchema?: Record<string, unknown>
}

export type SandboxOutcome =
  | { kind: "empty" }
  | { kind: "json"; raw: string }
  | { kind: "unserializable"; detail: string }
  | { kind: "script_error"; message: string; hostRpcId?: number }
  | { kind: "timeout" }

export type ScriptInput = {
  wasmModule: WebAssembly.Module
  code: string
  deadlineAt: number
  availableTools: readonly PtcToolDescriptor[]
  unavailableTools: readonly PtcUnavailableToolDescriptor[]
}
export type WorkerMessage =
  | { kind: "stdout"; text: string }
  | { kind: "stderr"; text: string }
  | { kind: "rpc"; id: number; tool: string; argsJson: string }
  | { kind: "outcome"; outcome: SandboxOutcome }
export type RpcResponse = { id: number; ok: boolean; payload: string; errorName?: string }
