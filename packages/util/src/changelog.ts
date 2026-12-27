import { createMarkdownParser, markdownListPreviewItems } from "./markdown-preview.js"

export const CHANGELOG_LOCALES = ["zh-CN", "en-US"] as const
export type ChangelogLocale = (typeof CHANGELOG_LOCALES)[number]

export type ChangelogEntry = {
  version: string
  displayVersion: string
  date: string
  notes: Record<ChangelogLocale, string>
}

export class ChangelogError extends Error {
  constructor(
    readonly code: "changelog_invalid" | "changelog_duplicate_version" | "release_notes_missing" | "release_notes_locale_missing",
    message: string,
  ) {
    super(message)
    this.name = "ChangelogError"
  }
}

function versionParts(value: string) {
  const match = value
    .replace(/^v/, "")
    .match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-?beta(?:\.(0|[1-9]\d*))?)?$/)
  if (!match) throw new ChangelogError("changelog_invalid", `Invalid changelog version: ${value}`)
  const beta = value.includes("beta")
  const version = `${match[1]}.${match[2]}.${match[3]}${beta ? `-beta${match[4] === undefined ? "" : `.${match[4]}`}` : ""}`
  return {
    version,
    order: [
      BigInt(match[1]!),
      BigInt(match[2]!),
      BigInt(match[3]!),
      beta ? 0n : 1n,
      match[4] === undefined ? -1n : BigInt(match[4]!),
    ],
  }
}

export function compareChangelogVersions(a: string, b: string) {
  const left = versionParts(a).order
  const right = versionParts(b).order
  for (let index = 0; index < left.length; index++) {
    if (left[index]! < right[index]!) return -1
    if (left[index]! > right[index]!) return 1
  }
  return 0
}

type CodeFence = { marker: string; length: number }

function updateCodeFence(
  fence: CodeFence | undefined,
  line: string,
): { fence: CodeFence | undefined; isBoundary: boolean } {
  const boundary = line.match(/^ {0,3}(`{3,}|~{3,})/)
  if (!boundary) return { fence, isBoundary: false }
  const marker = boundary[1]![0]!
  const length = boundary[1]!.length
  const rest = line.slice(boundary[0].length)
  if (!fence) {
    // CommonMark forbids backticks in the info string of a backtick code fence.
    if (marker === "`" && rest.includes("`")) return { fence, isBoundary: false }
    return { fence: { marker, length }, isBoundary: true }
  }
  if (fence.marker === marker && length >= fence.length && /^[ \t]*$/.test(rest)) {
    return { fence: undefined, isBoundary: true }
  }
  return { fence, isBoundary: false }
}

const releaseParser = createMarkdownParser()

type MarkdownBlockToken = {
  type: string
  text?: string
  tokens?: readonly MarkdownBlockToken[]
  items?: readonly MarkdownBlockToken[]
  header?: readonly MarkdownBlockToken[]
  rows?: readonly MarkdownBlockToken[][]
}

function hasVisibleChangelogContent(tokens: readonly MarkdownBlockToken[]): boolean {
  return tokens.some((token) => {
    if (["space", "hr", "heading", "def"].includes(token.type)) return false
    if (token.type === "table") {
      return [token.header ?? [], ...(token.rows ?? [])].some(hasVisibleChangelogContent)
    }
    if (token.items) return hasVisibleChangelogContent(token.items)
    if (token.tokens) return hasVisibleChangelogContent(token.tokens)
    const text = token.text ?? ""
    if (token.type === "code" || token.type === "codespan") return Boolean(text.trim())
    const visible = token.type === "html"
      ? text.replace(/<!--[\s\S]*?-->|<\/?[a-z][^>]*>/gi, "")
      : text
    return Boolean(visible.replace(/&(?:nbsp|#160|#x0*a0);/gi, " ").trim())
  })
}

function localizedNotes(body: string, version: string): Record<ChangelogLocale, string> {
  const sections = new Map<ChangelogLocale, string[]>()
  let current: string[] | undefined
  let fence: CodeFence | undefined
  for (const line of body.split("\n")) {
    const next = updateCodeFence(fence, line)
    fence = next.fence
    if (!next.isBoundary && !fence && line.startsWith("### ")) {
      const locale = line.slice(4).trim() as ChangelogLocale
      if (!CHANGELOG_LOCALES.includes(locale) || sections.has(locale))
        throw new ChangelogError("changelog_invalid", `Invalid or duplicate changelog language for ${version}: ${locale}`)
      current = []
      sections.set(locale, current)
      continue
    }
    if (current) current.push(line)
    else if (line.trim())
      throw new ChangelogError("changelog_invalid", `Changelog ${version} content requires an explicit language section`)
  }
  const notes = {} as Record<ChangelogLocale, string>
  for (const locale of CHANGELOG_LOCALES) {
    const lines = sections.get(locale)
    if (!lines)
      throw new ChangelogError("release_notes_locale_missing", `Written ${locale} release notes are required for ${version}`)
    const text = lines.join("\n").trim()
    const tokens = releaseParser.lexer(text) as unknown as readonly MarkdownBlockToken[]
    if (!text || !hasVisibleChangelogContent(tokens))
      throw new ChangelogError("changelog_invalid", `Changelog ${version} requires written ${locale} change entries`)
    notes[locale] = text
  }
  return notes
}

export function parseChangelog(markdown: string): ChangelogEntry[] {
  const sections: string[] = []
  let section: string[] | undefined
  let fence: CodeFence | undefined
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const next = updateCodeFence(fence, line)
    fence = next.fence
    if (next.isBoundary) {
      section?.push(line)
      continue
    }
    if (!fence && line.startsWith("## ")) {
      if (section) sections.push(section.join("\n"))
      section = [line.slice(3)]
    } else section?.push(line)
  }
  if (section) sections.push(section.join("\n"))
  const seen = new Set<string>()
  const entries = sections.flatMap((section) => {
    const [heading, ...lines] = section.split("\n")
    if (heading?.trim() === "未发布") return []
    const match = heading?.match(/^(\S+) - (\d{4}-\d{2}-\d{2})\s*$/)
    if (!match) throw new ChangelogError("changelog_invalid", `Invalid dated changelog heading: ${heading}`)
    const version = versionParts(match[1]!).version
    if (seen.has(version))
      throw new ChangelogError("changelog_duplicate_version", `Duplicate changelog version: ${version}`)
    seen.add(version)
    const date = match[2]!
    const parsed = new Date(`${date}T00:00:00Z`)
    if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== date) {
      throw new ChangelogError("changelog_invalid", `Invalid changelog date: ${date}`)
    }
    return [{ version, displayVersion: match[1]!, date, notes: localizedNotes(lines.join("\n"), version) }]
  })
  return entries.sort((a, b) => compareChangelogVersions(b.version, a.version))
}

export function requireReleaseNotes(entries: readonly ChangelogEntry[], version: string): ChangelogEntry {
  const normalized = versionParts(version).version
  const entry = entries.find((candidate) => candidate.version === normalized)
  if (!entry) throw new ChangelogError("release_notes_missing", `Written release notes are required for ${normalized}`)
  return entry
}

/** Project the language body beneath a standalone version heading, preserving
 * literal code examples. The source and bilingual publication keep their full hierarchy. */
export function standaloneReleaseNotes(entry: ChangelogEntry, locale: ChangelogLocale): string {
  let fence: CodeFence | undefined
  return entry.notes[locale].split("\n").map((line) => {
    const next = updateCodeFence(fence, line)
    fence = next.fence
    if (!next.isBoundary && !fence && /^#{4,6} /.test(line)) return line.slice(1)
    return line
  }).join("\n")
}

export function renderReleaseNotes(entry: ChangelogEntry): string {
  return `## ${entry.displayVersion} - ${entry.date}\n\n### 简体中文\n\n${entry.notes["zh-CN"]}\n\n[完整版本历史](https://opencorvus.com/zh-cn/changelog/${entry.version}/)\n\n### English\n\n${entry.notes["en-US"]}\n\n[Version history](https://opencorvus.com/changelog/${entry.version}/)`
}

const upgradeHeading = /^(?:before\s+(?:upgrading|you\s+upgrade)|upgrade\s+(?:notes?|guidance|instructions?)|(?:升级|更新)前(?:请读|必读|须知|请阅读|注意事项)?|升级说明|升级提示|更新说明)$/iu

/** Only change lists contribute to the preview. Respect nested headings and literal examples. */
export function releasePreviewNotes(markdown: string) {
  let guidanceDepth: number | undefined
  const changes: string[] = []
  for (const token of releaseParser.lexer(markdown)) {
    if (token.type === "heading") {
      if (guidanceDepth !== undefined && token.depth > guidanceDepth) continue
      guidanceDepth = upgradeHeading.test(token.text.trim()) ? token.depth : undefined
    } else if (token.type === "list" && guidanceDepth === undefined) {
      changes.push(token.raw)
    }
  }
  return markdownListPreviewItems(changes.join("\n\n"))
}
