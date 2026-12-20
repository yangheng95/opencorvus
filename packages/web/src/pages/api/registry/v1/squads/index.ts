import type { APIRoute } from "astro"
import { getWebsiteRegistry, registryResponse } from "../../../../../lib/website-registry"

export const prerender = false

export const GET: APIRoute = async ({ request }) => {
  const registry = await getWebsiteRegistry()
  const url = new URL(request.url)
  const locale = url.searchParams.get("locale") === "zh-CN" ? "zh-cn" : "root"
  const rawOffset = Number.parseInt(url.searchParams.get("offset") ?? "0", 10)
  const offset = Number.isSafeInteger(rawOffset) ? Math.max(0, rawOffset) : 0
  const limit = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get("limit") ?? "50", 10) || 50))
  return registryResponse(registry.representation(locale, { offset, limit })!)
}
