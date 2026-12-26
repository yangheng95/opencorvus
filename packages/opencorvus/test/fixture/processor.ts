import { SessionProcessor } from "@/session/processor"

const create = SessionProcessor.create
type CreateInput = Parameters<typeof create>[0]
type Processor = ReturnType<typeof create>
export type ProcessInput = Parameters<Processor["process"]>[0]

/** Capture the production factory before a test installs its create spy. */
export function processorWithStep(
  step: (input: CreateInput) => Processor["process"],
): typeof create {
  return (input) => {
    const processor = create(input)
    processor.process = step(input)
    return processor
  }
}
