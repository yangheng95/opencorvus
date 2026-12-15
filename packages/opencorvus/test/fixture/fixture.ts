import * as fs from "fs/promises"
import path from "path"
import { createManagedTemporaryDirectory, removeManagedDirectoryTree } from "@opencorvus-ai/util/runtime-directories"
import type { Config } from "../../src/config/config"

// Strip null bytes from paths (defensive fix for CI environment issues)
function sanitizePath(p: string): string {
  return p.replace(/\0/g, "")
}

// Schema URL written by config.ts when generating opencorvus.json files.
// Kept in one place so tests stay in sync with the source.
const CONFIG_SCHEMA_URL = "https://opencorvus.ai/config.json"

type TmpDirOptions<T> = {
  git?: boolean
  config?: Partial<Config.Info>
  init?: (dir: string) => Promise<T>
  dispose?: (dir: string) => Promise<T>
}

export async function runFixtureGit(cwd: string, args: string[]) {
  const { hostGit } = await import("../../src/util/git")
  const result = await hostGit(args, { cwd, timeoutProfile: "default" })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString().trim() || `git ${args.join(" ")} failed`)
  return result.text().trim()
}

type GitTemplate = "unborn" | "committed"
const gitTemplates = new Map<GitTemplate, Promise<string>>()

async function createGitTemplate(kind: GitTemplate) {
  // The preload or its outer runner retires the entire process root after all fixtures have settled.
  const root = await createManagedTemporaryDirectory(testFixtureRoot(), "git-template-")
  await runFixtureGit(root, ["init"])
  const git = path.join(root, ".git")
  // Only configure this private, freshly initialized repository. Preserve Git's defaults and hook templates.
  const identity = "\n[user]\n\tname = OpenCorvus Test\n\temail = opencorvus-test@example.invalid\n"
  const settings = "[commit]\n\tgpgsign = false\n[gc]\n\tauto = 0\n[maintenance]\n\tauto = false\n"
  await fs.appendFile(path.join(git, "config"), identity + (kind === "committed" ? settings : ""))
  if (kind === "committed") await runFixtureGit(root, ["commit", "--allow-empty", "-m", "root commit"])
  return git
}

export async function copyFixtureGit(directory: string, kind: GitTemplate) {
  let template = gitTemplates.get(kind)
  if (!template) {
    template = createGitTemplate(kind).catch((error) => {
      gitTemplates.delete(kind)
      throw error
    })
    gitTemplates.set(kind, template)
  }
  await fs.cp(await template, path.join(directory, ".git"), { recursive: true })
}

function testFixtureRoot() {
  const processRoot = process.env.OPENCORVUS_TEST_PROCESS_ROOT?.trim()
  if (!processRoot) throw new Error("OpenCorvus test fixture root requires the repository test preload")
  return path.join(processRoot, "fixtures")
}

export async function tmpdir<T>(options?: TmpDirOptions<T>) {
  const dirpath = sanitizePath(await createManagedTemporaryDirectory(testFixtureRoot(), "fixture-"))
  if (options?.git) {
    await copyFixtureGit(dirpath, "committed")
  }
  if (options?.config) {
    const configDirectory = path.join(dirpath, ".opencorvus")
    await fs.mkdir(configDirectory, { recursive: true })
    await Bun.write(
      path.join(configDirectory, "opencorvus.jsonc"),
      JSON.stringify({
        $schema: CONFIG_SCHEMA_URL,
        ...options.config,
      }),
    )
  }
  const extra = await options?.init?.(dirpath)
  const realpath = sanitizePath(await fs.realpath(dirpath))
  const result = {
    [Symbol.asyncDispose]: async () => {
      try {
        await options?.dispose?.(dirpath)
      } finally {
        await removeManagedDirectoryTree(dirpath)
      }
    },
    path: realpath,
    extra: extra as T,
  }
  return result
}

export async function createDirectoryAlias(target: string): Promise<string> {
  const alias = sanitizePath(
    path.join(
      path.dirname(target),
      `${path.basename(target)}-alias-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    ),
  )
  await fs.rm(alias, { recursive: true, force: true })
  await fs.symlink(target, alias, process.platform === "win32" ? "junction" : "dir")
  return alias
}
