import { runMessageWorker, type MessageWorkerInput, type MessageWorkerResult } from "@/agent/message-worker"

export namespace ExploreAgent {
  export interface RunInput extends MessageWorkerInput {
    prompt: string
    question: string
  }
  export type RunResult = MessageWorkerResult

  export function run(input: RunInput) {
    return runMessageWorker({ ...input, sessionSubject: input.question })
  }
}
