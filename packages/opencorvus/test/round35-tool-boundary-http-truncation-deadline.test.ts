import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { resolveSessionExecutionAuthority } from "../src/engine/task-session-lineage"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { createToolExecutionDeadline } from "../src/tool/execution-deadline"
import { assertBuildWriteDirectory } from "../src/tool/external-directory"
import { Tool } from "../src/tool/tool"
import { Truncate } from "../src/tool/truncation"
import { executeWebFetch } from "../src/tool/webfetch"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 35 tool boundary, webfetch, truncation, and execution deadline hardening", () => {
  test("assertBuildWriteDirectory blocks symlink escapes outside build session directory while allowing valid descendants", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "oc-r35-build-sym-"))
    const projectDir = path.join(root, "workspace")
    const outsideDir = path.join(root, "outside")
    const escapeLink = path.join(projectDir, "escape-link")
    const regularFile = path.join(projectDir, "marker.txt")
    await mkdir(projectDir, { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    await writeFile(regularFile, "marker\n", "utf8")
    await symlink(outsideDir, escapeLink, process.platform === "win32" ? "junction" : "dir")

    try {
      await Instance.provide({
        directory: projectDir,
        fn: async () => {
          const session = await Session.create({ kind: "build", title: "Build symlink boundary" })
          const ctx: Tool.Context = {
            sessionID: session.id,
            messageID: "msg_r35_build",
            agent: "build",
            abort: new AbortController().signal,
            messages: [],
            executionSurface: Tool.executionSurface(["write"], []),
            metadata() {},
          }

          // Symlink inside session.directory pointing outside must be rejected.
          await expect(assertBuildWriteDirectory(ctx, path.join(escapeLink, "pwned.txt"))).rejects.toThrow(
            "cannot write outside its assigned directory",
          )

          // Relative path inside session.directory resolves cleanly against session.directory.
          expect(await assertBuildWriteDirectory(ctx, "nested/output.txt")).toBeUndefined()

          // Non-directory ancestor (ENOTDIR) inside session.directory still resolves without crashing.
          expect(await assertBuildWriteDirectory(ctx, path.join(regularFile, "child.txt"))).toBeUndefined()
        },
      })
    } finally {
      await Instance.disposeAll()
      await rm(root, { recursive: true, force: true })
    }
  })

  test("executeWebFetch validates uppercase HTTP(S) schemes cleanly and rejects malformed URLs before network I/O", async () => {
    await using project = await memoryProject("r35-webfetch-url")
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch() {
        return new Response(
          '<html><head><title>Upper Scheme Title</title></head><body><a href="/docs/guide">Guide</a></body></html>',
          { headers: { "content-type": "text/html; charset=utf-8" } },
        )
      },
    })
    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "WebFetch URL validation" })
          const executionAuthority = await resolveSessionExecutionAuthority({
            sessionID: session.id,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          })
          const ctx: Tool.Context = {
            sessionID: session.id,
            messageID: "msg_r35_webfetch",
            callID: "call_r35_webfetch",
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority,
            executionSurface: Tool.executionSurface(["webfetch"], []),
            metadata() {},
          }

          for (const badUrl of ["ftp://example.com/file", "https://", "http://example.com/\r\nX-Inject: 1"]) {
            await expect(executeWebFetch({ url: badUrl, format: "markdown" }, ctx)).rejects.toThrow(
              "URL must start with http:// or https://",
            )
          }

          const upperUrl = server.url.toString().replace(/^http:\/\//, "HTTP://")
          const fetched = await executeWebFetch({ url: upperUrl, format: "markdown" }, ctx)
          expect(fetched.sources[0]?.title).toBe("Upper Scheme Title")
          expect(fetched.output).toContain(`[Guide](${server.url.origin}/docs/guide)`)
        },
      })
    } finally {
      await server.stop(true)
    }
  })

  test("Truncate.output rejects non-positive, fractional, and non-finite bounds with RangeError", async () => {
    for (const maxLines of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(Truncate.output("hello", { maxLines })).rejects.toThrow(RangeError)
    }
    for (const maxBytes of [0, -10, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(Truncate.output("hello", { maxBytes })).rejects.toThrow(RangeError)
    }
  })

  test("createToolExecutionDeadline propagates already-aborted parent signals immediately and disposes cleanly", () => {
    const preAborted = new AbortController()
    const reason = new DOMException("Already cancelled", "AbortError")
    preAborted.abort(reason)

    using deadline = createToolExecutionDeadline({
      timeoutMs: 60_000,
      settlementMs: 1_000,
      signal: preAborted.signal,
    })
    expect(deadline.signal.aborted).toBe(true)
    expect(deadline.signal.reason).toBe(reason)
  })
})
