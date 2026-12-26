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
  return (locale ? locale === "zh-CN" : /^zh\b/i.test(request.headers.get("accept-language") ?? "")) ? "zh-cn" : "root"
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
