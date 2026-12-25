import { apiError } from "./website-api"
import type { APIContext } from "astro"
import { getWebsiteRegistry, type WebsiteViewSummary } from "./website-registry"

export function viewResponse(summary: WebsiteViewSummary, status = 200) {
  return Response.json(
    { protocol: "opencorvus/site-views@1", ...summary },
    { status, headers: { "cache-control": "no-store" } },
  )
}

function canonicalViewOrigin(context: Pick<APIContext, "request" | "url">) {
  const configured = process.env.OPENCORVUS_WEB_PUBLIC_ORIGIN
  if (configured) return new URL(configured).origin
  if (process.env.NODE_ENV === "production") return "https://opencorvus.com"
  return context.url.origin
}

/**
 * A view is recorded by the page the reader is already on, so the record is only accepted from
 * this site's own document. It keeps another origin from scripting the counter upwards.
 */
export function requireViewRecord(context: Pick<APIContext, "request" | "url">) {
  const origin = context.request.headers.get("origin")
  const fetchSite = context.request.headers.get("sec-fetch-site")
  if (origin !== canonicalViewOrigin(context) || fetchSite !== "same-origin") {
    return apiError(
      context.request,
      403,
      "site_view_origin_rejected",
      "Recording a view requires the canonical same-origin website.",
      "仅允许从本站同源页面记录访问量。",
    )
  }
  return undefined
}

export async function readViewSummary() {
  return (await getWebsiteRegistry()).viewSummary()
}

export async function recordView() {
  return (await getWebsiteRegistry()).recordView()
}

export async function serveViews(request: Request, mode: "read" | "record") {
  try {
    return viewResponse(await (mode === "read" ? readViewSummary() : recordView()))
  } catch {
    return apiError(
      request,
      503,
      "site_views_unavailable",
      "View counts are temporarily unavailable.",
      "访问量暂不可用。",
    )
  }
}
