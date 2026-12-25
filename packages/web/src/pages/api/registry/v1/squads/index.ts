import { apiError, apiLocale, registryPage } from "../../../../../lib/website-api"
import type { APIContext } from "astro"
import { getWebsiteRegistry, registryResponse } from "../../../../../lib/website-registry"

export const prerender = false

export const GET = async ({ request }: Pick<APIContext, "request">) => {
  const page = registryPage(new URL(request.url).searchParams)
  if (!page)
    return apiError(
      request,
      400,
      "registry_invalid_page",
      "Use a limit of 1 to 100 and a non-negative integer offset.",
      "每页数量须为 1 至 100 的整数，偏移量须为非负整数。",
    )
  try {
    return registryResponse((await getWebsiteRegistry()).representation(apiLocale(request), page)!)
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
