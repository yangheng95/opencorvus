import enNumber from "d3-format/locale/en-US"
import zhNumber from "d3-format/locale/zh-CN"
import enTime from "d3-time-format/locale/en-US"
import zhTime from "d3-time-format/locale/zh-CN"
import type { SupportedLocale } from "../utils/i18n"

const locales = {
  "en-US": { number: enNumber, time: enTime },
  "zh-CN": { number: zhNumber, time: zhTime },
} satisfies Record<SupportedLocale, { number: typeof enNumber; time: typeof enTime }>

const countTitles: Record<SupportedLocale, string> = {
  "en-US": "Count of Records",
  "zh-CN": "记录数",
}

const zhAggregateSuffixes: Record<string, string> = {
  sum: "总和",
  mean: "平均值",
  average: "平均值",
  median: "中位数",
  min: "最小值",
  max: "最大值",
  distinct: "去重计数",
  valid: "有效数",
  missing: "缺失数",
  q1: "第一四分位数",
  q3: "第三四分位数",
  stdev: "标准差",
  stdevp: "总体标准差",
  variance: "方差",
  variancep: "总体方差",
  product: "乘积",
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
}

function hasExplicitTitle(channel: Record<string, unknown>): boolean {
  if (Object.hasOwn(channel, "title")) return true
  if (isPlainRecord(channel.axis) && Object.hasOwn(channel.axis, "title")) return true
  if (isPlainRecord(channel.legend) && Object.hasOwn(channel.legend, "title")) return true
  return false
}

function localizeZhEncodingChannel(channel: unknown): unknown {
  if (Array.isArray(channel)) return channel.map((entry) => localizeZhEncodingChannel(entry))
  if (!isPlainRecord(channel) || hasExplicitTitle(channel)) return channel
  const aggregate = typeof channel.aggregate === "string" ? channel.aggregate.trim().toLowerCase() : ""
  if (!aggregate) return channel
  const field = typeof channel.field === "string" ? channel.field.trim() : ""
  if (aggregate === "count") {
    return { ...channel, title: field ? `${field} 计数` : countTitles["zh-CN"] }
  }
  const suffix = zhAggregateSuffixes[aggregate]
  if (!suffix || !field) return channel
  return { ...channel, title: `${field} ${suffix}` }
}

function localizeZhEncoding(encoding: unknown): unknown {
  if (!isPlainRecord(encoding)) return encoding
  let changed = false
  const next: Record<string, unknown> = {}
  for (const [channelName, channelDef] of Object.entries(encoding)) {
    const localized = localizeZhEncodingChannel(channelDef)
    if (localized !== channelDef) changed = true
    next[channelName] = localized
  }
  return changed ? next : encoding
}

function localizeZhSpecNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map((item) => localizeZhSpecNode(item))
  if (!isPlainRecord(node)) return node
  let changed = false
  const next: Record<string, unknown> = { ...node }
  if ("encoding" in node) {
    const localized = localizeZhEncoding(node.encoding)
    if (localized !== node.encoding) {
      next.encoding = localized
      changed = true
    }
  }
  for (const key of ["layer", "hconcat", "vconcat", "concat"] as const) {
    if (Array.isArray(node[key])) {
      const items = node[key].map((item) => localizeZhSpecNode(item))
      if (items.some((item, index) => item !== node[key][index])) {
        next[key] = items
        changed = true
      }
    }
  }
  if ("spec" in node && isPlainRecord(node.spec)) {
    const localizedSpec = localizeZhSpecNode(node.spec)
    if (localizedSpec !== node.spec) {
      next.spec = localizedSpec
      changed = true
    }
  }
  return changed ? next : node
}

/** Native per-view definitions; published formats retain Vega's own semantics. */
export function artifactVegaLocale(locale: SupportedLocale) {
  return locales[locale]
}

export function artifactVegaCountTitle(locale: SupportedLocale): string {
  return countTitles[locale]
}

/** Localize unauthored Vega-Lite aggregate titles (e.g. Count of Records) while preserving authored or null titles. */
export function localizeVegaSpecTitles(
  spec: Record<string, unknown>,
  locale: SupportedLocale,
): Record<string, unknown> {
  if (locale !== "zh-CN") return spec
  return localizeZhSpecNode(spec) as Record<string, unknown>
}
