import type { PublicLocale } from "../content/public-market"

export function publicAlternates(base: string, locale: PublicLocale, path: string, languageHref: string) {
  const canonical = new URL(path, base)
  const counterpart = new URL(languageHref, base)
  if (counterpart.origin !== canonical.origin) throw new TypeError("Language alternate must share the canonical origin")
  const [en, zh] = locale === "root" ? [canonical, counterpart] : [counterpart, canonical]
  return { canonicalUrl: canonical.href, alternates: { en: en.href, "zh-CN": zh.href } }
}
