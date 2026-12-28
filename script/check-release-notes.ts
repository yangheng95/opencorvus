#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import {
  parseChangelog,
  renderReleaseNotes,
  requireReleaseNotes,
  standaloneReleaseNotes,
  type ChangelogEntry,
  type ChangelogLocale,
} from "../packages/util/src/changelog"

const root = new URL("../", import.meta.url)

export function releaseNotesFor(version: string) {
  return requireReleaseNotes(parseChangelog(readFileSync(new URL("CHANGELOG.md", root), "utf8")), version)
}

// The deploy job has Bun but deliberately does not install website dependencies.
// Compare the full localized text independently of Astro's heading IDs and typography.
async function publicationText(html: string, selector: string) {
  let text = ""
  await new HTMLRewriter()
    .on(selector, {
      text(chunk) {
        text += chunk.text
      },
    })
    .transform(new Response(html))
    .text()
  return text
    .replace(/&(?:amp|#38|#x26);/gi, "&")
    .replace(/&(?:quot|#34|#x22);|[“”]/gi, '"')
    .replace(/&(?:apos|#39|#x27);|[‘’]/gi, "'")
    .replace(/&(?:lt|#60|#x3c);/gi, "<")
    .replace(/&(?:gt|#62|#x3e);/gi, ">")
    .replace(/…/g, "...")
    .replace(/—/g, "---")
    .replace(/–/g, "--")
    .replace(/\s+/g, "")
}

export async function verifyPublication(entry: ChangelogEntry, locale: ChangelogLocale, page: string) {
  const article = 'article[id="v' + entry.version + '"]'
  const date = await publicationText(page, article + ' time[datetime="' + entry.date + '"]')
  const body = await publicationText(page, article + ' .release-copy[lang="' + locale + '"]')
  const expected = await publicationText(
    "<article>" + Bun.markdown.html(standaloneReleaseNotes(entry, locale)) + "</article>",
    "article",
  )
  if (!date || !body || body !== expected)
    throw new Error(
      "Published " +
        locale +
        " release notes disagree with CHANGELOG.md for " +
        entry.version +
        " (" +
        entry.date +
        ")",
    )
}

if (import.meta.main) {
  const version =
    process.argv[2] ?? JSON.parse(readFileSync(new URL("packages/opencorvus/package.json", root), "utf8")).version
  const entry = releaseNotesFor(version)
  const [, , , mode, file] = process.argv
  if (mode === "--out" && file) {
    writeFileSync(file, renderReleaseNotes(entry) + "\n")
  } else if (mode === "--verify-pages" && file) {
    for (const locale of ["en-US", "zh-CN"] as const) {
      await verifyPublication(entry, locale, readFileSync(join(file, locale + ".html"), "utf8"))
    }
  } else if (mode) throw new Error("Expected --out <notes-file> or --verify-pages <directory>")
  console.log("Verified release notes for " + entry.version + " (" + entry.date + ")")
}
