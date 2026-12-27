import path from "path"
import z from "zod"
import { type ParseError as JsoncParseError, parse as parseJsonc, printParseErrorCode } from "jsonc-parser"
import { NamedError } from "@opencorvus-ai/util/error"
import { Filesystem } from "@/util/filesystem"
import { Flag } from "@/flag/flag"
import { Global } from "@/global"

export namespace ConfigPaths {
  export const CANONICAL_FILE_NAME = "opencorvus.jsonc"

  export const NonCanonicalConfigFileError = NamedError.create(
    "NonCanonicalConfigFileError",
    z.object({
      canonical: z.string(),
      conflicts: z.array(z.string()).min(1),
      message: z.string(),
    }),
  )

  function rejectNonCanonical(canonical: string, conflicts: string[]): never {
    throw new NonCanonicalConfigFileError({
      canonical,
      conflicts,
      message:
        `OpenCorvus configuration has one canonical file: ${canonical}. ` +
        `Remove the non-canonical configuration source${conflicts.length === 1 ? "" : "s"}: ${conflicts.join(", ")}`,
    })
  }

  export async function assertCanonicalDirectory(dir: string, additionalNonCanonicalNames: string[] = []) {
    const canonical = path.join(dir, CANONICAL_FILE_NAME)
    const conflicts: string[] = []
    for (const name of ["opencorvus.json", ...additionalNonCanonicalNames]) {
      const candidate = path.join(dir, name)
      if (await Filesystem.exists(candidate)) conflicts.push(candidate)
    }
    if (conflicts.length > 0) rejectNonCanonical(canonical, conflicts)
    return canonical
  }

  export function projectFile(directory: string) {
    return path.join(directory, ".opencorvus", CANONICAL_FILE_NAME)
  }

  export async function assertCanonicalProject(directory: string, worktree: string) {
    const canonical = projectFile(directory)
    const [rootJson, rootJsonc, directoryJson, directoryJsonc] = await Promise.all([
      Filesystem.findUp("opencorvus.json", directory, worktree),
      Filesystem.findUp(CANONICAL_FILE_NAME, directory, worktree),
      Filesystem.findUp(path.join(".opencorvus", "opencorvus.json"), directory, worktree),
      Filesystem.findUp(path.join(".opencorvus", CANONICAL_FILE_NAME), directory, worktree),
    ])
    const resolvedCanonical = Filesystem.normalizeForCompare(Filesystem.resolve(canonical))
    const conflicts = [...rootJson, ...rootJsonc, ...directoryJson, ...directoryJsonc].filter(
      (candidate) => Filesystem.normalizeForCompare(Filesystem.resolve(candidate)) !== resolvedCanonical,
    )
    if (conflicts.length > 0) rejectNonCanonical(canonical, conflicts)
    await assertCanonicalDirectory(path.dirname(canonical))
    return canonical
  }

  export function discovery() {
    return { project: !Flag.OPENCORVUS_DISABLE_PROJECT_CONFIG, extra: Flag.OPENCORVUS_CONFIG_DIR }
  }

  export async function directories(directory: string, worktree: string, sources: ReturnType<typeof discovery>) {
    const projectDirectories = sources.project
      ? await Array.fromAsync(
          Filesystem.up({
            targets: [".opencorvus"],
            start: directory,
            stop: worktree,
          }),
        )
      : []

    return [Global.Path.config, ...projectDirectories.toReversed(), ...(sources.extra ? [sources.extra] : [])]
  }

  export const JsonError = NamedError.create(
    "ConfigJsonError",
    z.object({
      path: z.string(),
      message: z.string().optional(),
    }),
  )

  export const ReadError = NamedError.create(
    "ConfigReadError",
    z.object({
      path: z.string(),
      message: z.string().optional(),
    }),
  )

  /** Parser diagnostics retain codes and positions without promoting configuration values. */
  export function jsonErrorMessage(text: string, errors: JsoncParseError[]): string {
    return errors
      .map((error) => {
        const lines = text.substring(0, error.offset).split(/\r\n|\r|\n/)
        const line = lines.length
        const column = lines[lines.length - 1].length + 1
        return `${printParseErrorCode(error.error)} at line ${line}, column ${column}`
      })
      .join("\n")
  }

  export const InvalidError = NamedError.create(
    "ConfigInvalidError",
    z.object({
      path: z.string(),
      issues: z.custom<z.core.$ZodIssue[]>().optional(),
      message: z.string().optional(),
    }),
  )

  /** Read a config file, returning undefined for missing files and throwing ReadError for storage I/O failures. */
  export async function readFile(filepath: string) {
    return Filesystem.readText(filepath).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return undefined
      throw new ReadError({ path: filepath, message: err.message }, { cause: err })
    })
  }

  export type ParseSource = string | { source: string; dir: string; bindings?: ReadonlyMap<string, string> }

  export function source(input: ParseSource) {
    return typeof input === "string" ? input : input.source
  }

  function dir(input: ParseSource) {
    return typeof input === "string" ? path.dirname(input) : input.dir
  }

  /** Apply {env:VAR} and {file:path} substitutions to config text. */
  export async function substitute(text: string, input: ParseSource, missing: "error" | "empty" = "error") {
    // audit-2026-04-29 W2-V23 — pre-fix the `{env:VAR}` branch
    // ignored the `missing` parameter completely: an UNSET env var
    // ALWAYS substituted to "" regardless of whether the caller
    // asked for "error" mode. A config that referenced
    // `{env:DATABASE_URL}` for a required field silently bound to
    // empty string, slipped past zod's `.url()` validator (zod
    // sees ""), and the sidecar tried to connect to a blank DSN.
    //
    // Distinguish UNSET from EXPLICITLY-EMPTY: setting an env var
    // to "" is the operator saying "deliberately empty", which
    // we honour. UNSET in "error" mode throws naming the variable.
    const sourceLabel = source(input)
    let referenced = false
    text = text.replace(/\{env:([^}]+)\}/g, (_, varName: string) => {
      referenced = true
      const value = (typeof input === "string" ? undefined : input.bindings?.get(varName)) ?? process.env[varName]
      if (value !== undefined) return value
      if (missing === "error") {
        throw new InvalidError({
          path: sourceLabel,
          message: `bad env reference: "{env:${varName}}" is unset`,
        })
      }
      return ""
    })

    const fileMatches = Array.from(text.matchAll(/\{file:[^}]+\}/g))
    if (!fileMatches.length) return { text, referenced }

    const configDir = dir(input)
    const configSource = source(input)
    let out = ""
    let cursor = 0

    for (const match of fileMatches) {
      const token = match[0]
      const index = match.index!
      out += text.slice(cursor, index)

      const lineStart = text.lastIndexOf("\n", index - 1) + 1
      const prefix = text.slice(lineStart, index).trimStart()
      if (prefix.startsWith("//")) {
        out += token
        cursor = index + token.length
        continue
      }

      referenced = true
      const rawFilePath = token.replace(/^\{file:/, "").replace(/\}$/, "")
      const filePath = Filesystem.windowsPath(Filesystem.expandHomePrefix(rawFilePath, Global.Path.home))

      const resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(configDir, filePath)
      const fileContent = (
        await Filesystem.readText(resolvedPath).catch((error: NodeJS.ErrnoException) => {
          if (missing === "empty") return ""

          const errMsg = `bad file reference: "${token}"`
          if (error.code === "ENOENT") {
            throw new InvalidError(
              {
                path: configSource,
                message: errMsg + ` ${resolvedPath} does not exist`,
              },
              { cause: error },
            )
          }
          throw new InvalidError({ path: configSource, message: errMsg }, { cause: error })
        })
      ).trim()

      out += JSON.stringify(fileContent).slice(1, -1)
      cursor = index + token.length
    }

    out += text.slice(cursor)
    return { text: out, referenced }
  }

  /** Substitute and parse JSONC text, throwing JsonError on syntax errors. */
  export async function parseText(text: string, input: ParseSource, missing: "error" | "empty" = "error") {
    return parseExpanded((await substitute(text, input, missing)).text, source(input))
  }

  export function parseExpanded(text: string, configSource: string) {
    const errors: JsoncParseError[] = []
    const data = parseJsonc(text, errors, { allowTrailingComma: true })
    if (errors.length) {
      throw new JsonError({
        path: configSource,
        message: jsonErrorMessage(text, errors),
      })
    }

    return data
  }
}
