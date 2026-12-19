import { localeTag, t } from "./i18n"

export function problemCountLabel(errors: number, warnings: number) {
  return t("problems.count", {
    errors: errors.toLocaleString(localeTag()),
    warnings: warnings.toLocaleString(localeTag()),
  })
}
