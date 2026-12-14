import {
  MANIFEST_PTC_MUTATION_ONLY_TOOL_NAMES,
  MANIFEST_PTC_TOOL_NAMES,
  type ManifestPtcMutationOnlyToolName,
  type ManifestPtcToolName,
} from "./tool-manifest"

export const MAX_RPC_CALLS = 100
export const PTC_MUTATION_ONLY_TOOL_NAMES: readonly ManifestPtcMutationOnlyToolName[] =
  MANIFEST_PTC_MUTATION_ONLY_TOOL_NAMES
export const PTC_TOOL_NAMES: readonly ManifestPtcToolName[] = MANIFEST_PTC_TOOL_NAMES
export type PtcToolName = ManifestPtcToolName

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
  availableTools: readonly PtcToolDescriptor[]
}
export type WorkerMessage =
  | { kind: "stdout"; text: string }
  | { kind: "stderr"; text: string }
  | { kind: "rpc"; id: number; tool: string; argsJson: string }
  | { kind: "outcome"; outcome: SandboxOutcome }
export type RpcResponse = { id: number; ok: boolean; payload: string }
