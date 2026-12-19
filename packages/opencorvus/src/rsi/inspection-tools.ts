import { tool } from "ai"
import z from "zod"
import { RequestBudget } from "@/session/request-budget"
import { FactoryGenomeAssets } from "./factory-assets"
import { decisionLimits } from "./kernel-limits"
import type { PublicDevelopmentEvidence } from "./trace-projection"
import { classifyGenomeAssetPath, RsiAssetKindSchema, RsiDomainError, type RsiAssetKind, type ScopeRef } from "./types"

const viewSchema = z.enum(["search_parent", "deployed_effective"])
type View = z.infer<typeof viewSchema>

export function inspectionSnapshot(
  input: ScopeRef & {
    searchParent: ReadonlyMap<string, string>
    deployed: { files: ReadonlyMap<string, string>; sources: ReadonlyMap<string, string> }
    allowedModules: readonly RsiAssetKind[]
    allowBuiltinToolEvolution: boolean
    evidence: readonly PublicDevelopmentEvidence[]
  },
) {
  function assets(view: View, tree: ReadonlyMap<string, string>) {
    return [...tree]
      .sort(([a], [b]) => a.localeCompare(b))
      .flatMap(([path, content]) => {
        if (
          path === "genome.json" ||
          (view === "deployed_effective" && input.deployed.sources.get(path) !== input.scope)
        )
          return []
        if (!input.allowBuiltinToolEvolution && FactoryGenomeAssets.isBuiltinToolPromptPath(path)) return []
        const { kind } = classifyGenomeAssetPath(path)
        if (!input.allowedModules.includes(kind)) return []
        return [Object.freeze({ view, ref: view + ":" + path, path, kind, content })]
      })
  }
  const evidence = input.evidence
    .filter((item) => input.scope === "global" || item.projectID === input.projectID)
    .map(({ id, projectID, sessionID, occurrenceID, fingerprint, kind, turns, parts }) =>
      Object.freeze({
        id,
        projectID,
        sessionID,
        occurrenceID,
        fingerprint,
        kind,
        turns: Object.freeze(turns.map(({ text }) => Object.freeze({ text }))),
        parts: Object.freeze(parts.map(({ tool, outcome, exit }) => Object.freeze({ tool, outcome, exit }))),
      }),
    )
  return Object.freeze({
    search_parent: Object.freeze(assets("search_parent", input.searchParent)),
    deployed_effective: Object.freeze(assets("deployed_effective", input.deployed.files)),
    evidence: Object.freeze(evidence),
  })
}

export type InspectionSnapshot = ReturnType<typeof inspectionSnapshot>

export function inspectionTools(snapshot: InspectionSnapshot) {
  let calls = 0
  let remaining: number = decisionLimits.totalToolTokens
  // Reserve and charge before returning a promise, including parallel calls in one step.
  function inspect<T>(read: (budget: number) => T) {
    if (++calls > decisionLimits.maxToolCalls) throw new RsiDomainError("replay_step_limit")
    const budget = Math.min(remaining, decisionLimits.toolResultTokens)
    const result = read(budget)
    const cost = RequestBudget.estimateJsonValueTokens(result)
    if (cost > budget) throw new RsiDomainError("prefix_budget_exceeded")
    remaining -= cost
    return result
  }
  const page = z.number().int().positive().max(decisionLimits.pageSize).optional()
  const list = z.strictObject({
    view: viewSchema,
    kind: RsiAssetKindSchema.optional(),
    cursor: z.number().int().nonnegative().optional(),
    limit: page,
  })
  const read = z.strictObject({
    ref: z.string().min(1),
    startLine: z.number().int().positive().optional(),
    lineCount: page,
  })
  const inspectRefs = z.strictObject({ refs: z.array(z.string().min(1)).min(1).max(decisionLimits.evidencePerCall) })
  return {
    list_genome_assets: tool({
      description: "List authorized assets in one frozen view. Pass nextCursor to continue.",
      inputSchema: list,
      execute: async (args: z.infer<typeof list>) =>
        inspect((budget) => {
          const { view, kind, cursor = 0, limit = decisionLimits.pageSize } = list.parse(args)
          const rows = snapshot[view].filter((asset) => !kind || asset.kind === kind)
          const items = rows.slice(cursor, cursor + limit).map(({ ref, path, kind }) => ({ ref, path, kind }))
          const result = () => ({
            items,
            nextCursor: cursor + items.length < rows.length ? cursor + items.length : null,
          })
          while (items.length > 1 && RequestBudget.estimateJsonValueTokens(result()) > budget) items.pop()
          return result()
        }),
    }),
    read_genome_asset: tool({
      description: "Read complete lines from a listed asset ref, starting at line 1. Use nextLine for continuation.",
      inputSchema: read,
      execute: async (args: z.infer<typeof read>) =>
        inspect((budget) => {
          const { ref, startLine = 1, lineCount = decisionLimits.pageSize } = read.parse(args)
          const asset =
            snapshot.search_parent.find((item) => item.ref === ref) ??
            snapshot.deployed_effective.find((item) => item.ref === ref)
          if (!asset) throw new RsiDomainError("module_scope_exceeded")
          const source = asset.content.split("\n")
          const lines = source.slice(startLine - 1, startLine - 1 + lineCount)
          const result = () => ({
            ref,
            startLine,
            lines,
            nextLine: startLine + lines.length <= source.length ? startLine + lines.length : null,
          })
          while (lines.length > 1 && RequestBudget.estimateJsonValueTokens(result()) > budget) lines.pop()
          return result()
        }),
    }),
    inspect_evidence: tool({
      description: "Read authorized development records by revision or occurrence ID.",
      inputSchema: inspectRefs,
      execute: async (args: z.infer<typeof inspectRefs>) =>
        inspect(() =>
          inspectRefs.parse(args).refs.map((ref) => {
            const match = snapshot.evidence.find((row) => row.id === ref || row.occurrenceID === ref)
            if (!match) throw new RsiDomainError("insufficient_evidence")
            return match
          }),
        ),
    }),
  }
}
