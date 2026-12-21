type PageTool = {
  name?: unknown
  description?: unknown
  inputSchema?: unknown
  readOnlyHint?: unknown
  annotations?: { readOnlyHint?: unknown; untrustedContentHint?: unknown }
}
type ModelContextHost = {
  modelContext?: {
    listTools?: () => Promise<unknown[] | { tools?: unknown[] }>
    getTools?: () => Promise<unknown[]>
    tools?: unknown[]
    callTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>
    executeTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>
  }
}

import type { PlaywrightPage } from "./worker-entry.model"
import { BrowserUseError } from "./protocol"

async function probeWebMcpTools(page: PlaywrightPage): Promise<{
  webmcpAvailable: boolean
  tools: Array<{
    name: string
    description: string
    inputSchema?: unknown
    readOnlyHint?: boolean
    untrustedContentHint?: boolean
  }>
}> {
  const result = await page.evaluate(async () => {
    const mc = (document as ModelContextHost).modelContext ?? (navigator as ModelContextHost).modelContext
    if (!mc || typeof mc !== "object") {
      return { webmcpAvailable: false, tools: [] }
    }
    let rawTools: unknown[] = []
    try {
      if (typeof mc.listTools === "function") {
        const res = await mc.listTools()
        rawTools = Array.isArray(res) ? res : Array.isArray(res?.tools) ? res.tools : []
      } else if (typeof mc.getTools === "function") {
        const res = await mc.getTools()
        rawTools = Array.isArray(res) ? res : []
      } else if (Array.isArray(mc.tools)) {
        rawTools = mc.tools
      }
    } catch (error) {
      return { discoveryError: String(error) }
    }
    return {
      webmcpAvailable: true,
      tools: rawTools.slice(0, 50).map((value) => {
        const tool: PageTool = value && typeof value === "object" ? value : {}
        return {
          name: String(tool?.name ?? ""),
          description: String(tool?.description ?? "").slice(0, 300),
          ...(tool?.inputSchema ? { inputSchema: tool.inputSchema } : {}),
          ...(typeof tool?.annotations?.readOnlyHint === "boolean"
            ? { readOnlyHint: tool.annotations.readOnlyHint }
            : typeof tool?.readOnlyHint === "boolean"
              ? { readOnlyHint: tool.readOnlyHint }
              : {}),
          ...(typeof tool?.annotations?.untrustedContentHint === "boolean"
            ? { untrustedContentHint: tool.annotations.untrustedContentHint }
            : {}),
        }
      }),
    }
  })
  if ("discoveryError" in result)
    throw new BrowserUseError("BROWSER_WEBMCP_UNAVAILABLE", "Page tool discovery failed.", {
      reason: result.discoveryError,
    })
  return result
}

async function invokeWebMcpTool(
  page: PlaywrightPage,
  toolName: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const outcome = await page.evaluate(
    async ({ name, inputArgs }: { name: string; inputArgs: Record<string, unknown> }) => {
      const mc = (document as ModelContextHost).modelContext ?? (navigator as ModelContextHost).modelContext
      if (!mc || typeof mc !== "object") {
        return { ok: false, reason: "unavailable" as const }
      }
      if (typeof mc.callTool === "function") {
        return { ok: true, result: await mc.callTool(name, inputArgs) }
      }
      if (typeof mc.executeTool === "function") {
        return { ok: true, result: await mc.executeTool(name, inputArgs) }
      }
      return { ok: false, reason: "no_executor" as const }
    },
    { name: toolName, inputArgs: args },
  )
  if (!outcome.ok) {
    throw new BrowserUseError(
      "BROWSER_WEBMCP_UNAVAILABLE",
      `Page does not expose a callable WebMCP document.modelContext runtime (${outcome.reason}).`,
      { toolName },
    )
  }
  return outcome.result
}

export { probeWebMcpTools, invokeWebMcpTool }
