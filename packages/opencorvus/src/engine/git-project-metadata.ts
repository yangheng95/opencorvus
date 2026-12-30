import { currentProjectDirectory } from "@/project/instance-context"
import { localGitDirectory } from "@/project/project-identity"
import { ProjectRuntimePaths } from "@/project/runtime-paths"
import { Filesystem } from "@/util/filesystem"
import fs from "node:fs/promises"
import path from "node:path"

// OpenCorvus owns exactly one project ignore rule, derived from the canonical
// runtime root. Static `.opencorvus/` project inputs remain versionable.
const OPENCORVUS_GITIGNORE_RULE = `${ProjectRuntimePaths.relativeRuntimeRoot()}/`

// Known Office deliverables and PDF exports must never inherit machine-global
// text/EOL conversion. A small, NUL-free PDF is otherwise classified as text
// under core.autocrlf=true and checkout corrupts its xref offsets while Git's
// filtered status still reports the worktree clean.
const OPENCORVUS_GITATTRIBUTES_RULES = [
  "*.pdf binary",
  "*.doc binary",
  "*.docx binary",
  "*.docm binary",
  "*.xls binary",
  "*.xlsx binary",
  "*.xlsm binary",
  "*.xlsb binary",
  "*.ppt binary",
  "*.pptx binary",
  "*.pptm binary",
] as const

type ProjectMetadataFileSnapshot =
  | { path: string; name: string; existed: true; bytes: Buffer }
  | { path: string; name: string; existed: false }

async function resolveGitInfoDirectory(root: string): Promise<string | undefined> {
  let current = Filesystem.resolve(root)
  for (;;) {
    let gitDir: string | undefined
    try {
      gitDir = await localGitDirectory(current)
    } catch {
      return undefined
    }
    if (gitDir) {
      const head = await fs.stat(path.join(gitDir, "HEAD")).catch(() => undefined)
      if (!head?.isFile()) return undefined
      const commonRaw = await fs
        .readFile(path.join(gitDir, "commondir"), "utf8")
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined
          throw error
        })
      let commonDir = gitDir
      const trimmed = commonRaw?.trim()
      if (trimmed) {
        const normalized = Filesystem.windowsPath(trimmed)
        commonDir = Filesystem.resolve(path.isAbsolute(normalized) ? normalized : path.join(gitDir, normalized))
        const commonStat = await fs.stat(commonDir).catch(() => undefined)
        if (!commonStat?.isDirectory()) return undefined
      }
      return path.join(commonDir, "info")
    }
    const parent = path.dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

async function captureProjectMetadataFile(filePath: string, name: string): Promise<ProjectMetadataFileSnapshot> {
  return fs.readFile(filePath).then(
    (bytes) => ({ path: filePath, name, existed: true as const, bytes }),
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return { path: filePath, name, existed: false as const }
      throw error
    },
  )
}

export async function captureProjectMetadataRollback(root: string): Promise<() => Promise<string[]>> {
  const infoDir = await resolveGitInfoDirectory(root)
  if (!infoDir) return async () => []
  const snapshots = await Promise.all([
    captureProjectMetadataFile(path.join(infoDir, "exclude"), ".git/info/exclude"),
    captureProjectMetadataFile(path.join(infoDir, "attributes"), ".git/info/attributes"),
  ])
  return async () => {
    const errors: string[] = []
    for (const snapshot of snapshots) {
      try {
        if (snapshot.existed) {
          await fs.mkdir(path.dirname(snapshot.path), { recursive: true })
          await fs.writeFile(snapshot.path, snapshot.bytes)
        } else {
          await fs.rm(snapshot.path, { force: true })
        }
      } catch (error) {
        errors.push(`restore maintenance ${snapshot.name} failed: ${String(error)}`)
      }
    }
    return errors
  }
}

async function ensureProjectRuleFile(filePath: string, requiredRules: readonly string[]) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const existing = await fs.readFile(filePath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined
    throw error
  })
  if (existing !== undefined) {
    // Preserve user policy verbatim and append only missing OpenCorvus rules.
    const lines = new Set(existing.split(/\r?\n/).map((line) => line.trim()))
    const missing = requiredRules.filter((rule) => !lines.has(rule))
    if (missing.length === 0) return
    const separator = existing.length === 0 || existing.endsWith("\n") ? "" : "\n"
    await fs.writeFile(filePath, `${existing}${separator}${missing.join("\n")}\n`, "utf8")
    return
  }
  await fs.writeFile(filePath, `${requiredRules.join("\n")}\n`, "utf8")
}

/**
 * Ensure canonical checkpoints and later Git checkout share one repo-local
 * Git metadata policy under `.git/info/{exclude,attributes}` without dirtying
 * the user's tracked or untracked working tree.
 */
export async function ensureGitProjectMetadata(dir = currentProjectDirectory()) {
  const infoDir = await resolveGitInfoDirectory(dir)
  if (!infoDir) return
  await Promise.all([
    ensureProjectRuleFile(path.join(infoDir, "exclude"), [OPENCORVUS_GITIGNORE_RULE]),
    ensureProjectRuleFile(path.join(infoDir, "attributes"), OPENCORVUS_GITATTRIBUTES_RULES),
  ])
}
