import type { APIRoute } from "astro"
import { serveViews, requireViewRecord } from "../../../../../lib/site-views"

export const prerender = false

export const GET: APIRoute = async ({ request }) => serveViews(request, "read")

export const POST: APIRoute = async (context) => {
  const rejected = requireViewRecord(context)
  if (rejected) return rejected
  return serveViews(context.request, "record")
}
