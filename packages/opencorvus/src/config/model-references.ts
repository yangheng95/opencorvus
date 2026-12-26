import type { Source } from "./schema"
import { parseModelReference } from "@/provider/model-ref"

type ModelPath =
  | ["model"]
  | ["habit_guard", "model"]
  | ["agent" | "runtime_templates" | "command", string, "model"]
  | ["expert_squads", string, "agents", string, "runtime", "model"]

export function activeModelReferences(input: Source) {
  const refs: Array<ReturnType<typeof parseModelReference> & { path: ModelPath; variant?: string }> = []
  function add(path: ModelPath, value?: string, variant?: string) {
    if (value?.trim()) refs.push({ path, ...parseModelReference(value), ...(variant !== undefined ? { variant } : {}) })
  }
  add(["model"], input.model, input.variant)
  add(["habit_guard", "model"], input.habit_guard?.model)
  for (const [id, agent] of Object.entries(input.agent ?? {})) {
    if ("model" in agent) add(["agent", id, "model"], agent.model, agent.variant)
  }
  for (const [id, runtime] of Object.entries(input.runtime_templates ?? {})) {
    add(["runtime_templates", id, "model"], runtime?.model, runtime?.variant)
  }
  for (const [squadID, squad] of Object.entries(input.expert_squads ?? {})) {
    for (const [id, agent] of Object.entries(squad.agents ?? {})) {
      add(["expert_squads", squadID, "agents", id, "runtime", "model"], agent.runtime?.model, agent.runtime?.variant)
    }
  }
  for (const [id, command] of Object.entries(input.command ?? {})) add(["command", id, "model"], command.model)
  return refs
}
