import { expect, test } from "bun:test"
import { apiError, apiLocale, localizedHeaders } from "../src/lib/website-api"

const request = (languages: string, query = "") =>
  new Request(`https://opencorvus.com/api/registry/v1/squads${query}`, { headers: { "Accept-Language": languages } })

test("language quality selects the highest ranked supported range, breaking ties in header order", () => {
  expect(apiLocale(request("zh-CN;q=0, en;q=1"))).toBe("root")
  expect(apiLocale(request("fr,zh-CN;q=0.9,en;q=0.2"))).toBe("zh-cn")
  expect(apiLocale(request("en;q=0.2, zh-CN;q=0.8"))).toBe("zh-cn")
  expect(apiLocale(request("zh-Hans;q=0.6, en-US;q=0.6"))).toBe("zh-cn")
  expect(apiLocale(request("en;q=0, *;q=0.5"))).toBe("zh-cn")
  expect(apiLocale(request("zh;q=1.2, en"))).toBe("root")
})

test("explicit locales and negotiated response metadata retain their precedence", () => {
  for (const tag of ["zh-cn", "zh-CN", "zh-Hans", "ZH-hAnt-TW"]) {
    expect(apiLocale(request("en", "?locale=" + tag))).toBe("zh-cn")
  }
  for (const tag of ["en", "en-US", "EN-gb"]) {
    expect(apiLocale(request("zh-CN", "?locale=" + tag))).toBe("root")
  }
  const response = apiError(request("en;q=0.2, zh-CN;q=0.8"), 400, "invalid", "Invalid", "无效")
  expect(response.headers.get("Content-Language")).toBe("zh-CN")
  expect(response.headers.get("Vary")).toBe("Accept-Language")
  expect(localizedHeaders("en", { Vary: "Origin" }).get("Vary")).toBe("Origin, Accept-Language")
})
