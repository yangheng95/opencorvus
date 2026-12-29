import type { LLMActivityEvent } from "@/llm/activity"
import type { projectWireToolsForStream } from "@/runtime/tool-pipeline"
import type { LLM } from "./llm"
import type { Message } from "./message"
import type { createProcessorStreamParts } from "./processor-stream-parts"
import type { BatchContext, createStagedCalls } from "./processor-tool-batch"
import type { ToolResultControl } from "./tool-result-control"

export type Admission =
  | {
      resolveStagedPart: (
        toolCallID: string,
        toolName: string,
        toolInput: Message.ToolInput,
      ) => Message.ToolPart | undefined
      onDurableToolRequestPersisted: () => void
    }
  | undefined

export type StepFinish = {
  reason: string
  tokens: Message.StepFinishPart["tokens"]
  cost: number
  billing?: Message.StepFinishPart["billing"]
  timing?: Message.StepFinishPart["timing"]
}

export interface StreamContext extends BatchContext {
  streamParts: ReturnType<typeof createProcessorStreamParts>
  wireTools: ReturnType<typeof projectWireToolsForStream>
  stagedCalls: ReturnType<typeof createStagedCalls>["stagedCalls"]
  retireStagedPhase1Calls: ReturnType<typeof createStagedCalls>["retireStagedPhase1Calls"]
  options?: { beforeRequest(request: LLM.PreparedRequest): Promise<boolean> }
  admit(): Promise<void> | undefined
  activePhase1ToolAdmission: Admission
  acceptStepFinish(finish: StepFinish): Promise<void>
  needsCompaction: boolean
  readonly parkAfterToolResult: boolean
  readonly coordinationHandoff: Extract<ToolResultControl, { kind: "handoff_drain" }> | undefined
  nextStepSequence: number
  pendingStart?: Extract<LLMActivityEvent, { type: "started" }>
}
