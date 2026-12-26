import type { PublicLocale } from "../content/public-market"

export function publicNumbers(locale: PublicLocale) {
  const zh = locale === "zh-cn"
  const tag = zh ? "zh-CN" : "en-US"
  const decimal = (digits: number) =>
    new Intl.NumberFormat(tag, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format
  const count = decimal(0)
  const fixed = decimal(2)
  const percent = new Intl.NumberFormat(tag, { style: "percent", minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return {
    count,
    englishCount: (value: number, singular: string, plural = `${singular}s`) =>
      `${count(value)} ${value === 1 ? singular : plural}`,
    fixed,
    percent: (value: number) => percent.format(value / 100),
    points: (value: number) => fixed(value) + (zh ? " 个百分点" : " pp"),
    bytes: (bytes: number) => {
      if (!Number.isFinite(bytes) || bytes <= 0) return ""
      const mib = bytes / 1024 ** 2
      if (mib >= 1024) return decimal(1)(mib / 1024) + (zh ? " 吉比字节" : " GiB")
      if (mib < 1) return count(bytes) + (zh ? " 字节" : " bytes")
      return count(mib) + (zh ? " 兆比字节" : " MiB")
    },
  }
}
