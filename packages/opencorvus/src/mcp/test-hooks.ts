import { type Tool as MCPToolDef } from "@modelcontextprotocol/sdk/types.js"
import { collectMcpToolDefinitionPages } from "./pagination"
import { McpAuth } from "./auth"
import { throwRejectedOAuthCallback } from "./oauth-finish"
import { pendingOAuthFinishes, oauthFinishKey, runtimeHooks } from "./oauth-flow-state"
import { mcpAuthKey } from "./identity"

export namespace TestHooks {
  export async function collectToolDefinitionPages(
    list: (cursor: string | undefined) => Promise<{ tools: MCPToolDef[]; nextCursor?: string }>,
  ): Promise<MCPToolDef[]> {
    return collectMcpToolDefinitionPages(list)
  }

  export async function rethrowRejectedOAuthCallback(input: {
    authKey: string
    revision: McpAuth.Revision
    callbackError: Error
  }): Promise<never> {
    return throwRejectedOAuthCallback(input.authKey, input.revision, input.callbackError)
  }

  export function oauthFinishJoinCount(mcpName: string, oauthState: string): number {
    return pendingOAuthFinishes.get(oauthFinishKey(mcpAuthKey(mcpName), oauthState))?.joiners ?? 0
  }

  export function oauthFinishInFlight(mcpName: string, oauthState: string): boolean {
    return pendingOAuthFinishes.has(oauthFinishKey(mcpAuthKey(mcpName), oauthState))
  }

  export function setOAuthFinishingLeaseTiming(input: { durationMs: number; renewIntervalMs: number }): () => void {
    if (input.durationMs <= 0 || input.renewIntervalMs <= 0 || input.renewIntervalMs >= input.durationMs) {
      throw new Error("OAuth finishing lease timing requires 0 < renewIntervalMs < durationMs")
    }
    const previous = {
      durationMs: runtimeHooks.oauthFinishingLeaseDurationMs,
      renewIntervalMs: runtimeHooks.oauthFinishingRenewIntervalMs,
    }
    runtimeHooks.oauthFinishingLeaseDurationMs = input.durationMs
    runtimeHooks.oauthFinishingRenewIntervalMs = input.renewIntervalMs
    return () => {
      runtimeHooks.oauthFinishingLeaseDurationMs = previous.durationMs
      runtimeHooks.oauthFinishingRenewIntervalMs = previous.renewIntervalMs
    }
  }

  export function setAfterOAuthCallbackScopeResolution(hook: (() => Promise<void>) | undefined): void {
    runtimeHooks.afterOAuthCallbackScopeResolutionForTest = hook
  }

  export function setAfterStaticConfigureRuntimeAdmission(hook: (() => Promise<void>) | undefined): void {
    runtimeHooks.afterStaticConfigureRuntimeAdmissionForTest = hook
  }
}
