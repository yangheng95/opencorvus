import type * as fs from "fs/promises"
import { decodeUtf8Text } from "@opencorvus-ai/util/text-decoding"
import { assertTextBytesNotBinary } from "@/tool/text-file"
import { FileWriteConflictError } from "../file/content-revision"

export namespace Patch {
  export type Hunk =
    | { type: "add"; path: string; contents: string }
    | { type: "delete"; path: string }
    | { type: "update"; path: string; move_path?: string; chunks: UpdateFileChunk[] }

  export interface UpdateFileChunk {
    old_lines: string[]
    new_lines: string[]
    change_context?: string
    is_end_of_file?: boolean
    /** Index in old_lines for each unchanged context row in new_lines. */
    contextRows?: Map<number, number>
    /** Index in old_lines for each paired replacement row (`-` run paired with following `+` run) in new_lines. */
    pairedRows?: Map<number, number>
  }

  export function parsePatch(patchText: string): { hunks: Hunk[] } {
    const lines = patchText.replace(/\r\n/g, "\n").split("\n")
    let i = 0
    let end = lines.length - 1
    while (i < end && !lines[i]!.trim()) i++
    while (end > i && !lines[end]!.trim()) end--
    const heredoc = lines[i]!.trim().match(/^(?:cat\s+)?<<['"]?(\w+)['"]?$/)
    if (heredoc && lines[end]!.trim() === heredoc[1]) {
      i++
      end--
    }
    const hunks: Hunk[] = []
    let file = "<patch>"
    function invalid(index: number, reason: string): never {
      throw new Error(`Invalid patch format at line ${index + 1} (${file}): ${reason}: ${lines[index] ?? ""}`)
    }
    if (lines[i]?.trim() !== "*** Begin Patch") invalid(i, "expected *** Begin Patch")
    if (lines[end]?.trim() !== "*** End Patch") invalid(end, "expected *** End Patch")
    i++
    while (i < end) {
      const header = i
      const match = lines[i]!.match(/^\*\*\* (Add|Delete|Update) File:(?: )?(.+)$/)
      const rawPath = match ? match[2]!.replace(/\r$/, "") : ""
      if (!match || !rawPath.trim()) return invalid(i, "unknown section or missing path")
      file = rawPath
      i++
      if (match[1] === "Delete") {
        hunks.push({ type: "delete", path: file })
        continue
      }
      if (match[1] === "Add") {
        const added: string[] = []
        while (i < end && !lines[i]!.startsWith("***")) {
          if (!lines[i]!.startsWith("+")) invalid(i, "expected + line")
          added.push(lines[i++]!.slice(1))
        }
        hunks.push({ type: "add", path: file, contents: added.length === 0 ? "" : `${added.join("\n")}\n` })
        continue
      }
      let move_path: string | undefined
      if (lines[i]!.startsWith("*** Move to:")) {
        move_path = lines[i++]!.slice("*** Move to:".length).replace(/^ /, "").replace(/\r$/, "")
        if (!move_path.trim()) invalid(i - 1, "missing move target")
      }
      const chunks: UpdateFileChunk[] = []
      while (i < end && !lines[i]!.startsWith("***")) {
        if (!/^@@(?:\s|$)/.test(lines[i]!)) invalid(i, "expected @@")
        const start = i
        const rawContext = lines[i++]!.slice(2)
        const strippedContext =
          rawContext.startsWith(" ") || rawContext.startsWith("\t") ? rawContext.slice(1) : rawContext
        const chunk: UpdateFileChunk = {
          change_context: strippedContext.trim() ? strippedContext : undefined,
          old_lines: [],
          new_lines: [],
        }
        let removedStart = -1
        let removedCount = 0
        let addedOffsetInPair = 0
        while (i < end && !lines[i]!.startsWith("***") && !lines[i]!.startsWith("@@")) {
          const line = lines[i]!
          if (!/^[ +\-]/.test(line)) invalid(i, "expected context, + or - line")
          if (line[0] === " ") {
            removedStart = -1
            removedCount = 0
            addedOffsetInPair = 0
            chunk.contextRows ??= new Map()
            chunk.contextRows.set(chunk.new_lines.length, chunk.old_lines.length)
          } else if (line[0] === "-") {
            if (addedOffsetInPair > 0 || removedStart === -1) {
              removedStart = chunk.old_lines.length
              removedCount = 0
              addedOffsetInPair = 0
            }
            removedCount += 1
          } else if (line[0] === "+") {
            if (removedStart !== -1 && addedOffsetInPair < removedCount) {
              chunk.pairedRows ??= new Map()
              chunk.pairedRows.set(chunk.new_lines.length, removedStart + addedOffsetInPair)
            }
            addedOffsetInPair += 1
          }
          if (line[0] !== "+") chunk.old_lines.push(line.slice(1))
          if (line[0] !== "-") chunk.new_lines.push(line.slice(1))
          i++
        }
        if (!chunk.old_lines.length && !chunk.new_lines.length) invalid(start, "empty @@ block")
        if (lines[i]?.trim() === "*** End of File") {
          chunk.is_end_of_file = true
          i++
        }
        chunks.push(chunk)
      }
      if (!move_path && !chunks.length) invalid(header, "update requires @@")
      hunks.push({ type: "update", path: file, move_path, chunks })
    }
    return { hunks }
  }

  export async function assertNewFileTargetDoesNotExist(
    filePath: string,
    operation: "Add File" | "Move to",
    files: Pick<typeof fs, "lstat">,
  ) {
    await files.lstat(filePath).then(
      () => {
        throw Object.assign(
          new Error(`apply_patch verification failed: ${operation} target already exists: ${filePath}`),
          {
            code: "EEXIST",
          },
        )
      },
      (error: NodeJS.ErrnoException) => {
        if (error?.code === "ENOENT") return
        throw error
      },
    )
  }

  export async function assertFileContentsUnchanged(
    filePath: string,
    expected: Uint8Array,
    files: Pick<typeof fs, "readFile">,
  ) {
    const conflict = () =>
      new FileWriteConflictError({
        path: filePath,
        message: `File ${filePath} changed after patch validation. Read the current files before retrying.`,
      })
    const current = await files.readFile(filePath).catch((error: NodeJS.ErrnoException) => {
      if (error?.code === "ENOENT") throw conflict()
      throw error
    })
    if (!current.equals(expected)) throw conflict()
  }

  export function decodePatchSourceBytes(bytes: Uint8Array, filePath?: string): string {
    assertTextBytesNotBinary(bytes, filePath)
    return decodeUtf8Text(bytes)
  }

  function nearestLineEnding(endings: readonly string[], start: number): string {
    if (start < endings.length && endings[start]) return endings[start]!
    for (let i = Math.min(start - 1, endings.length - 1); i >= 0; i--) {
      if (endings[i]) return endings[i]!
    }
    for (let i = Math.max(start + 1, 0); i < endings.length; i++) {
      if (endings[i]) return endings[i]!
    }
    return "\n"
  }

  export function deriveNewContentsFromContent(
    filePath: string,
    originalContent: string,
    chunks: UpdateFileChunk[],
  ): string {
    const hasBom = originalContent.startsWith("\uFEFF")
    const logicalContent = hasBom ? originalContent.slice(1) : originalContent
    const rows = logicalContent.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/g) ?? []
    const lines = rows.map((row) => row.replace(/(?:\r\n|\r|\n)$/, ""))
    const endings = rows.map((row, i) => row.slice(lines[i]!.length))
    const hadTrailingNewline = rows.length === 0 ? true : Boolean(endings.at(-1))
    const replacements = computeReplacements(lines, filePath, chunks)
    const output: Array<{ text: string; ending: string }> = []
    let cursor = 0
    for (const [start, count, added, context, paired] of replacements) {
      while (cursor < start) {
        output.push({ text: lines[cursor]!, ending: endings[cursor]! })
        cursor++
      }
      const local = nearestLineEnding(endings, start)
      const tail = output.at(-1)
      if (added.length && tail && !tail.ending) tail.ending = local
      for (const [index, line] of added.entries()) {
        const original = context?.get(index)
        if (original !== undefined && original < count) {
          const sourceIndex = start + original
          const originalEnding = endings[sourceIndex]!
          output.push({
            text: lines[sourceIndex]!,
            ending: originalEnding || (index + 1 < added.length ? local : ""),
          })
          continue
        }
        const pairedOriginal = paired?.get(index)
        const source = pairedOriginal !== undefined ? start + pairedOriginal : undefined
        const ending = (source !== undefined && source < start + count && endings[source]) || local
        output.push({ text: line, ending })
      }
      cursor = start + count
    }
    while (cursor < rows.length) {
      const tail = output.at(-1)
      if (tail && !tail.ending) tail.ending = nearestLineEnding(endings, cursor)
      output.push({ text: lines[cursor]!, ending: endings[cursor]! })
      cursor++
    }
    if (!hadTrailingNewline && output.length > 0) {
      output[output.length - 1]!.ending = ""
    }
    const reconstructed = output.map((row) => row.text + row.ending).join("")
    return hasBom && !reconstructed.startsWith("\uFEFF") ? `\uFEFF${reconstructed}` : reconstructed
  }

  function computeReplacements(
    originalLines: string[],
    filePath: string,
    chunks: UpdateFileChunk[],
  ): Array<[number, number, string[], Map<number, number>?, Map<number, number>?]> {
    const replacements: Array<[number, number, string[], Map<number, number>?, Map<number, number>?]> = []
    let lineIndex = 0

    for (const chunk of chunks) {
      if (chunk.change_context && chunk.old_lines.length === 0) {
        const anchorAtEOF = Boolean(chunk.is_end_of_file)
        const contextIdx = seekSequence(originalLines, [chunk.change_context], lineIndex, anchorAtEOF)
        if (contextIdx === -1) {
          throw new Error(
            anchorAtEOF
              ? `Failed to find context '${chunk.change_context}' at end of file in ${filePath}`
              : `Failed to find context '${chunk.change_context}' in ${filePath}`,
          )
        }
        lineIndex = contextIdx + 1
      }

      if (chunk.old_lines.length === 0) {
        const insertionIdx = chunk.change_context ? lineIndex : originalLines.length
        if (chunk.is_end_of_file && insertionIdx !== originalLines.length) {
          throw new Error(`End-of-file insertion anchor does not match end of file in ${filePath}`)
        }
        replacements.push([insertionIdx, 0, chunk.new_lines])
        continue
      }

      const pattern = chunk.old_lines
      const newSlice = chunk.new_lines
      let found = -1

      if (chunk.change_context) {
        const anchorPattern = [chunk.change_context]
        const anchorTiers = new Map<number, number>()
        let bestAnchorTier = Infinity
        for (let tier = 0; tier < COMPARATORS.length; tier++) {
          const matches = findAllMatches(originalLines, anchorPattern, lineIndex, COMPARATORS[tier]!, false)
          if (matches.length > 0 && tier < bestAnchorTier) bestAnchorTier = tier
          for (const idx of matches) {
            if (!anchorTiers.has(idx)) anchorTiers.set(idx, tier)
          }
        }
        if (anchorTiers.size === 0) {
          throw new Error(`Failed to find context '${chunk.change_context}' in ${filePath}`)
        }
        const hasLeadingIndent = /^[ \t]/.test(chunk.change_context)
        let best:
          | { anchorTier: number; bodyTier: number; anchorIdx: number; bodyIdx: number }
          | undefined
        for (const [anchorIdx, anchorTier] of anchorTiers) {
          const bodyMatch = seekSequenceWithTier(originalLines, pattern, anchorIdx + 1, chunk.is_end_of_file)
          if (!bodyMatch) continue
          if (hasLeadingIndent && bestAnchorTier <= 1 && anchorTier >= 2 && bodyMatch.tier >= 2) continue
          const candidate = {
            anchorTier,
            bodyTier: bodyMatch.tier,
            anchorIdx,
            bodyIdx: bodyMatch.index,
          }
          if (!best || compareAnchorCandidate(candidate, best) < 0) best = candidate
        }
        if (best) found = best.bodyIdx
      } else {
        found = seekSequence(originalLines, pattern, lineIndex, chunk.is_end_of_file)
      }

      if (found !== -1) {
        replacements.push([found, pattern.length, newSlice, chunk.contextRows, chunk.pairedRows])
        lineIndex = found + pattern.length
      } else {
        throw new Error(`Failed to find expected lines in ${filePath}:\n${chunk.old_lines.join("\n")}`)
      }
    }

    replacements.sort((a, b) => a[0] - b[0])
    return replacements
  }

  function normalizeUnicode(str: string): string {
    return str
      .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
      .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015]/g, "-")
      .replace(/\u2026/g, "...")
      .replace(/\u00A0/g, " ")
  }

  type Comparator = (a: string, b: string) => boolean

  const COMPARATORS: readonly Comparator[] = [
    (a, b) => a === b,
    (a, b) => a.trimEnd() === b.trimEnd(),
    (a, b) => a.trim() === b.trim(),
    (a, b) => normalizeUnicode(a.trim()) === normalizeUnicode(b.trim()),
  ]

  function compareAnchorCandidate(
    a: { anchorTier: number; bodyTier: number; anchorIdx: number; bodyIdx: number },
    b: { anchorTier: number; bodyTier: number; anchorIdx: number; bodyIdx: number },
  ): number {
    return (
      Math.max(a.anchorTier, a.bodyTier) - Math.max(b.anchorTier, b.bodyTier) ||
      a.anchorTier + a.bodyTier - (b.anchorTier + b.bodyTier) ||
      a.bodyTier - b.bodyTier ||
      a.anchorTier - b.anchorTier ||
      a.bodyIdx - b.bodyIdx ||
      a.anchorIdx - b.anchorIdx
    )
  }

  function findAllMatches(
    lines: string[],
    pattern: string[],
    startIndex: number,
    compare: Comparator,
    eof: boolean,
  ): number[] {
    if (pattern.length === 0) return []
    if (eof) {
      const fromEnd = lines.length - pattern.length
      if (fromEnd < startIndex) return []
      for (let j = 0; j < pattern.length; j++) {
        if (!compare(lines[fromEnd + j]!, pattern[j]!)) return []
      }
      return [fromEnd]
    }
    const matches: number[] = []
    for (let i = startIndex; i <= lines.length - pattern.length; i++) {
      let matched = true
      for (let j = 0; j < pattern.length; j++) {
        if (!compare(lines[i + j]!, pattern[j]!)) {
          matched = false
          break
        }
      }
      if (matched) matches.push(i)
    }
    return matches
  }

  function tryMatch(lines: string[], pattern: string[], startIndex: number, compare: Comparator, eof: boolean): number {
    if (eof) {
      const fromEnd = lines.length - pattern.length
      if (fromEnd < startIndex) return -1
      for (let j = 0; j < pattern.length; j++) {
        if (!compare(lines[fromEnd + j]!, pattern[j]!)) return -1
      }
      return fromEnd
    }

    for (let i = startIndex; i <= lines.length - pattern.length; i++) {
      let matches = true
      for (let j = 0; j < pattern.length; j++) {
        if (!compare(lines[i + j]!, pattern[j]!)) {
          matches = false
          break
        }
      }
      if (matches) return i
    }

    return -1
  }

  function seekSequenceWithTier(
    lines: string[],
    pattern: string[],
    startIndex: number,
    eof = false,
  ): { index: number; tier: number } | undefined {
    if (pattern.length === 0) return undefined
    for (let tier = 0; tier < COMPARATORS.length; tier++) {
      const index = tryMatch(lines, pattern, startIndex, COMPARATORS[tier]!, eof)
      if (index !== -1) return { index, tier }
    }
    return undefined
  }

  function seekSequence(lines: string[], pattern: string[], startIndex: number, eof = false): number {
    return seekSequenceWithTier(lines, pattern, startIndex, eof)?.index ?? -1
  }
}
