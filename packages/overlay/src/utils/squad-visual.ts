import { avatarIconName } from "../components/Avatar"
import type { IconName } from "../components/ui/Icon"
import { stageAccent } from "./card-color"
import { normalizeAgentRole, type AgentRole } from "./message"

const SQUAD_MARK_STAGES = [
  "architect",
  "build",
  "visual-qa",
  "deep-research",
  "frontend-design",
  "planner",
] as const

const MONOGRAM_STOP_WORDS = new Set(["and", "of", "the", "for", "in", "on", "to", "a", "an"])

const AGENT_ID_ROLE_MATCHERS: ReadonlyArray<readonly [RegExp, AgentRole]> = [
  [/fact[-_]?check/i, "fact-check"],
  [/deep[-_]?research|researcher/i, "deep-research"],
  [/visual[-_]?qa/i, "visual-qa"],
  [/frontend[-_]?design/i, "frontend-design"],
  [/frontend[-_]?research/i, "frontend-research"],
  [/architect/i, "architect"],
  [/planner/i, "planner"],
  [/analyst/i, "goal-workload-analyst"],
  [/integrity|auditor|verifier/i, "integrity"],
  [/writer|editor|spec/i, "spec"],
  [/build|coder|implement/i, "build"],
  [/explore/i, "explore"],
  [/requirement/i, "requirements"],
]

export function squadMarkAccent(id: string): string {
  let hash = 0
  for (let i = 0; i < id.length; i += 1) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0
  }
  return `var(--card-stage-${SQUAD_MARK_STAGES[hash % SQUAD_MARK_STAGES.length]})`
}

export function squadMonogram(label: string): string {
  const words = label
    .replace(/[^A-Za-z0-9\u4e00-\u9fff]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word && !MONOGRAM_STOP_WORDS.has(word.toLowerCase()))
  if (words.length >= 2) {
    const first = words[0]
    if (/^[A-Z0-9]{2}$/.test(first)) return first
    return `${first[0]}${words[1][0]}`.toUpperCase()
  }
  const single = words[0] || label.trim()
  return single.slice(0, 2).toUpperCase()
}

export function squadAgentVisual(agent: {
  id: string
  base_role?: string
}): { icon: IconName; accent: string } {
  const normalized = normalizeAgentRole(agent.base_role || "")
  if (normalized !== "assistant" && normalized !== "user") {
    return {
      icon: avatarIconName(normalized),
      accent: stageAccent(normalized) ?? squadMarkAccent(agent.id),
    }
  }
  for (const [pattern, role] of AGENT_ID_ROLE_MATCHERS) {
    if (pattern.test(agent.id)) {
      return {
        icon: avatarIconName(role),
        accent: stageAccent(role) ?? squadMarkAccent(agent.id),
      }
    }
  }
  return {
    icon: "config-agent-models",
    accent: squadMarkAccent(agent.id),
  }
}
