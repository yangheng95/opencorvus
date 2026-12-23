import type { ModelMessage, ToolSet } from "ai"
import { ContextBudget } from "@/session/context-budget"
import { RequestBudget } from "@/session/request-budget"
import { Token } from "@/util/token"
import { decisionLimits } from "./kernel-limits"
import { RsiDomainError } from "./types"

type Groups = Record<string, { weight: number; items: readonly unknown[] }>

// Insertion order is priority. Charge serialized entries as embedded message
// text (including escapes), then measure the exact wire-shaped request again.
export function packContext<G extends Groups>(
  input: Parameters<typeof ContextBudget.forRequest>[0] & {
    system: string
    required: string
    groups: G
    tools?: ToolSet
    reserve?: number
  },
) {
  const { usableBudget } = ContextBudget.forRequest(input)
  const limit = usableBudget - decisionLimits.safetyMargin(usableBudget) - (input.reserve ?? 0)
  const groups = Object.entries(input.groups).map(([key, group]) => ({
    key,
    weight: group.weight,
    entries: group.items.map((item) => {
      const text = JSON.stringify(item)
      const cost = Math.max(Token.estimate(text), RequestBudget.estimateJsonValueTokens(text)) + 1
      return { item, cost, included: false }
    }),
  }))
  function measure() {
    const packed = Object.fromEntries(
      groups.map(({ key, entries }) => [key, entries.filter((entry) => entry.included).map((entry) => entry.item)]),
    ) as { [K in keyof G]: G[K]["items"][number][] }
    const content = input.required + "\n" + JSON.stringify(packed)
    const messages: ModelMessage[] = [{ role: "user", content }]
    const { totalTokensEst } = RequestBudget.estimate({ system: [input.system], tools: input.tools, messages })
    return { packed, messages, totalTokensEst, limit }
  }
  const available = limit - measure().totalTokensEst
  if (available < 0) throw new RsiDomainError("prefix_budget_exceeded")
  const weights = groups.reduce((sum, g) => sum + g.weight, 0)
  let remaining = available
  const accepted: { included: boolean }[] = []
  for (const redistribute of [false, true]) {
    for (const group of groups) {
      let quota = redistribute ? remaining : Math.floor((available * group.weight) / weights)
      for (const entry of group.entries) {
        if (entry.included || entry.cost > quota) continue
        entry.included = true
        quota -= entry.cost
        remaining -= entry.cost
        accepted.push(entry)
      }
    }
  }
  let result = measure()
  if (result.totalTokensEst > limit) {
    // Prefix inclusion is monotonic in token count: binary-search the largest
    // accepted prefix that satisfies the wire token limit in O(log N) measures.
    let low = 0
    let high = accepted.length - 1
    let bestResult: ReturnType<typeof measure> | undefined
    while (low <= high) {
      const mid = (low + high) >> 1
      for (let i = 0; i < accepted.length; i++) accepted[i]!.included = i < mid
      const candidate = measure()
      if (candidate.totalTokensEst <= limit) {
        bestResult = candidate
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    if (!bestResult) throw new RsiDomainError("prefix_budget_exceeded")
    result = bestResult
  }
  return result
}
