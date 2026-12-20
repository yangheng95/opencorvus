import { createTwoFilesPatch } from "diff"
import { sanitize } from "./markdown"
import { paint, type Palette, type Role } from "./theme"
import { wrapCells } from "./width"
import { t } from "../interactive/i18n"

export function unifiedDiff(path: string, before: string, after: string) {
  return createTwoFilesPatch("a/" + path, "b/" + path, before, after, "", "", { context: 3 })
}

export function parseDiff(patch: string) {
  let before = 0,
    after = 0,
    additions = 0,
    deletions = 0
  const hunks: number[] = []
  const lines = sanitize(patch)
    .replace(/\n$/, "")
    .split("\n")
    .map((text, i) => {
      const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(text)
      let role: Role | undefined
      if (hunk) {
        before = Number(hunk[1] ?? 1)
        after = Number(hunk[2] ?? 1)
        hunks.push(i)
        role = "diffHunk"
      } else if (after && text.startsWith("+")) {
        role = "diffAdd"
        additions++
        after--
      } else if (before && text.startsWith("-")) {
        role = "diffDel"
        deletions++
        before--
      } else if (text.startsWith(" ")) {
        before = Math.max(0, before - 1)
        after = Math.max(0, after - 1)
      } else if (/^(--- |\+\+\+ |Index:|diff --git )/.test(text)) {
        before = after = 0
        role = "diffHeader"
      }
      return { text, role }
    })
  return { lines, hunks, additions, deletions }
}

type Options = Palette & { width?: number; limit?: number }
export function renderDiff(patch: string, options: Options = {}) {
  const { lines, hunks, additions, deletions } = parseDiff(patch)
  const limit = options.limit ?? 60
  const rows: string[] = []
  if (hunks.length) rows.push("+" + additions + " -" + deletions)
  for (const { text, role } of lines.slice(0, limit)) {
    const line = text.replaceAll("\t", "    ")
    const value = role ? paint(options, role, line, role === "diffHeader" ? [1] : []) : line
    rows.push(...wrapCells(value, options.width ?? 100))
  }
  if (lines.length > limit) rows.push("… " + t("more", { count: lines.length - limit }))
  return rows.join("\n")
}

export function diffSections(file: string, patch: string, additions?: number, deletions?: number) {
  const parsed = parseDiff(patch)
  const stats = parsed.hunks.length ? parsed : { additions, deletions }
  const label =
    file + (stats.additions != null && stats.deletions != null ? " +" + stats.additions + " -" + stats.deletions : "")
  if (!parsed.hunks.length) return [{ label, patch: patch || file }]
  return parsed.hunks.map((start, i) => ({
    label: label + " · " + parsed.lines[start]!.text,
    patch: parsed.lines
      .slice(i ? start : 0, parsed.hunks[i + 1])
      .map((l) => l.text)
      .join("\n"),
  }))
}
