import { compareCanonicalStrings } from "@/util/canonical-digest"
import { coreBuiltInToolIDs } from "@/agent/tool-pool-data"
import { PlatformCapabilitySetRegistry } from "@/agent/platform-capability-sets"
import { GenomeOverlayResolver } from "@/rsi/overlay-resolver"

const staticToolIDs = Object.freeze([...coreBuiltInToolIDs()].sort(compareCanonicalStrings))

export namespace ToolCapabilityInventory {
  export function snapshot(): {
    revision: string
    toolIDs: readonly string[]
    descriptions: Readonly<Record<string, string>>
    sets: ReturnType<typeof PlatformCapabilitySetRegistry.all>
  } {
    const microTools = GenomeOverlayResolver.resolveMicroTools()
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
    for (const item of microTools) {
      merged.add(item.spec.id)
      descriptions[item.spec.id] = item.spec.description
    }
    const toolIDs = Object.freeze([...merged].sort(compareCanonicalStrings))
    return Object.freeze({
      revision: PlatformCapabilitySetRegistry.sourceRevision(toolIDs),
      toolIDs,
      descriptions: Object.freeze(descriptions),
      sets: PlatformCapabilitySetRegistry.all(),
    })
  }
}
