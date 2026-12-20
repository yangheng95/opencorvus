import { runMessageWorker, type MessageWorkerInput, type MessageWorkerResult } from "@/agent/message-worker"

export namespace DelegatedWorkerAgent {
  export interface RunInput extends MessageWorkerInput {
    instruction: string
  }
  export type RunResult = MessageWorkerResult

  export async function run(input: RunInput) {
    const instruction = input.instruction.trim()
    if (!instruction) {
      throw new Error(`Projected agent "${input.agentID}" instruction must contain non-whitespace text.`)
    }
    const prompt = [
      "Complete the following delegated instruction using the capabilities exposed in this session.",
      "",
      "## Delegated instruction",
      instruction,
    ].join("\n")
    return runMessageWorker({ ...input, sessionSubject: instruction, prompt })
  }
}
