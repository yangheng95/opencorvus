import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import sharp from "sharp"
import { EMBEDDED_TYPESCRIPT_SERVER_ID, LspManager } from "@/lsp/manager"
import { Server } from "@/server/server"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { ProtocolStore } from "@/protocol/store"
import { Database, eq } from "@/storage/db"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProjectTable } from "@/project/project.sql"
import { SessionTable } from "@/session/session.sql"
import { tmpdir } from "./fixture/fixture"
import { createGitCommitPlumbing } from "@/rsi/genome-repo"
import { hostGit } from "@/util/git"

const app = Server.App()

async function runFixtureGit(cwd: string, args: string[]) {
  const result = await hostGit(args, { cwd, timeoutProfile: "default" })
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr.toString().trim()}`)
  }
  return result.text()
}

async function request(directory: string, urlPath: string, init?: RequestInit) {
  const headers = new Headers(init?.headers)
  headers.set("x-opencorvus-directory", directory)
  return app.request(`http://localhost${urlPath}`, { ...init, headers })
}

afterEach(async () => {
  await LspManager.disposeAll()
})

describe("Round 27 Slices CM & CN backend remediation", () => {
  test("CM-01: DELETE /project/current succeeds after a session with immutable protocol_event facts and preserves append-only audit rows", async () => {
    await using project = await tmpdir()
    const directory = project.path

    const currentRes = await request(directory, "/project/current")
    expect(currentRes.status).toBe(200)
    const currentProject = (await currentRes.json()) as { id: string }

    const sessionID = await Instance.provide({
      directory,
      fn: async () => {
        const created = await Session.create({ kind: "assistant", title: "CM-01 protocol event session" })
        await ProtocolStore.appendEvent({
          kind: "event",
          type: "session.cm01.completed",
          aggregate: "session",
          aggregate_id: created.id,
          source: "test.cm01",
          payload: { phase: "completed" },
        })
        return created.id
      },
    })

    const delRes = await request(directory, "/project/current", {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ surface: "api", reason: "CM-01 regression verification" }),
    })
    expect(delRes.status).toBe(200)

    const remainingProjects = Database.use((db) =>
      db.select().from(ProjectTable).where(eq(ProjectTable.id, currentProject.id)).all(),
    )
    const remainingSessions = Database.use((db) =>
      db.select().from(SessionTable).where(eq(SessionTable.id, sessionID)).all(),
    )
    const preservedEvents = Database.use((db) =>
      db.select().from(ProtocolEventTable).where(eq(ProtocolEventTable.aggregate_id, sessionID)).all(),
    )
    expect(remainingProjects).toHaveLength(0)
    expect(remainingSessions).toHaveLength(0)
    expect(preservedEvents.length).toBeGreaterThanOrEqual(1)
  }, 60_000)

  test("CM-02: POST /file/replace-plan preserves leading UTF-8 BOM (EF BB BF) across line-1 and line-2 replacements with LF and CRLF", async () => {
    await using project = await tmpdir()
    const directory = project.path
    const bom = Buffer.from([0xef, 0xbb, 0xbf])

    // Case 1: line-2 replacement with CRLF
    const crlfPath = path.join(directory, "crlf-bom.txt")
    await fs.writeFile(crlfPath, Buffer.concat([bom, Buffer.from("header\r\nchanged\r\n", "utf8")]))

    const planCrlfRes = await request(directory, "/file/replace-plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "matches",
        pattern: "changed",
        replacement: "edited",
        regex: false,
        caseSensitive: true,
        targets: [
          {
            path: "crlf-bom.txt",
            matches: [{ lineNumber: 2, startByte: 0, endByte: 7, text: "changed" }],
            excludedLines: [],
          },
        ],
      }),
    })
    expect(planCrlfRes.status).toBe(200)
    const planCrlf = (await planCrlfRes.json()) as {
      files: Array<{ path: string; expectedRevision: string; expectedEntryIdentity: string; nextContent: string }>
    }
    expect(planCrlf.files[0]?.nextContent).toBe("\uFEFFheader\r\nedited\r\n")

    const patchCrlfRes = await request(directory, "/file/content", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "crlf-bom.txt",
        content: planCrlf.files[0]!.nextContent,
        expectedRevision: planCrlf.files[0]!.expectedRevision,
        expectedEntryIdentity: planCrlf.files[0]!.expectedEntryIdentity,
      }),
    })
    expect(patchCrlfRes.status).toBe(200)
    const crlfDisk = await fs.readFile(crlfPath)
    expect(crlfDisk.equals(Buffer.concat([bom, Buffer.from("header\r\nedited\r\n", "utf8")]))).toBe(true)

    // Case 2: line-1 replacement with LF
    const lfPath = path.join(directory, "lf-bom.txt")
    await fs.writeFile(lfPath, Buffer.concat([bom, Buffer.from("changed\nfooter\n", "utf8")]))

    const planLfRes = await request(directory, "/file/replace-plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        scope: "matches",
        pattern: "changed",
        replacement: "first",
        regex: false,
        caseSensitive: true,
        targets: [
          {
            path: "lf-bom.txt",
            matches: [{ lineNumber: 1, startByte: 0, endByte: 7, text: "changed" }],
            excludedLines: [],
          },
        ],
      }),
    })
    expect(planLfRes.status).toBe(200)
    const planLf = (await planLfRes.json()) as {
      files: Array<{ path: string; expectedRevision: string; expectedEntryIdentity: string; nextContent: string }>
    }
    expect(planLf.files[0]?.nextContent).toBe("\uFEFFfirst\nfooter\n")

    const patchLfRes = await request(directory, "/file/content", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        path: "lf-bom.txt",
        content: planLf.files[0]!.nextContent,
        expectedRevision: planLf.files[0]!.expectedRevision,
        expectedEntryIdentity: planLf.files[0]!.expectedEntryIdentity,
      }),
    })
    expect(patchLfRes.status).toBe(200)
    const lfDisk = await fs.readFile(lfPath)
    expect(lfDisk.equals(Buffer.concat([bom, Buffer.from("first\nfooter\n", "utf8")]))).toBe(true)
  }, 60_000)

  test("CM-03: read-only text files project as read-only on GET /file/content and return 400 FileInvalidPathError on PATCH /file/content", async () => {
    await using project = await tmpdir()
    const directory = project.path
    const lockedPath = path.join(directory, "locked.txt")
    const flippedPath = path.join(directory, "flipped.txt")
    await fs.writeFile(lockedPath, "CM locked\n", "utf8")
    await fs.writeFile(flippedPath, "initially writable\n", "utf8")

    try {
      // Capture a valid revision while flipped.txt is writable, then flip it read-only before commit.
      const writableReadRes = await request(directory, "/file/content?path=flipped.txt")
      expect(writableReadRes.status).toBe(200)
      const writableRead = (await writableReadRes.json()) as {
        type: string
        revision?: string
        resourceID?: string
        entryIdentity?: string
      }
      expect(writableRead.type).toBe("text")
      expect(typeof writableRead.revision).toBe("string")
      expect(typeof writableRead.resourceID).toBe("string")

      await fs.chmod(lockedPath, 0o444)
      await fs.chmod(flippedPath, 0o444)

      // 1. Read-only target omits editable revision & resourceID
      const roReadRes = await request(directory, "/file/content?path=locked.txt")
      expect(roReadRes.status).toBe(200)
      const roRead = (await roReadRes.json()) as {
        type: string
        content: string
        revision?: string
        resourceID?: string
      }
      expect(roRead.type).toBe("text")
      expect(roRead.content).toBe("CM locked\n")
      expect(roRead.revision).toBeUndefined()
      expect(roRead.resourceID).toBeUndefined()

      // 2. PATCH on already read-only target maps cleanly to 400 FileInvalidPathError (not 500)
      const patchLockedRes = await request(directory, "/file/content", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "locked.txt",
          content: "revised\n",
          expectedRevision: "a".repeat(64),
        }),
      })
      expect(patchLockedRes.status).toBe(400)
      const patchLockedBody = (await patchLockedRes.json()) as { name?: string; data?: { message?: string } }
      expect(patchLockedBody.name).toBe("FileInvalidPathError")
      expect(patchLockedBody.data?.message).toContain("read-only")
      expect(await fs.readFile(lockedPath, "utf8")).toBe("CM locked\n")

      // 3. PATCH with a valid prior revision after target became read-only maps cleanly to 400 FileInvalidPathError
      const patchFlippedRes = await request(directory, "/file/content", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          path: "flipped.txt",
          content: "mutated\n",
          expectedRevision: writableRead.revision,
          expectedEntryIdentity: writableRead.entryIdentity,
        }),
      })
      expect(patchFlippedRes.status).toBe(400)
      const patchFlippedBody = (await patchFlippedRes.json()) as { name?: string; data?: { message?: string } }
      expect(patchFlippedBody.name).toBe("FileInvalidPathError")
      expect(await fs.readFile(flippedPath, "utf8")).toBe("initially writable\n")
    } finally {
      await fs.chmod(lockedPath, 0o666).catch(() => {})
      await fs.chmod(flippedPath, 0o666).catch(() => {})
    }
  }, 60_000)

  test("CM-04: embedded TypeScript service reports one canonical serverID across diagnostics, hover, definition, and workspace_symbols", async () => {
    await using project = await tmpdir()
    const workspaceRoot = project.path
    const samplePath = path.join(workspaceRoot, "sample.ts")
    await fs.writeFile(
      samplePath,
      "export const sample: number = 2;\nconst total: string = sample;\n",
      "utf8",
    )

    const diag = await LspManager.queryCodeIntelligence({
      workspaceRoot,
      action: "diagnostics",
      filePath: "sample.ts",
    })
    const hover = await LspManager.queryCodeIntelligence({
      workspaceRoot,
      action: "hover",
      filePath: "sample.ts",
      line: 2,
      character: 24,
    })
    const def = await LspManager.queryCodeIntelligence({
      workspaceRoot,
      action: "definition",
      filePath: "sample.ts",
      line: 2,
      character: 24,
    })
    const symbols = await LspManager.queryCodeIntelligence({
      workspaceRoot,
      action: "workspace_symbols",
      filePath: "sample.ts",
      query: "sample",
    })

    expect(diag.serverID).toBe(EMBEDDED_TYPESCRIPT_SERVER_ID)
    expect(hover.serverID).toBe(EMBEDDED_TYPESCRIPT_SERVER_ID)
    expect(def.serverID).toBe(EMBEDDED_TYPESCRIPT_SERVER_ID)
    expect(symbols.serverID).toBe(EMBEDDED_TYPESCRIPT_SERVER_ID)
    expect(Array.isArray(symbols.result)).toBe(true)

    await expect(
      LspManager.queryCodeIntelligence({
        workspaceRoot,
        action: "references",
        filePath: "sample.ts",
        line: 2,
        character: 24,
      }),
    ).rejects.toThrow("diagnostics, hover, definition, and workspace_symbols")
  }, 60_000)

  test("CN-02: GET /vcs/review returns full changed files and patches for both child commits and root commits", async () => {
    await using project = await tmpdir()
    const directory = project.path
    await runFixtureGit(directory, ["init", "-b", "main"])
    await runFixtureGit(directory, ["config", "user.email", "r27@example.com"])
    await runFixtureGit(directory, ["config", "user.name", "Round 27"])

    const pngBytes = await sharp({
      create: { width: 2, height: 2, channels: 4, background: { r: 20, g: 120, b: 220, alpha: 1 } },
    })
      .png()
      .toBuffer()

    const rootCommit = createGitCommitPlumbing({
      repoDir: directory,
      tree: new Map<string, string | Buffer>([
        ["src/sample.ts", "export const a = 1\nexport const b = 2\n"],
        ["square.png", pngBytes],
      ]),
      parentCommits: [],
      message: "Initial project",
    })
    const secondCommit = createGitCommitPlumbing({
      repoDir: directory,
      tree: new Map<string, string | Buffer>([
        ["src/sample.ts", "export const a = 10\nexport const b = 20\n"],
        ["src/extra.ts", "export const extra = true\n"],
        ["square.png", pngBytes],
      ]),
      parentCommits: [rootCommit],
      message: "Adjust counters and add extra",
    })
    await runFixtureGit(directory, ["update-ref", "refs/heads/main", secondCommit])
    await runFixtureGit(directory, ["checkout", "-f", "main"])

    const childRes = await request(directory, `/vcs/review?kind=commit&revision=${secondCommit}`)
    expect(childRes.status).toBe(200)
    const child = (await childRes.json()) as {
      head: string
      base?: string
      files: number
      additions: number
      deletions: number
      changes: Array<{ file: string; status?: string; additions: number; deletions: number; patch?: string }>
    }
    expect(child.head).toBe(secondCommit)
    expect(child.base).toBe(rootCommit)
    expect(child.files).toBe(2)
    expect(child.additions).toBe(3)
    expect(child.deletions).toBe(2)
    expect(child.changes.map((c) => ({ file: c.file, status: c.status, additions: c.additions, deletions: c.deletions }))).toEqual([
      { file: "src/extra.ts", status: "added", additions: 1, deletions: 0 },
      { file: "src/sample.ts", status: "modified", additions: 2, deletions: 2 },
    ])
    expect(child.changes[1]?.patch).toContain("-export const a = 1")
    expect(child.changes[1]?.patch).toContain("+export const a = 10")

    const rootRes = await request(directory, `/vcs/review?kind=commit&revision=${rootCommit}`)
    expect(rootRes.status).toBe(200)
    const root = (await rootRes.json()) as typeof child
    expect(root.head).toBe(rootCommit)
    expect(root.base).toBeUndefined()
    expect(root.files).toBe(2)
    expect(root.additions).toBe(2)
    expect(root.deletions).toBe(0)
    expect(root.changes.map((c) => c.file)).toEqual(["square.png", "src/sample.ts"])
    expect(root.changes[0]?.patch).toBeUndefined()
    expect(root.changes[1]?.patch).toContain("+export const a = 1")
  }, 60_000)

  test("CN-05: POST /attachment returns structured AttachmentInvalidImageError.reason for empty, unreadable, and mismatched image uploads", async () => {
    await using project = await tmpdir()
    const directory = project.path

    const emptyRes = await request(directory, "/attachment?filename=empty.png", {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: new Uint8Array(),
    })
    expect(emptyRes.status).toBe(422)
    expect(await emptyRes.json()).toMatchObject({
      name: "AttachmentInvalidImageError",
      data: { mime: "image/png", size: 0, reason: "empty" },
    })

    const badTextRes = await request(directory, "/attachment?filename=not-an-image.png", {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: Buffer.from("plain text pretending to be png", "utf8"),
    })
    expect(badTextRes.status).toBe(422)
    expect(await badTextRes.json()).toMatchObject({
      name: "AttachmentInvalidImageError",
      data: { mime: "image/png", reason: "unreadable" },
    })

    const jpegBytes = await sharp({
      create: { width: 4, height: 4, channels: 3, background: { r: 100, g: 150, b: 200 } },
    })
      .jpeg()
      .toBuffer()
    const mismatchRes = await request(directory, "/attachment?filename=wrong-ext.png", {
      method: "POST",
      headers: { "content-type": "image/png" },
      body: jpegBytes,
    })
    expect(mismatchRes.status).toBe(422)
    expect(await mismatchRes.json()).toMatchObject({
      name: "AttachmentInvalidImageError",
      data: { mime: "image/png", reason: "format_mismatch" },
    })
  }, 60_000)

  test("CN-07: workspaceProblems excludes inapplicable non-LSP documents from coverage warnings while preserving unavailable and disabled language-service reporting", async () => {
    await using project = await tmpdir()
    const workspaceRoot = project.path
    await fs.mkdir(path.join(workspaceRoot, "src"), { recursive: true })
    await fs.writeFile(
      path.join(workspaceRoot, "tsconfig.json"),
      JSON.stringify({ compilerOptions: { strict: true, target: "ES2022", noEmit: true }, include: ["src/**/*.ts"] }),
    )
    await fs.writeFile(path.join(workspaceRoot, "src", "issue.ts"), 'export const n: number = "bad"\n', "utf8")
    await fs.writeFile(path.join(workspaceRoot, "square.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    await fs.writeFile(path.join(workspaceRoot, "counts.csv"), "a,b\n1,2\n", "utf8")
    await fs.writeFile(path.join(workspaceRoot, "README.md"), "# Notes\n", "utf8")
    await fs.writeFile(path.join(workspaceRoot, "broken.r27lang"), "fn broken(\n", "utf8")

    // 1. Code + image/CSV/Markdown open tabs produce complete results with zero skippedFiles
    const cleanCoverage = await LspManager.workspaceProblems({
      workspaceRoot,
      paths: ["src/issue.ts", "square.png", "counts.csv", "README.md"],
    })
    expect(cleanCoverage.totalErrors).toBe(1)
    expect(cleanCoverage.incomplete).toBe(false)
    expect(cleanCoverage.skippedFiles).toEqual([])
    expect(cleanCoverage.files).toHaveLength(1)
    expect(cleanCoverage.files[0]?.path).toBe("src/issue.ts")

    // 2. Declared custom LSP server with missing binary reports unavailable only for that file
    const missingServer = await LspManager.workspaceProblems({
      workspaceRoot,
      paths: ["src/issue.ts", "square.png", "broken.r27lang"],
      config: {
        enabled: true,
        servers: {
          r27: {
            command: ["nonexistent-r27-lsp-binary"],
            extensions: [".r27lang"],
          },
        },
      },
    })
    expect(missingServer.totalErrors).toBe(1)
    expect(missingServer.incomplete).toBe(true)
    expect(missingServer.skippedFiles).toEqual([{ path: "broken.r27lang", reason: "unavailable" }])

    // 3. Explicitly disabled TypeScript server reports disabled only for src/issue.ts (not square.png)
    const disabledTs = await LspManager.workspaceProblems({
      workspaceRoot,
      paths: ["src/issue.ts", "square.png"],
      config: {
        enabled: true,
        servers: {
          typescript: {
            command: ["typescript-language-server", "--stdio"],
            extensions: [".ts"],
            disabled: true,
          },
        },
      },
    })
    expect(disabledTs.incomplete).toBe(true)
    expect(disabledTs.skippedFiles).toEqual([{ path: "src/issue.ts", reason: "disabled" }])
  }, 60_000)
})
