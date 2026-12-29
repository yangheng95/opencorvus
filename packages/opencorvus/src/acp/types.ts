import type { McpServer } from "@agentclientprotocol/sdk"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"

export interface ACPSessionState {
  id: string
  cwd: string
  mcpServers: McpServer[]
  createdAt: Date
  model?: {
    providerID: string
    modelID: string
  }
  /** `undefined` inherits the active agent/config variant; `null` clears any inherited variant for the selected base model. */
  variant?: string | null
  modeId: string
}

export interface ACPConfig {
  sdk: OpenCorvusClient
}
