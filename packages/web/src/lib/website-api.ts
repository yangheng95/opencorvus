export function localizedHeaders(language: string, init: HeadersInit) {
  const headers = new Headers(init)
  headers.set("Content-Language", language)
  const vary =
    headers
      .get("Vary")
      ?.split(",")
      .map((token) => token.trim().toLowerCase()) ?? []
  if (!vary.includes("*") && !vary.includes("accept-language")) headers.append("Vary", "Accept-Language")
  return headers
}

export function apiLocale(request: Request) {
  const locale = new URL(request.url).searchParams.get("locale")
  if (locale) return locale === "zh-CN" ? "zh-cn" : "root"

  const ranges = (request.headers.get("accept-language") ?? "").split(",")
  const preferences = new Map<string, { quality: number; index: number }>()
  for (const [index, range] of ranges.entries()) {
    const match = /^(?:(en|zh)(?:-[a-z0-9]{1,8})*|\*)(?:\s*;\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/i.exec(range.trim())
    if (!match) continue
    const language = match[1]?.toLowerCase() ?? "*"
    const quality = Number(match[2] ?? 1)
    if (quality > (preferences.get(language)?.quality ?? -1)) preferences.set(language, { quality, index })
  }
  const wildcard = preferences.get("*")
  const en = preferences.get("en") ?? wildcard
  const zh = preferences.get("zh") ?? wildcard
  if (zh?.quality && (!en || zh.quality > en.quality || (zh.quality === en.quality && zh.index < en.index))) {
    return "zh-cn"
  }
  return "root"
}

export function apiError(request: Request, status: number, code: string, en: string, zh: string) {
  const chinese = apiLocale(request) === "zh-cn"
  return Response.json(
    { error: { code, message: chinese ? zh : en } },
    { status, headers: localizedHeaders(chinese ? "zh-CN" : "en", { "cache-control": "no-store" }) },
  )
}

export function registryPage(params: URLSearchParams) {
  const parse = (key: string, defaultValue: number) => {
    const values = params.getAll(key)
    if (!values.length) return defaultValue
    if (values.length !== 1 || !/^\d+$/.test(values[0]!)) return NaN
    return Number(values[0])
  }
  const limit = parse("limit", 50),
    offset = parse("offset", 0)
  if (
    !Number.isSafeInteger(limit) ||
    !Number.isSafeInteger(offset) ||
    limit < 1 ||
    limit > 100 ||
    offset > Number.MAX_SAFE_INTEGER - limit
  )
    return
  return { limit, offset }
}
