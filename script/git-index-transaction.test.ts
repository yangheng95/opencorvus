import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

function repository() {
  const parent = realpathSync(tmpdir())
  const root = mkdtempSync(path.join(parent, "opencorvus-index-"))
  const env: NodeJS.ProcessEnv = { ...process.env, HUSKY: "1", XDG_CONFIG_HOME: root }
  for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key]
  function run(command: string, args: string[], extra?: NodeJS.ProcessEnv) {
    const result = spawnSync(command, args, {
      cwd: root,
      env: { ...env, ...extra },
      windowsHide: true,
      encoding: "utf8",
    })
    if (result.error) throw result.error
    return result
  }
  function git(...args: string[]) {
    const result = run("git", args)
    if (result.status !== 0) throw new Error(result.stderr)
    return result.stdout.trimEnd()
  }
  const write = (file: string, body: string) => writeFileSync(path.join(root, file), body + "\n")
  const cleanup = () => {
    if (path.dirname(realpathSync(root)) !== parent) throw new Error("Unexpected test directory")
    rmSync(root, { recursive: true, force: true })
  }
  try {
    git("init", "-q", "-b", "main")
    git("config", "user.name", "Index fixture")
    git("config", "user.email", "index@example.invalid")
    git("config", "commit.gpgsign", "false")
    mkdirSync(path.join(root, ".husky"))
    copyFileSync(
      path.join(import.meta.dir, "../.husky/reference-transaction"),
      path.join(root, ".husky/reference-transaction"),
    )
    const install = run(process.execPath, [path.join(import.meta.dir, "install-git-hooks.mjs")])
    if (install.status !== 0) throw new Error(install.stderr)
    write("my file.txt", "first")
    write("other.txt", "base")
    git("add", "--", "my file.txt", "other.txt")
    git("commit", "-qm", "base")
    return { root, git, run, write, [Symbol.dispose]: cleanup }
  } catch (error) {
    cleanup()
    throw error
  }
}

test("a path-limited commit advances its index entry and preserves another staged and unstaged edit", () => {
  using repo = repository()
  repo.write("other.txt", "staged")
  repo.git("add", "other.txt")
  repo.write("other.txt", "later")
  repo.write("my file.txt", "second")
  repo.git("commit", "-qm", "selected", "--only", "--", "my file.txt")
  expect(repo.git("show", "HEAD:my file.txt")).toBe("second")
  expect(repo.git("show", ":my file.txt")).toBe("second")
  expect(repo.git("show", ":other.txt")).toBe("staged")
  expect(repo.git("status", "--short", "--", "other.txt")).toBe("MM other.txt")
}, 60_000)

test("independent index commits and direct branch publication report the conflicting path", () => {
  using repo = repository()
  const before = repo.git("rev-parse", "HEAD")
  const extra = { GIT_INDEX_FILE: path.join(repo.root, ".git", "independent.index") }
  repo.write("my file.txt", "second")
  expect(repo.run("git", ["read-tree", "HEAD"], extra).status).toBe(0)
  expect(repo.run("git", ["add", "my file.txt"], extra).status).toBe(0)
  const tree = repo.run("git", ["write-tree"], extra).stdout.trim()
  const next = repo.git("commit-tree", tree, "-p", before, "-m", "independent")
  repo.git("update-ref", "refs/checkpoints/example", next)
  expect(repo.git("rev-parse", "refs/checkpoints/example")).toBe(next)
  for (const result of [
    repo.run("git", ["commit", "-qm", "independent"], extra),
    repo.run("git", ["update-ref", "HEAD", next, before]),
    repo.run("git", ["update-ref", "refs/heads/main", next]),
  ]) {
    expect(result.stderr.replaceAll("\r\n", "\n")).toContain(
      "the default index would diverge on committed paths.\nmy file.txt",
    )
  }
  expect(repo.git("rev-parse", "HEAD")).toBe(before)
  expect(repo.git("show", ":my file.txt")).toBe("first")
  repo.write("my file.txt", "first")
  repo.git("merge", "--ff-only", next)
  expect(repo.git("show", ":my file.txt")).toBe("second")
  expect(repo.git("rev-parse", "HEAD")).toBe(next)
}, 60_000)
