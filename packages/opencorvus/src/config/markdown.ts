import { NamedError } from "@opencorvus-ai/util/error"
import { parse as parseMarkdown, postprocess, preprocess } from "micromark"
import { z } from "zod"
import { Filesystem } from "../util/filesystem"
import { parseFrontmatter, stringifyFrontmatter } from "../util/frontmatter"

export namespace ConfigMarkdown {
  // Dots inside names belong to the path. A trailing period is punctuation
  // unless the final path component is itself "." or "..".
  export const FILE_REGEX = /(?<![\w`])@((?:[^\s`,]*[\\/])?\.{1,2}(?=[\s`,]|$)|[^\s`,]*[^\s`,.])/g

  export function files(template: string) {
    const references = Array.from(template.matchAll(FILE_REGEX))
    if (!references.length) return references

    // Keep matches in the original template. Micromark skips a leading BOM
    // before it measures offsets, but preserves the width of line endings.
    const bom = template.charCodeAt(0) === 0xfeff ? 1 : 0
    const literals = postprocess(parseMarkdown().document().write(preprocess()(template, undefined, true)))
      .filter(([event, token]) => event === "enter" &&
        (token.type === "characterEscape" || token.type === "codeText" ||
          token.type === "codeFenced" || token.type === "codeIndented"))
    let cursor = 0
    return references.filter(match => {
      const offset = match.index - bom
      while (cursor < literals.length && literals[cursor]![1].end.offset <= offset) cursor++
      return cursor === literals.length || offset < literals[cursor]![1].start.offset
    })
  }

  export function parseText(template: string, source: string) {
    try {
      return parseFrontmatter(template)
    } catch (err) {
      throw new FrontmatterError(
        {
          path: source,
          message: `${source}: Failed to parse YAML frontmatter: ${err instanceof Error ? err.message : String(err)}`,
        },
        { cause: err },
      )
    }
  }

  export function stringify(content: string, data: object) {
    return stringifyFrontmatter(content, data)
  }

  export async function parse(filePath: string) {
    const template = await Filesystem.readText(filePath)
    return parseText(template, filePath)
  }

  export const FrontmatterError = NamedError.create(
    "ConfigFrontmatterError",
    z.object({
      path: z.string(),
      message: z.string(),
    }),
  )
}
