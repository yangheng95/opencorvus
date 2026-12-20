import type { APIRoute } from "astro"
import { getWebsiteRegistry, registryResponse } from "../../../../../../lib/website-registry"

export const prerender = false

export const GET: APIRoute = async ({ params, request }) => {
  const registry = await getWebsiteRegistry()
  const url = new URL(request.url)
  const locale = url.searchParams.get("locale") === "zh-CN" ? "zh-cn" : "root"
  const result = registry.representation(locale, { namespace: params.namespace ?? "", id: params.id ?? "" })
  if (!result)
    return Response.json(
      {
        error: {
          code: "registry_squad_not_found",
          message:
            locale === "zh-cn"
              ? "当前发布中没有此专家团。"
              : "The requested Expert Squad is not part of the active publication.",
        },
      },
      { status: 404, headers: { "cache-control": "no-store" } },
    )
  return registryResponse(result)
}
