import { createHash } from "node:crypto"
import { compareCanonicalStrings } from "@/util/canonical-digest"
import { coreBuiltInToolIDs } from "@/agent/tool-pool-data"
import { PlatformCapabilitySetRegistry } from "@/agent/platform-capability-sets"
import { EffectiveGenome } from "@/rsi/effective-genome"

const staticToolIDs = Object.freeze([...coreBuiltInToolIDs()].sort(compareCanonicalStrings))

export namespace ToolCapabilityInventory {
  export function snapshot(): {
    revision: string
    toolIDs: readonly string[]
    descriptions: Readonly<Record<string, string>>
    sets: ReturnType<typeof PlatformCapabilitySetRegistry.all>
  } {
    const microTools = EffectiveGenome.resolveMicroTools()
    if (microTools.length === 0) {
      return Object.freeze({
        revision: PlatformCapabilitySetRegistry.sourceRevision(staticToolIDs),
        toolIDs: staticToolIDs,
        descriptions: Object.freeze({}),
        sets: PlatformCapabilitySetRegistry.all(),
      })
    }
    const descriptions: Record<string, string> = {}
    const merged = new Set<string>(staticToolIDs)
    const digest = createHash("sha256")
    for (const item of microTools) {
      merged.add(item.spec.id)
      descriptions[item.spec.id] = item.spec.description
      digest.update(
        JSON.stringify({
          id: item.spec.id,
          source: item.source,
          description: item.spec.description,
          readonly: item.spec.readonly,
          timeout_ms: item.spec.timeout_ms,
          parameters: item.spec.parameters,
          code: item.code,
        }),
      )
      digest.update("\0")
    }
    const toolIDs = Object.freeze([...merged].sort(compareCanonicalStrings))
    const baseRevision = PlatformCapabilitySetRegistry.sourceRevision(toolIDs)
    return Object.freeze({
      revision: `${baseRevision}:genome:${digest.digest("hex").slice(0, 16)}`,
      toolIDs,
      descriptions: Object.freeze(descriptions),
      sets: PlatformCapabilitySetRegistry.all(),
    })
  }
}
