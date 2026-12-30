import path from "node:path"
import z from "zod"
import { File } from "./index"
import { assertAllowedFilePath } from "./paths"
import { assertLosslessEditableText } from "./read"
import { Ripgrep } from "./ripgrep"

const Match = z.strictObject({
  lineNumber: z.number().int().positive(),
  startByte: z.number().int().nonnegative(),
  endByte: z.number().int().nonnegative(),
  text: z.string(),
})

export const ReplaceRequest = z
  .object({
    scope: z.literal("matches"),
    pattern: z.string().min(1),
    replacement: z.string(),
    regex: z.boolean(),
    caseSensitive: z.boolean(),
    wholeWord: z.boolean().optional(),
    preserveCase: z.boolean().optional(),
    path: z.string().min(1).optional(),
    glob: z.string().optional(),
    targets: z
      .array(
        z
          .object({
            path: z.string().min(1),
            matches: z.array(Match).min(1),
            excludedLines: z.array(z.number().int().positive()),
          })
          .strict(),
      )
      .min(1)
      .max(500),
  })
  .strict()
  .meta({ ref: "FileReplaceRequest" })

const Change = Match.extend({
  replacement: z.string(),
})

export const ReplacePlan = z
  .object({
    scope: ReplaceRequest.shape.scope,
    files: z.array(
      z.object({
        path: z.string(),
        expectedRevision: File.ContentRevision,
        expectedEntryIdentity: File.Node.shape.entryIdentity,
        excludedLines: z.array(z.number()),
        changes: z.array(Change),
        replacementCount: z.number().int(),
        nextContent: z.string(),
      }),
    ),
    totalReplacements: z.number().int(),
  })
  .meta({ ref: "FileReplacePlan" })

function applyPreserveCase(matched: string, replacement: string): string {
  if (!matched || !replacement) return replacement
  const letters = matched.replace(/[^\p{Cased}]/gu, "")
  if (!letters) return replacement
  if (letters === letters.toUpperCase()) return replacement.toUpperCase()
  if (letters === letters.toLowerCase()) return replacement.toLowerCase()
  const [first, ...rest] = Array.from(letters)
  if (first === first!.toUpperCase() && rest.every((letter) => letter === letter.toLowerCase())) {
    return replacement.toLowerCase().replace(/\p{Cased}/u, (letter) => letter.toUpperCase())
  }
  return replacement
}

export async function resolveScopedSearchPath(rawPath: string | undefined): Promise<string | undefined> {
  if (rawPath === undefined) return undefined
  if (!rawPath.trim()) {
    throw new File.InvalidPathError({ path: rawPath, message: "Search folder path must not be blank" })
  }
  const entry = await File.stat(rawPath)
  // Project root resolves to empty relative path (`""`); represent it as unscoped.
  return entry.path || undefined
}

export async function planReplace(
  request: z.infer<typeof ReplaceRequest>,
  cwd: string,
  glob?: string[],
  signal?: AbortSignal,
): Promise<z.infer<typeof ReplacePlan>> {
  const canonicalTargetKey = (rawPath: string) => {
    const normalized = path.normalize(rawPath).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")
    return process.platform === "win32" ? normalized.toLowerCase() : normalized
  }
  assertLosslessEditableText(request.path ?? "replacement", request.replacement)
  const scopedPath = await resolveScopedSearchPath(request.path)
  const scopedKey = scopedPath ? canonicalTargetKey(scopedPath) : undefined
  const query = { ...request, cwd, path: scopedPath, glob, signal, fixedStrings: !request.regex }
  const plan: z.infer<typeof ReplacePlan> = { scope: request.scope, files: [], totalReplacements: 0 }
  const targets = new Map<string, (typeof request.targets)[number]>()
  for (const target of request.targets) {
    await assertAllowedFilePath({
      file: target.path,
      fullPath: path.join(cwd, target.path),
    })
    for (const match of target.matches) {
      if (match.endByte < match.startByte) {
        throw new File.InvalidPathError({
          path: target.path,
          message: `Replacement match endByte (${match.endByte}) must be >= startByte (${match.startByte})`,
        })
      }
    }
    const key = canonicalTargetKey(target.path)
    if (scopedKey && key !== scopedKey && !key.startsWith(`${scopedKey}/`)) {
      throw new File.InvalidPathError({
        path: target.path,
        message: `Replacement target ${target.path} is outside scoped path ${scopedPath}`,
      })
    }
    if (targets.has(key)) {
      throw new File.InvalidPathError({
        path: target.path,
        message: `Duplicate replacement target path: ${target.path}`,
      })
    }
    targets.set(key, target)
  }
  for await (const candidate of Ripgrep.hostCandidates(query)) {
    const key = canonicalTargetKey(candidate)
    const target = targets.get(key)
    if (!target) continue
    targets.delete(key)
    const file = target.path
    const entry = await File.stat(file)
    const loaded = await File.read(file, { includeDiff: false })
    if (entry.entryKind !== "file" || !loaded.revision || loaded.type !== "text" || loaded.encoding) {
      throw new File.InvalidPathError({ path: file, message: "Replacement requires an editable text file" })
    }
    if ((await File.stat(file)).entryIdentity !== entry.entryIdentity) {
      throw new File.WriteConflictError({ path: file, message: "Entry changed while reading replacement source" })
    }
    const excluded = new Set(target.excludedLines)
    const selected = new Set(target.matches.filter(match => !excluded.has(match.lineNumber))
      .map(({ lineNumber, startByte, endByte, text }) => JSON.stringify([lineNumber, startByte, endByte, text])))
    const changes: z.infer<typeof Change>[] = []
    const chunks: Buffer[] = []
    const bytes = Buffer.from(loaded.content)
    const isUtf8CharBoundary = (offset: number) =>
      offset === 0 || offset === bytes.length || (offset > 0 && offset < bytes.length && (bytes[offset]! & 0xc0) !== 0x80)
    const bom = loaded.content.startsWith("\uFEFF") ? 3 : 0
    let cursor = 0
    for await (const { data } of Ripgrep.expandHost(query, loaded.content, request.replacement)) {
      if (excluded.has(data.line_number)) continue
      for (const match of data.submatches) {
        const start = bom + data.absolute_offset + match.start
        const end = bom + data.absolute_offset + match.end
        const text = match.match.text
        if (!selected.delete(JSON.stringify([data.line_number, match.start, match.end, text]))) continue
        if (
          match.replacement === undefined ||
          start < cursor ||
          end > bytes.length ||
          !bytes.subarray(start, end).equals(Buffer.from(text))
        ) {
          throw new Error("Invalid ripgrep replacement or byte range")
        }
        if (!isUtf8CharBoundary(start) || !isUtf8CharBoundary(end)) {
          throw new File.InvalidPathError({
            path: file,
            message: "Replacement byte range splits a multi-byte UTF-8 character",
          })
        }
        const replacement = request.preserveCase ? applyPreserveCase(text, match.replacement) : match.replacement
        if (text === replacement) continue
        chunks.push(bytes.subarray(cursor, start), Buffer.from(replacement))
        cursor = end
        changes.push({ lineNumber: data.line_number, startByte: match.start, endByte: match.end, text, replacement })
      }
    }
    if (selected.size) {
      throw new File.WriteConflictError({ path: file, message: "Reviewed matches changed. Search again." })
    }
    if (changes.length) {
      chunks.push(bytes.subarray(cursor))
      let nextContent: string
      try {
        // Retain a leading UTF-8 BOM (EF BB BF) byte-for-byte, matching file/read.ts.
        nextContent = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
      } catch {
        throw new File.InvalidPathError({
          path: file,
          message: "Replacement produced invalid UTF-8 bytes",
        })
      }
      assertLosslessEditableText(file, nextContent)
      if (nextContent !== loaded.content) {
        plan.files.push({
          path: file,
          expectedRevision: loaded.revision,
          expectedEntryIdentity: entry.entryIdentity,
          changes,
          nextContent,
          replacementCount: changes.length,
          excludedLines: target.excludedLines,
        })
        plan.totalReplacements += changes.length
      }
    }
    if (!targets.size) break
  }
  signal?.throwIfAborted()
  for (const target of targets.values()) {
    throw new File.WriteConflictError({ path: target.path, message: "Reviewed search target is no longer available" })
  }
  return plan
}
