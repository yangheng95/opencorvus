import { apiError } from "../../../../../../../../../lib/website-api"
import type { APIContext } from "astro"
import { getWebsiteRegistry } from "../../../../../../../../../lib/website-registry"

export const prerender = false

import {
  archiveParams,
  WebsiteRegistryCounterError,
  WebsiteRegistryIntegrityError,
} from "../../../../../../../../../lib/website-registry-contract"
type ArchiveContext = Pick<APIContext, "params" | "request">

export const GET = (context: ArchiveContext) => respond(context, "GET")
export const HEAD = async (context: ArchiveContext) => {
  const response = await respond(context, "HEAD")
  return new Response(null, { status: response.status, headers: response.headers })
}

async function respond({ params, request }: ArchiveContext, method: "GET" | "HEAD") {
  const identity = archiveParams.safeParse(params)
  if (!identity.success)
    return apiError(request, 400, "registry_invalid_revision", "Invalid archive identity.", "归档版本标识无效。")
  const { namespace, id, version, packageDigest } = identity.data
  try {
    const registry = await getWebsiteRegistry()
    const descriptor = registry.archive(namespace, id, version, packageDigest)
    if (!descriptor)
      return apiError(
        request,
        404,
        "registry_revision_not_found",
        "This revision is outside the active publication.",
        "当前发布中没有此版本。",
      )
    return await registry.archiveResponse(descriptor, method)
  } catch (error) {
    if (error instanceof WebsiteRegistryCounterError)
      return apiError(
        request,
        503,
        "registry_archive_counter_failure",
        "Download counting is unavailable.",
        "下载计数暂不可用。",
      )
    if (error instanceof WebsiteRegistryIntegrityError)
      return apiError(
        request,
        503,
        "registry_archive_integrity_failure",
        "Archive integrity verification failed.",
        "归档文件完整性校验失败。",
      )
    return apiError(
      request,
      503,
      "registry_archive_storage_failure",
      "Archive storage is unavailable.",
      "归档存储暂不可用。",
    )
  }
}
