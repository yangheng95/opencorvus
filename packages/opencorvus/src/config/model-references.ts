import { isRecord } from "@opencorvus-ai/util/is-record"
import type { Source } from "./schema"
import { parseModelReference } from "@/provider/model-ref"

type ModelPath =
  | ["model"]
  | ["habit_guard" | "control", "model"]
  | ["agent" | "runtime_templates" | "command", string, "model"]
  | ["expert_squads", string, "agents", string, "runtime", "model"]

// Stored overlays are sparse and may contain only part of a source layer.
// Walk only model-bearing locations, never arbitrary user metadata or prompts.
function modelLocations(input: Record<string, unknown>) {
  const locations: { path: ModelPath; model: string; variant?: string }[] = []
  function add(path: ModelPath, node: unknown) {
    if (!isRecord(node) || typeof node.model !== "string" || !node.model.trim()) return
    locations.push({ path, model: node.model, ...(typeof node.variant === "string" ? { variant: node.variant } : {}) })
  }
  add(["model"], input)
  for (const key of ["habit_guard", "control"] as const) add([key, "model"], input[key])
  for (const key of ["agent", "runtime_templates"] as const) {
    const entries = input[key]
    if (!isRecord(entries)) continue
    for (const [id, node] of Object.entries(entries)) add([key, id, "model"], node)
  }
  if (isRecord(input.expert_squads)) {
    for (const [squadID, squad] of Object.entries(input.expert_squads)) {
      if (!isRecord(squad) || !isRecord(squad.agents)) continue
      for (const [id, agent] of Object.entries(squad.agents)) {
        if (isRecord(agent)) add(["expert_squads", squadID, "agents", id, "runtime", "model"], agent.runtime)
      }
    }
  }
  if (isRecord(input.command)) {
    for (const [id, command] of Object.entries(input.command)) add(["command", id, "model"], command)
  }
  return locations
}

export function activeModelReferences(input: Source) {
  return modelLocations(input).map(({ model, ...location }) => ({ ...location, ...parseModelReference(model) }))
}

export function providerOverlayPaths(overlay: unknown, providerID: string) {
  if (!isRecord(overlay)) return []
  return modelLocations(overlay).filter(({ model }) => model.startsWith(`${providerID}/`)).map(({ path }) => path)
}

export function detachOverlayModels(overlay: Record<string, unknown>, providerID: string) {
  const paths = providerOverlayPaths(overlay, providerID)
  function detach(node: Record<string, unknown>, path: readonly string[]) {
    const [key, ...rest] = path
    if (!rest.length) {
      delete node.model
      delete node.variant
      return
    }
    const child = node[key]
    if (!isRecord(child)) return
    detach(child, rest)
    if (Object.keys(child).length === 0) delete node[key]
  }
  for (const path of paths) detach(overlay, path)
  return paths
}
