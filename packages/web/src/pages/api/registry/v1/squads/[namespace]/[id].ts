import { apiError, apiLocale } from "../../../../../../lib/website-api"
import type { APIContext } from "astro"
import { getWebsiteRegistry, registryResponse } from "../../../../../../lib/website-registry"

export const prerender = false

import { squadParams } from "../../../../../../lib/website-registry-contract"
export const GET = async ({ params, request }: Pick<APIContext, "params" | "request">) => {
  const identity = squadParams.safeParse(params)
  if (!identity.success)
    return apiError(request, 400, "registry_invalid_squad", "Invalid squad identity.", "专家团标识无效。")
  try {
    const result = (await getWebsiteRegistry()).representation(apiLocale(request), identity.data)
    if (!result)
      return apiError(
        request,
        404,
        "registry_squad_not_found",
        "The requested Expert Squad is not part of the active publication.",
        "当前发布中没有此专家团。",
      )
    return registryResponse(result)
  } catch {
    return apiError(
      request,
      503,
      "registry_unavailable",
      "The registry is temporarily unavailable.",
      "专家团目录暂不可用。",
    )
  }
}
