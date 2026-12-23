import { describe, expect, test } from "bun:test"
import enUS from "../src/i18n/en-US.json"
import { setLocale, setLocaleData } from "../src/utils/i18n"
import { displayToolDetail, relativePathFrom, shortRelativePath } from "../src/utils/tool"
import { artifactFileRowPresentation } from "../src/utils/file-change-summary"

describe("server-owned path relationships", () => {
  test.each([
    ["/srv/project", "/srv/project/src/Source.ts", "src/Source.ts"],
    ["/srv/project/", "/srv/project/src/Source.ts", "src/Source.ts"],
    ["/", "/var/source.ts", "var/source.ts"],
    ["/srv/project", "/srv/project/file\\name.ts", "file\\name.ts"],
    ["/srv/project\\", "/srv/project\\/source.ts", "source.ts"],
    ["C:\\Work\\Project", "c:/work/project/src/Source.ts", "src/Source.ts"],
    ["C:/Work/Project/", "c:\\work\\project\\src\\Source.ts", "src/Source.ts"],
    ["C:\\", "c:/src/Source.ts", "src/Source.ts"],
    ["\\\\Server\\Share\\Project", "//server/share/project/src/Source.ts", "src/Source.ts"],
    ["//Server/Share/Project", "\\\\server\\share\\project\\src\\Source.ts", "src/Source.ts"],
    ["/repo", "/repo/folder/../README.md", "README.md"],
    ["/repo", "/repo-other/../repo/README.md", "README.md"],
    ["/repo/sub/..", "/repo/README.md", "README.md"],
    ["/", "/../../README.md", "README.md"],
    ["/repo", "/repo/../repo/资料/ Note.md ", "资料/ Note.md "],
    ["/repo", "/repo/folder\\/../file\\name.md", "file\\name.md"],
    ["C:/repo", "c:/REPO/folder/../README.md", "README.md"],
    ["C:/repo", "C:/repo-other/../repo/README.md", "README.md"],
    ["C:/repo/sub/..", "C:/repo/README.md", "README.md"],
    ["C:/", "C:/../../README.md", "README.md"],
    ["//host/share/repo", "//HOST/SHARE/repo-other/../repo/README.md", "README.md"],
    ["//host/share", "//host/share/../../../README.md", "README.md"],
  ])("resolves %s → %s as the exact relative resource", (base, target, expected) => {
    expect(relativePathFrom(base, target)).toBe(expected)
    expect(shortRelativePath(target, base)).toBe(expected)
  })

  test.each([
    ["/srv/project", "/srv/Project/source.ts"],
    ["/srv/project", "/srv/project-other/source.ts"],
    ["/srv/project\\", "/srv/project/source.ts"],
    ["C:\\Work\\Project", "D:\\Work\\Project\\Source.ts"],
    ["C:\\Work\\Project", "C:/Work/Project-other/Source.ts"],
    ["\\\\Server\\Share\\Project", "\\\\Server\\Other\\Project\\Source.ts"],
    ["/repo", "/repo/../outside.md"],
    ["/repo", "/repo/../../outside.md"],
    ["C:/repo", "C:/repo/../outside.md"],
    ["//host/share/repo", "//host/share/repo/../outside.md"],
  ])("retains the absolute external resource %s → %s", (base, target) => {
    expect(shortRelativePath(target, base)).toBe(target)
  })

  test("normalizes Windows read tool titles to forward slashes while preserving POSIX backslashes", () => {
    setLocaleData("en-US", enUS)
    setLocale("en-US")
    const winDetail = displayToolDetail(
      "read",
      { filePath: "C:\\Work\\Project\\src\\store.ts" },
      {
        status: "completed",
        title: "src\\store.ts",
        metadata: { readType: "text", offset: 1, lines: 9, totalLines: 9 },
      },
      "C:\\Work\\Project",
    )
    expect(winDetail).toBe("src/store.ts · 9 lines")

    const posixDetail = displayToolDetail(
      "read",
      { filePath: "/srv/project/file\\name.ts" },
      {
        status: "completed",
        title: "file\\name.ts",
        metadata: { readType: "text", offset: 1, lines: 4, totalLines: 4 },
      },
      "/srv/project",
    )
    expect(posixDetail).toBe("file\\name.ts · 4 lines")
  })
})

describe("artifactFileRowPresentation", () => {
  test("splits relative workspace paths into filename and directory", () => {
    expect(artifactFileRowPresentation("src/metrics.ts")).toEqual({
      name: "metrics.ts",
      directory: "src",
    })
    expect(artifactFileRowPresentation("README.md")).toEqual({
      name: "README.md",
      directory: "",
    })
  })

  test("relativizes inherited parent-repo edits when viewing an isolated worktree fork", () => {
    const worktreeDir = "C:\\Users\\dev\\repo\\.opencorvus\\.r\\project\\worktrees\\fork-hidden-otter"
    const projectDir = "C:\\Users\\dev\\repo"
    expect(
      artifactFileRowPresentation("C:/Users/dev/repo/docs/notes.md", [worktreeDir, projectDir]),
    ).toEqual({
      name: "notes.md",
      directory: "docs",
    })
    expect(
      artifactFileRowPresentation("C:/Users/dev/repo/src/metrics.ts", [worktreeDir, projectDir]),
    ).toEqual({
      name: "metrics.ts",
      directory: "src",
    })
  })

  test("preserves the filename for long external paths outside all workspace bases", () => {
    expect(
      artifactFileRowPresentation("C:/Users/alice/very/deep/folder/report.md", ["C:/Work/repo"]),
    ).toEqual({
      name: "report.md",
      directory: "C:/Users/alice/very/deep/folder",
    })
  })

  test("formats same-directory and cross-directory renames cleanly", () => {
    expect(artifactFileRowPresentation("src/old.ts -> src/new.ts")).toEqual({
      name: "old.ts -> new.ts",
      directory: "src",
    })
    expect(
      artifactFileRowPresentation("C:/repo/a/old.ts -> C:/repo/b/new.ts", ["C:/repo"]),
    ).toEqual({
      name: "new.ts",
      directory: "a/old.ts -> b",
    })
  })
})
