import { Glob } from "../util/glob"

export namespace FileIgnore {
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
