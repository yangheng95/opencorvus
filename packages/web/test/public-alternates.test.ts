import { expect, test } from "bun:test"
import { publicAlternates } from "../src/lib/public-alternates"

test.each(["/", "/blog/meridian-quant/", "/changelog/1.2.3/", "/market/", "/market/team/example/"])(
  "both members of the %s route pair resolve the same language destinations", path => {
    const base = "https://example.org"
    const en = "/site" + path
    const zh = "/site/zh-cn" + path
    const alternates = { en: base + en, "zh-CN": base + zh }
    expect(publicAlternates(base, "root", en, zh)).toEqual({ canonicalUrl: base + en, alternates })
    expect(publicAlternates(base, "zh-cn", zh, en)).toEqual({ canonicalUrl: base + zh, alternates })
  },
)
