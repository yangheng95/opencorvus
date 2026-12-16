import { braceExpand, Minimatch } from "minimatch"
import { Glob } from "../util/glob"

export namespace FileIgnore {
  const MAX_INCLUDE_PATTERN_LENGTH = 4096
  const MAX_INCLUDE_EXPANSIONS = 256
  const MAX_INCLUDE_GLOBSTARS = 32

  /** Include patterns narrow the ignore-aware traversal. A positive --glob
   * would instead override both .gitignore and .ignore. */
  export function searchFilter(patterns: readonly string[]) {
    const rules = patterns.map(raw => {
      const exclude = raw.startsWith("!")
      const pattern = (exclude ? raw.slice(1) : raw).replaceAll("\\", "/")
      if (pattern.length > MAX_INCLUDE_PATTERN_LENGTH) {
        throw new Error(`include exceeds ${MAX_INCLUDE_PATTERN_LENGTH} characters`)
      }
      const expanded = braceExpand(pattern, { braceExpandMax: MAX_INCLUDE_EXPANSIONS + 1 })
      if (expanded.length > MAX_INCLUDE_EXPANSIONS) {
        throw new Error(`include expands to more than ${MAX_INCLUDE_EXPANSIONS} patterns`)
      }
      if (expanded.some(item => item.split("/").filter(segment => segment === "**").length > MAX_INCLUDE_GLOBSTARS)) {
        throw new Error(`include contains more than ${MAX_INCLUDE_GLOBSTARS} globstar path segments`)
      }
      const matcher = new Minimatch(pattern.replace(/^\//, ""), {
        dot: true, matchBase: !pattern.includes("/"), braceExpandMax: MAX_INCLUDE_EXPANSIONS,
        noext: true, nonegate: true, nocomment: true,
      })
      return { exclude, expanded, matcher }
    })
    const excludeOnly = rules.every(rule => rule.exclude)
    const native = rules.every(rule => !rule.exclude && rule.expanded.length > 0 &&
      rule.expanded.every(item => item.length > 0 && !item.includes("/") && !item.startsWith("!") && !item.includes(":")))
    return {
      typeArgs: native && rules.length
        ? [...rules.flatMap(rule => rule.expanded.flatMap(item => ["--type-add", `oc:${item}`])), "-t", "oc"]
        : undefined,
      match(file: string) {
        const normalized = file.replaceAll("\\", "/")
        const rule = rules.findLast(item => item.matcher.match(normalized))
        return rule ? !rule.exclude : excludeOnly
      },
    }
  }

  const FOLDERS = new Set([
    "node_modules",
    "bower_components",
    ".pnpm-store",
    "vendor",
    ".npm",
    "dist",
    "build",
    "out",
    ".next",
    "target",
    "bin",
    "obj",
    ".git",
    ".svn",
    ".hg",
    ".vscode",
    ".idea",
    ".turbo",
    ".output",
    "desktop",
    ".sst",
    ".cache",
    ".webkit-cache",
    "__pycache__",
    ".pytest_cache",
    "mypy_cache",
    ".history",
    ".gradle",
  ])

  const FILES = [
    "**/*.swp",
    "**/*.swo",

    "**/*.pyc",

    // OS
    "**/.DS_Store",
    "**/Thumbs.db",

    // Logs & temp
    "**/logs/**",
    "**/tmp/**",
    "**/temp/**",
    "**/*.log",

    // Coverage/test outputs
    "**/coverage/**",
    "**/.nyc_output/**",

    // OpenCorvus internal runtime state (excluded from ambient search unless explicitly targeted)
    "**/.opencorvus/.r/**",
    "**/.opencorvus-worktrees/**",
    "**/.opencorvus-meta.json",
  ]

  export const INTERNAL_RUNTIME_RIPGREP_GLOBS = [
    "!**/.opencorvus/.r/**",
    "!**/.opencorvus-worktrees/**",
    "!**/.opencorvus-meta.json",
  ] as const

  /**
   * Returns true when ambient file/content searches should hide OpenCorvus's
   * internal runtime directories. Explicitly targeting a path or glob inside
   * `.opencorvus/.r`, `.opencorvus-worktrees`, or `.opencorvus-meta.json`
   * opts out so task-directed inspection keeps working.
   */
  export function shouldExcludeInternalRuntimePaths(
    searchRoot: string,
    patterns?: readonly string[],
  ): boolean {
    const normalizedRoot = searchRoot.replace(/\\/g, "/")
    if (
      /(^|\/)\.opencorvus\/\.r(\/|$)/.test(normalizedRoot) ||
      /(^|\/)\.opencorvus-worktrees(\/|$)/.test(normalizedRoot) ||
      /(^|\/)\.opencorvus-meta\.json$/.test(normalizedRoot)
    ) {
      return false
    }
    if (patterns) {
      for (const raw of patterns) {
        const normalized = raw.replace(/\\/g, "/")
        if (
          normalized.includes(".opencorvus/.r") ||
          normalized.includes(".opencorvus-worktrees") ||
          normalized.includes(".opencorvus-meta.json")
        ) {
          return false
        }
      }
    }
    return true
  }

  export const PATTERNS = [...FILES, ...FOLDERS]

  export function match(
    filepath: string,
    opts?: {
      extra?: string[]
      whitelist?: string[]
    },
  ) {
    for (const pattern of opts?.whitelist || []) {
      if (Glob.match(pattern, filepath)) return false
    }

    const parts = filepath.split(/[/\\]/)
    for (let i = 0; i < parts.length; i++) {
      if (FOLDERS.has(parts[i])) return true
    }

    const extra = opts?.extra || []
    for (const pattern of [...FILES, ...extra]) {
      if (Glob.match(pattern, filepath)) return true
    }

    return false
  }
}
