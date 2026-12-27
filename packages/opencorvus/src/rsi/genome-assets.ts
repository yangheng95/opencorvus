import { createTwoFilesPatch } from "diff"
import { changedHookRisk } from "@/hooks/matcher"
import { InvariantVerifier } from "./invariant-verifier"
import { type RsiChangedAssetRecord } from "./rsi.sql"
import { extractExpertSquadPathParts, isHighRiskGenomeExpertSquadTree } from "./expert-squad-genome"
import { classifyGenomeAssetPath, type RsiAssetKind, type RsiTier } from "./types"

export function extractModulesFromChangedAssets(changed: readonly RsiChangedAssetRecord[]): RsiAssetKind[] {
  return [...new Set(changed.map((item) => item.kind))]
}

export function buildDefaultVersionNotes(input: {
  title: string
  hypothesis: string
  changedAssets: readonly RsiChangedAssetRecord[]
  explicit?: string | null
}): string {
  const explicit = input.explicit?.trim()
  if (explicit) return explicit.slice(0, 4000)
  const grouped = new Map<RsiAssetKind, string[]>()
  for (const item of input.changedAssets) {
    const list = grouped.get(item.kind) ?? []
    list.push(`${item.action} ${item.key}`)
    grouped.set(item.kind, list)
  }
  const moduleSummary = [...grouped.entries()]
    .map(
      ([kind, items]) =>
        `[${kind}] ${items.slice(0, 4).join(", ")}${items.length > 4 ? ` (+${items.length - 4})` : ""}`,
    )
    .join(" | ")
  const base = input.hypothesis.trim() || input.title.trim()
  return (moduleSummary ? `${base}\n${moduleSummary}` : base).slice(0, 4000)
}

export function totalTreeBytes(tree: ReadonlyMap<string, string>): number {
  let bytes = 0
  for (const [k, v] of tree.entries()) {
    if (k === "genome.json") continue
    bytes += Buffer.byteLength(v, "utf8")
  }
  return bytes
}

export function diffGenomeTrees(
  beforeTree: ReadonlyMap<string, string>,
  afterTree: ReadonlyMap<string, string>,
): string {
  const allKeys = new Set([...beforeTree.keys(), ...afterTree.keys()])
  allKeys.delete("genome.json")
  const patches: string[] = []
  for (const key of [...allKeys].sort()) {
    const prev = beforeTree.get(key)
    const next = afterTree.get(key)
    if (prev === next) continue
    if (prev === undefined && next === "") {
      patches.push(`Index: b/${key}\n===================================================================\n--- /dev/null\n+++ b/${key}\n`)
      continue
    }
    if (prev === "" && next === undefined) {
      patches.push(`Index: a/${key}\n===================================================================\n--- a/${key}\n+++ /dev/null\n`)
      continue
    }
    patches.push(createTwoFilesPatch(`a/${key}`, `b/${key}`, prev ?? "", next ?? "", "", "", { context: 3 }))
  }
  return patches.join("\n")
}

export function logicalAssetKey({ kind, key }: RsiChangedAssetRecord) {
  if (kind === "micro_tool") return key.replace(/\.(json|ts)$/, "")
  if (kind === "expert_squad" || kind === "skill") return key.split("/").slice(0, 2).join("/")
  return key
}

export function computeChangedAssets(
  beforeTree: ReadonlyMap<string, string>,
  afterTree: ReadonlyMap<string, string>,
): { changed: RsiChangedAssetRecord[]; maxRequiredTier: RsiTier; netBytesDelta: number } {
  const allKeys = new Set([...beforeTree.keys(), ...afterTree.keys()])
  allKeys.delete("genome.json")
  const changed: RsiChangedAssetRecord[] = []
  let maxRequiredTier: RsiTier = 1
  let netBytesDelta = 0

  for (const key of [...allKeys].sort()) {
    const prev = beforeTree.get(key)
    const next = afterTree.get(key)
    if (prev === next) continue

    let microToolReadonly = true
    let hookHasExecutableCommand = false
    let expertSquadHighRisk = false
    if (key.startsWith("micro-tools/")) {
      const base = key.replace(/\.(json|ts)$/, "")
      for (const specRaw of [beforeTree.get(`${base}.json`), afterTree.get(`${base}.json`)])
        if (specRaw) {
          try {
            const parsed = JSON.parse(specRaw) as { readonly?: boolean }
            if (parsed.readonly === false) microToolReadonly = false
          } catch {}
        }
    } else if (key === "hooks/hooks.json") {
      hookHasExecutableCommand = changedHookRisk(
        prev === undefined ? undefined : InvariantVerifier.parseHooks(prev),
        next === undefined ? undefined : InvariantVerifier.parseHooks(next),
      )
    } else if (key.startsWith("expert-squads/")) {
      const parts = extractExpertSquadPathParts(key)
      if (parts) {
        expertSquadHighRisk =
          isHighRiskGenomeExpertSquadTree(beforeTree, parts.squadID) ||
          isHighRiskGenomeExpertSquadTree(afterTree, parts.squadID)
      }
    }

    const classified = classifyGenomeAssetPath(key, {
      microToolReadonly,
      hookHasExecutableCommand,
      expertSquadHighRisk,
    })
    if (classified.tier > maxRequiredTier) maxRequiredTier = classified.tier
    const prevBytes = prev !== undefined ? Buffer.byteLength(prev, "utf8") : 0
    const nextBytes = next !== undefined ? Buffer.byteLength(next, "utf8") : 0
    const bytesDelta = nextBytes - prevBytes
    netBytesDelta += bytesDelta
    changed.push({
      kind: classified.kind,
      key,
      action: prev === undefined ? "added" : next === undefined ? "deleted" : "modified",
      bytesDelta,
    })
  }
  return { changed, maxRequiredTier, netBytesDelta }
}
