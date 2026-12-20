import type { Config } from "./config"

export type ProjectConfigReconciliation = {
  before: Config.Info
  after: Config.Info
  ownsTransition?: () => boolean
}
type Prepare = (input: ProjectConfigReconciliation) => Promise<() => Promise<void>>
let prepare: Prepare

export function registerMcpReconciliation(handler: Prepare) {
  prepare = handler
}

export function prepareMcpReconciliation(input: ProjectConfigReconciliation) {
  if (!prepare) throw new Error("MCP configuration reconciliation is not registered")
  return prepare(input)
}
