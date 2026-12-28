export const MCP_DISCOVERY_IMPORT_LIMIT = 64

type Scope = "project" | "global"
type ImportTarget = { targetID: string; targetName?: string }

export interface McpDiscoveryReceipt {
  imported: Array<{ targetID: string; name: string; targetScope: Scope }>
  skipped: Array<{ targetID: string; reason: string }>
}

export interface McpDiscoveryImportOutcome extends McpDiscoveryReceipt {
  partial?: {
    failedTargetIDs: string[]
    unattemptedTargetIDs: string[]
    message: string
  }
}

export function isActionableMcpDiscoveryItem(item: { status: string; dismissed: boolean }) {
  return !item.dismissed && (item.status === "importable" || item.status === "name_conflict")
}

export function mcpDiscoveryTarget(item: { id: string; name: string; status: string; suggestedTargetName: string }) {
  return { targetID: item.id, targetName: item.status === "name_conflict" ? item.suggestedTargetName : item.name }
}

/** Each request revalidates its original targets against the newly committed configuration. */
export async function importMcpDiscoveryBatches(
  input: { items: readonly ImportTarget[]; targetScope?: Scope },
  submit: (request: { items: ImportTarget[]; targetScope?: Scope }) => Promise<McpDiscoveryReceipt>,
  describeError: (cause: unknown) => string,
): Promise<McpDiscoveryImportOutcome> {
  const { targetScope } = input
  const targets = input.items.map(item => ({ ...item }))
  const result: McpDiscoveryImportOutcome = { imported: [], skipped: [] }
  for (let start = 0; start < targets.length; start += MCP_DISCOVERY_IMPORT_LIMIT) {
    const items = targets.slice(start, start + MCP_DISCOVERY_IMPORT_LIMIT)
    try {
      const receipt = await submit({ items, ...(targetScope && { targetScope }) })
      result.imported.push(...receipt.imported)
      result.skipped.push(...receipt.skipped)
    } catch (cause) {
      if (start === 0) throw cause
      result.partial = {
        failedTargetIDs: items.map(item => item.targetID),
        unattemptedTargetIDs: targets.slice(start + items.length).map(item => item.targetID),
        message: describeError(cause),
      }
      break
    }
  }
  return result
}
