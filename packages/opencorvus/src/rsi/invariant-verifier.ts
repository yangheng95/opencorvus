import {
  isBlockingOrExecutable,
  matchesTool,
  TOOL_MATCHED_EVENTS,
  type DeclarativeHookEntry,
  type DeclarativeHookEvent,
} from "@/hooks/matcher"
import { missingSkillTools } from "@/skill/required-tools"
import { Token } from "@/util/token"
import { RsiDomainError, type RsiTier } from "./types"

export interface GenomeDependency {
  from: string
  to: string
  tier: RsiTier
}
export interface ResolvedHook {
  event: DeclarativeHookEvent
  entry: DeclarativeHookEntry
  source: "global" | "project"
  id: string
}
export interface PrefixMeasurement {
  systemTokens: number
  toolSchemaTokens: number
  totalPrefixTokens: number
  usableContextTokens: number
}

export namespace InvariantVerifier {
  export function dependencies(
    catalog: ReadonlySet<string>,
    skills: Iterable<{ name: string; requiredTools: string[] }>,
    hooks: Iterable<ResolvedHook>,
  ) {
    const edges: GenomeDependency[] = []
    for (const skill of skills) {
      const missing = missingSkillTools(skill.requiredTools, catalog)
      if (missing.length) throw new RsiDomainError("skill_tool_unresolved", {}, skill.name + " → " + missing.join(", "))
      for (const tool of skill.requiredTools) edges.push({ from: "skills/" + skill.name, to: tool, tier: 1 })
    }
    for (const { id, event, entry } of hooks) {
      if (entry.allow_private_network || (entry.url && new URL(entry.url).username))
        throw new RsiDomainError("hook_destination_denied")
      if (entry.async && entry.fail_closed) throw new RsiDomainError("hook_dependency_conflict")
      if (!TOOL_MATCHED_EVENTS.has(event)) continue
      const matcher = entry.matcher?.trim() ?? "*"
      if (!matcher.startsWith("/"))
        for (const part of matcher.split("|").map((x) => x.trim()))
          if (!part.includes("*") && !catalog.has(part))
            throw new RsiDomainError("hook_target_unresolved", {}, id + " → " + part)
      const targets = [...catalog].filter((t) => matchesTool(matcher, t))
      if (!targets.length) throw new RsiDomainError("hook_matcher_empty", {}, id)
      for (const tool of targets)
        edges.push({ from: "hooks/" + id, to: tool, tier: isBlockingOrExecutable(entry) ? 4 : 2 })
    }
    return edges
  }
  export function impact(changed: readonly { key: string }[], ...graphs: GenomeDependency[][]): RsiTier {
    const tools = new Set(
      changed.flatMap(({ key }) => (key.startsWith("micro-tools/") ? [key.slice(12).split(".")[0]!] : [])),
    )
    return Math.max(
      1,
      ...graphs
        .flat()
        .filter((d) => tools.has(d.to))
        .map((d) => d.tier),
    ) as RsiTier
  }
  export function checkInstructions(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>) {
    const blocks = new Map<string, string>()
    const review: string[] = []
    for (const [path, text] of after) {
      if (!path.startsWith("prompts/") && !path.endsWith(".md")) continue
      for (const raw of text.split(/\r?\n\s*\r?\n|(?=^#{1,6}\s)/m)) {
        const block = raw
          .replace(/^#+\s*/, "")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase()
        const n = Token.estimate(block)
        if (n <= 128) continue
        const existing = blocks.get(block)
        if (existing && (before.get(path) !== text || before.get(existing) !== after.get(existing)))
          throw new RsiDomainError("duplicate_instruction_block", {}, existing + " / " + path)
        if (n > 256 && before.get(path) !== text) {
          const words = new Set(block.split(" "))
          for (const [other, source] of blocks) {
            const tokens = new Set(other.split(" "))
            const intersection = [...words].filter((t) => tokens.has(t)).length
            if (intersection / (tokens.size + words.size - intersection) > 0.85) review.push(source + " / " + path)
          }
        }
        blocks.set(block, path)
      }
    }
    return review
  }
  export function prefix(base: PrefixMeasurement[], candidate: PrefixMeasurement[], tier: RsiTier) {
    const p95 = (xs: PrefixMeasurement[]) =>
      xs.map((x) => x.totalPrefixTokens).sort((a, b) => a - b)[Math.ceil(xs.length * 0.95) - 1]!
    if (!base.length || !candidate.length) throw new RsiDomainError("evaluation_incomplete")
    const delta = p95(candidate) - p95(base)
    if (
      candidate.some((x) => x.totalPrefixTokens > x.usableContextTokens) ||
      Math.max(...candidate.map((x) => x.totalPrefixTokens)) - Math.max(...base.map((x) => x.totalPrefixTokens)) >
        512 ||
      (tier <= 2 && delta > p95(base) * 0.03)
    )
      throw new RsiDomainError("prefix_budget_exceeded")
    return (delta / Math.max(1, p95(base))) * 100
  }
}
