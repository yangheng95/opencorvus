import {
  DeclarativeHooksFileSchema,
  isBlockingOrExecutable,
  matchesTool,
  TOOL_MATCHED_EVENTS,
  type DeclarativeHookEntry,
  type DeclarativeHookEvent,
} from "@/hooks/matcher"
import { missingSkillTools } from "@/skill/required-tools"
import { Token } from "@/util/token"
import { isHttpWebpageUrl } from "@/util/web-url"
import { isPrivateOrLoopbackHost, normalizeHostname } from "@/sandbox/network-proxy"
import { RsiDomainError, type RsiTier } from "./types"

interface GenomeDependency {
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
  function checkDestination(entry: DeclarativeHookEntry) {
    if (entry.allow_private_network) throw new RsiDomainError("hook_destination_denied")
    if (entry.url === undefined && entry.type !== "http") return
    if (!entry.url || !isHttpWebpageUrl(entry.url)) throw new RsiDomainError("hook_destination_denied")
    const url = new URL(entry.url)
    const host = normalizeHostname(url.hostname)
    if (
      url.username ||
      url.password ||
      isPrivateOrLoopbackHost(host) ||
      host.startsWith("::ffff:") ||
      ["metadata", "metadata.google.internal", "instance-data", "instance-data.ec2.internal"].includes(host)
    )
      throw new RsiDomainError("hook_destination_denied")
  }

  export function parseHooks(content: string) {
    const parsed = DeclarativeHooksFileSchema.safeParse(JSON.parse(content))
    if (!parsed.success) {
      if (parsed.error.issues.some((issue) => issue.path.at(-1) === "url"))
        throw new RsiDomainError("hook_destination_denied")
      throw new RsiDomainError("invalid_genome")
    }
    return parsed.data
  }

  export function dependencies(
    catalog: ReadonlySet<string>,
    skills: Iterable<{ name: string; requiredTools: string[]; scopeKey?: string }>,
    hooks: Iterable<ResolvedHook & { scopeKey?: string }>,
  ) {
    const edges: GenomeDependency[] = []
    for (const skill of skills) {
      const missing = missingSkillTools(skill.requiredTools, catalog)
      if (missing.length)
        throw new RsiDomainError(
          "skill_tool_unresolved",
          skill.scopeKey ? { scopeKey: skill.scopeKey } : {},
          skill.name + " → " + missing.join(", "),
        )
      for (const tool of skill.requiredTools) edges.push({ from: "skills/" + skill.name, to: tool, tier: 1 })
    }
    for (const { id, event, entry, scopeKey } of hooks) {
      checkDestination(entry)
      if (entry.async && entry.fail_closed)
        throw new RsiDomainError("hook_dependency_conflict", scopeKey ? { scopeKey } : {})
      if (!TOOL_MATCHED_EVENTS.has(event)) continue
      const matcher = entry.matcher?.trim() ?? "*"
      if (!matcher.startsWith("/"))
        for (const part of matcher.split("|").map((x) => x.trim()))
          if (!part.includes("*") && !catalog.has(part))
            throw new RsiDomainError("hook_target_unresolved", scopeKey ? { scopeKey } : {}, id + " → " + part)
      const targets = [...catalog].filter((t) => matchesTool(matcher, t))
      if (!targets.length) throw new RsiDomainError("hook_matcher_empty", scopeKey ? { scopeKey } : {}, id)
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
  function instructionBlockOccurrences(tree: ReadonlyMap<string, string>) {
    const counts = new Map<string, Map<string, number>>()
    const tokensByBlock = new Map<string, number>()
    for (const [path, text] of tree) {
      if (!/^(?:overrides\/models\/[^/]+\/)?prompts\//.test(path) && !path.endsWith(".md")) continue
      for (const raw of text.split(/\r?\n\s*\r?\n|(?=^#{1,6}\s)/m)) {
        const block = raw
          .replace(/^#+\s*/, "")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase()
        const n = Token.estimate(block)
        if (n <= 128) continue
        tokensByBlock.set(block, n)
        let byPath = counts.get(block)
        if (!byPath) {
          byPath = new Map<string, number>()
          counts.set(block, byPath)
        }
        byPath.set(path, (byPath.get(path) ?? 0) + 1)
      }
    }
    return { counts, tokensByBlock }
  }

  export function checkInstructions(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>) {
    const prior = instructionBlockOccurrences(before)
    const next = instructionBlockOccurrences(after)
    const seen = new Map<string, string>()
    const review: string[] = []
    for (const [block, afterPaths] of next.counts) {
      const beforePaths = prior.counts.get(block)
      let totalAfter = 0
      for (const count of afterPaths.values()) totalAfter += count
      if (totalAfter > 1) {
        let addedPath: string | undefined
        let existingPath: string | undefined
        for (const [path, count] of afterPaths) {
          const prevCount = beforePaths?.get(path) ?? 0
          if (count > prevCount && !addedPath) addedPath = path
          else if (!existingPath) existingPath = path
        }
        if (addedPath) {
          const otherPath = existingPath ?? addedPath
          throw new RsiDomainError("duplicate_instruction_block", {}, otherPath + " / " + addedPath)
        }
      }
      const n = next.tokensByBlock.get(block) ?? 0
      for (const [path, count] of afterPaths) {
        const prevCount = beforePaths?.get(path) ?? 0
        if (n > 256) {
          const words = new Set(block.split(" "))
          for (const [other, source] of seen) {
            const sourcePrev = prior.counts.get(other)?.get(source) ?? 0
            const sourceNext = next.counts.get(other)?.get(source) ?? 0
            if (count <= prevCount && sourceNext <= sourcePrev) continue
            const tokens = new Set(other.split(" "))
            const intersection = [...words].filter((t) => tokens.has(t)).length
            if (intersection / (tokens.size + words.size - intersection) > 0.85) review.push(source + " / " + path)
          }
        }
        if (!seen.has(block)) seen.set(block, path)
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
