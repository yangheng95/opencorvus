import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { classifyCIPaths, classifyGitDiff, resolveCIScope } from "./ci-scope"

test("compiled Markdown alone selects the complete code checks", () => {
  expect(classifyCIPaths(["CHANGELOG.md"])).toBe("code")
  expect(classifyCIPaths(["packages/web/src/content/docs/reference/api.mdx"])).toBe("code")
  expect(classifyCIPaths(["packages/web/src/content/docs/zh-cn/reference/api.mdx"])).toBe("code")
  expect(classifyCIPaths(["README.md", "specs/current/architecture/02-data.md"])).toBe("docs")
})

test("classifies prose separately from compiled Markdown and arbitrary source changes", async () => {
  expect(classifyCIPaths(["README.zh-CN.md", "specs/records/2026-09/release.md", "docs/packaging.md"])).toBe("docs")
  for (const source of [
    "expert-squads/builtin/team/README.md",
    "packages/web/src/content/index.mdx",
    "docs/check.ts",
    "bun.lock",
    ".github/workflows/test.yml",
  ]) {
    expect(classifyCIPaths(["README.md", source])).toBe("code")
  }
  expect(await resolveCIScope({ event: "workflow_dispatch" })).toBe("code")
  expect(await resolveCIScope({ event: "push", base: "0".repeat(40) })).toBe("code")
  await expect(resolveCIScope({ event: "push", base: "--output=unexpected" })).rejects.toThrow(
    "CI base must be an exact Git commit SHA",
  )
})

test("streams large documentation ranges and classifies both sides of a rename", async () => {
  async function* paths(rename: boolean) {
    for (let i = 0; i < 1024; i++) yield "docs/长路径.md\0".repeat(128)
    yield "docs/next"
    yield ".md\0docs/old-source.md\0"
    if (rename) {
      yield "sour"
      yield "ce.ts\0"
    }
  }
  expect(await classifyGitDiff(paths(false))).toBe("docs")
  expect(await classifyGitDiff(paths(true))).toBe("code")
})

test("streams exact push and pull request ranges and propagates Git failures", async () => {
  const base = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim()
  for (const event of ["push", "pull_request"]) {
    expect(await resolveCIScope({ event, base })).toBe("docs")
  }
  // A local blob cannot be a merge base. Using an existing object also keeps
  // partial clones from fetching a missing object while exercising Git failure.
  const blob = execFileSync("git", ["rev-parse", "HEAD:package.json"], { encoding: "utf8" }).trim()
  await expect(resolveCIScope({ event: "pull_request", base: blob })).rejects.toThrow("Git diff failed")
})
