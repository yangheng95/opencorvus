import { createTwoFilesPatch } from "diff"
import { sanitize } from "./markdown"
import { truncateCells } from "./width"
import { t } from "../interactive/i18n"

export function unifiedDiff(path: string, before: string, after: string) {
  return createTwoFilesPatch("a/" + path, "b/" + path, before, after, "", "", { context: 3 })
}

export function renderDiff(patch: string, options: { color?: boolean; width?: number; limit?: number } = {}) {
  const lines = sanitize(patch).trimEnd().split("\n")
  const limit = options.limit ?? 60
  let added = 0,
    removed = 0
  const rows: string[] = []
  for (const line of lines) {
    const header = /^(--- |\+\+\+ |Index:|diff --git )/.test(line)
    const style = header
      ? "1"
      : line.startsWith("@@")
        ? "36"
        : line.startsWith("+")
          ? "32"
          : line.startsWith("-")
            ? "31"
            : ""
    if (style === "32") added++
    if (style === "31") removed++
    if (rows.length < limit) {
      const visible = truncateCells(line, options.width ?? 100)
      rows.push(style && options.color ? `\x1b[${style}m${visible}\x1b[0m` : visible)
    }
  }
  if (lines.length > limit) rows.push("… " + t("more", { count: lines.length - limit }))
  return [`+${added} -${removed}`, ...rows].join("\n")
}
