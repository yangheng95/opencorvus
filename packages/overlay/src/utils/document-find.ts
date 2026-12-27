import { localeTag, t } from "./i18n"

export function formatDocumentFindCount(
  current: number,
  total: number,
  formatNumber?: (value: number) => string,
): string {
  const format = formatNumber ?? ((value: number) => value.toLocaleString(localeTag()))
  return t(total === 1 ? "artifact.file.find_count_one" : "artifact.file.find_count", {
    current: format(current),
    total: format(total),
  })
}
