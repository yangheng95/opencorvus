import { RegistryConnection } from "./website-registry-connection"
import { WebsiteRegistryIntegrityError } from "./website-registry-contract"

/** Views are bucketed by UTC month so the site can show this month next to all time. */
function viewMonth(now: number) {
  return new Date(now * 1000).toISOString().slice(0, 7)
}
export type WebsiteViewSummary = {
  month: string
  monthViews: number
  totalViews: number
}

export function viewSummary(ctx: RegistryConnection, now = Math.floor(Date.now() / 1000)): WebsiteViewSummary {
  const month = viewMonth(now)
  const row = ctx.sqlite
    .query<
      { totalViews: number; monthViews: number },
      [string]
    >("SELECT s.total_views AS totalViews, COALESCE(m.views,0) AS monthViews FROM site_view_summary s LEFT JOIN site_view_month m ON m.month = ? WHERE s.singleton = 1")
    .get(month)
  if (!row) throw new WebsiteRegistryIntegrityError("View summary is missing")
  return { month, ...row }
}
export function recordView(ctx: RegistryConnection, now = Math.floor(Date.now() / 1000)): WebsiteViewSummary {
  return ctx.sqlite.transaction(() => {
    ctx.sqlite.run(
      "INSERT INTO site_view_month(month, views) VALUES (?, 1) ON CONFLICT(month) DO UPDATE SET views = views + 1",
      [viewMonth(now)],
    )
    const updated = ctx.sqlite.run(
      "UPDATE site_view_summary SET total_views = total_views + 1, updated_at = ? WHERE singleton = 1",
      [now],
    ).changes
    if (updated !== 1) throw new WebsiteRegistryIntegrityError("View summary is missing")
    return viewSummary(ctx, now)
  })()
}

export function assertViewSummary(ctx: RegistryConnection) {
  const summary = ctx.sqlite
    .query<
      { total_views: number; total: number },
      []
    >("SELECT total_views, (SELECT COALESCE(SUM(views),0) FROM site_view_month) AS total FROM site_view_summary WHERE singleton = 1")
    .get()
  if (
    !summary ||
    !Number.isSafeInteger(summary.total_views) ||
    summary.total_views < 0 ||
    summary.total_views !== summary.total
  )
    throw new WebsiteRegistryIntegrityError("View summary does not match its monthly buckets")
}
