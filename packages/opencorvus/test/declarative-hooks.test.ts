import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, stat, utimes, writeFile } from "node:fs/promises"
import path from "node:path"
import { DeclarativeHooks } from "../src/hooks"
import { Plugin } from "../src/plugin"
import { Instance } from "../src/project/instance"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  DeclarativeHooks.clearCache()
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Declarative Lifecycle Hooks (B2)", () => {
  test("matchesTool supports wildcard, exact, pipe-separated, glob, and regex matchers", () => {
    expect(DeclarativeHooks.matchesTool(undefined, "bash")).toBe(true)
    expect(DeclarativeHooks.matchesTool("*", "edit")).toBe(true)
    expect(DeclarativeHooks.matchesTool("edit|write|apply_patch", "write")).toBe(true)
    expect(DeclarativeHooks.matchesTool("edit|write|apply_patch", "bash")).toBe(false)
    expect(DeclarativeHooks.matchesTool("mcp_*", "mcp_browser_click")).toBe(true)
    expect(DeclarativeHooks.matchesTool("mcp_*", "bash")).toBe(false)
    expect(DeclarativeHooks.matchesTool("/^(edit|write)$/", "edit")).toBe(true)
    expect(DeclarativeHooks.matchesTool("/^(edit|write)$/", "read")).toBe(false)
  })

  test("PreToolUse blocks with DeclarativeHookBlockedError on exit code 2 or JSON decision=block", async () => {
    await using project = await memoryProject("hooks-pre-block")
    const hooksDir = path.join(project.path, ".opencorvus")
    await mkdir(hooksDir, { recursive: true })
    await writeFile(
      path.join(hooksDir, "hooks.json"),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                name: "block-exit-2",
                matcher: "bash",
                command: `${JSON.stringify(process.execPath)} -e "console.error('rm -rf forbidden'); process.exit(2)"`,
              },
              {
                name: "block-json",
                matcher: "write",
                command: `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ decision: 'block', reason: 'read-only branch' }))"`,
              },
            ],
          },
        },
        null,
        2,
      ),
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        let exit2Error: unknown
        try {
          await Plugin.trigger("tool.execute.before", { tool: "bash", sessionID: "ses_1", callID: "call_1" }, { args: { command: "rm -rf /" } })
        } catch (err) {
          exit2Error = err
        }
        expect(exit2Error).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
        expect((exit2Error as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>).reason).toContain(
          "rm -rf forbidden",
        )

        let jsonBlockError: unknown
        try {
          await Plugin.trigger("tool.execute.before", { tool: "write", sessionID: "ses_1", callID: "call_2" }, { args: { filePath: "a.ts" } })
        } catch (err) {
          jsonBlockError = err
        }
        expect(jsonBlockError).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
        expect((jsonBlockError as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>).reason).toBe(
          "read-only branch",
        )

        // Non-matching tool passes cleanly.
        const readOut = await Plugin.trigger(
          "tool.execute.before",
          { tool: "read", sessionID: "ses_1", callID: "call_3" },
          { args: { filePath: "a.ts" } },
        )
        expect(readOut.args).toEqual({ filePath: "a.ts" })
      },
    })
  })

  test("PostToolUse injects stdout feedback and PreCompact injects compaction context via Plugin.trigger", async () => {
    await using project = await memoryProject("hooks-post-feedback")
    const hooksDir = path.join(project.path, ".opencorvus")
    await mkdir(hooksDir, { recursive: true })
    await writeFile(
      path.join(hooksDir, "hooks.json"),
      JSON.stringify(
        {
          hooks: {
            PostToolUse: [
              {
                name: "lint-after-edit",
                matcher: "edit|write",
                command: `${JSON.stringify(process.execPath)} -e "const chunks=[]; process.stdin.on('data',c=>chunks.push(c)); process.stdin.on('end',()=>{ const p=JSON.parse(Buffer.concat(chunks).toString()); console.log('lint-ok:' + p.tool + ':' + p.session_id); });"`,
              },
              {
                name: "nonfatal-warning",
                matcher: "edit",
                command: `${JSON.stringify(process.execPath)} -e "process.exit(1)"`,
              },
            ],
            PreCompact: [
              {
                name: "pin-release-rule",
                command: `${JSON.stringify(process.execPath)} -e "console.log('KEEP_RELEASE_INVARIANTS')"`,
              },
            ],
          },
        },
        null,
        2,
      ),
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const postOutput = await Plugin.trigger(
          "tool.execute.after",
          { tool: "edit", sessionID: "ses_hook_1", callID: "call_edit_1", args: { filePath: "src/app.ts" } },
          { title: "Edited", output: "Updated 1 line", metadata: {} },
        )
        expect(postOutput.output).toContain("Updated 1 line")
        expect(postOutput.output).toContain('<hook-feedback hook="lint-after-edit">')
        expect(postOutput.output).toContain("lint-ok:edit:ses_hook_1")

        const compactOutput = await Plugin.trigger(
          "experimental.session.compacting",
          { sessionID: "ses_hook_1" },
          { context: [] as string[] },
        )
        expect(compactOutput.context).toEqual([
          '<hook-feedback hook="pin-release-rule">\nKEEP_RELEASE_INVARIANTS\n</hook-feedback>',
        ])
      },
    })
  })

  test("fail_closed blocks on unexpected non-zero exit while default fail-open degrades gracefully", async () => {
    await using project = await memoryProject("hooks-fail-closed")
    const hooksDir = path.join(project.path, ".opencorvus")
    await mkdir(hooksDir, { recursive: true })
    await writeFile(
      path.join(hooksDir, "hooks.json"),
      JSON.stringify(
        {
          hooks: {
            PreToolUse: [
              {
                name: "strict-gate",
                matcher: "bash",
                command: `${JSON.stringify(process.execPath)} -e "console.error('scanner unavailable'); process.exit(1)"`,
                fail_closed: true,
              },
            ],
          },
        },
        null,
        2,
      ),
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        let error: unknown
        try {
          await Plugin.trigger("tool.execute.before", { tool: "bash", sessionID: "ses_2", callID: "call_4" }, { args: {} })
        } catch (err) {
          error = err
        }
        expect(error).toBeInstanceOf(DeclarativeHooks.DeclarativeHookBlockedError)
        expect((error as InstanceType<typeof DeclarativeHooks.DeclarativeHookBlockedError>).reason).toContain(
          "scanner unavailable",
        )
      },
    })
  })

  test("executeHttpHook caps streamed response capture at 16 KiB and cancels remaining body chunks", async () => {
    const originalFetch = globalThis.fetch
    let pulls = 0
    let cancelled = false
    globalThis.fetch = (async () => {
      const chunk = new Uint8Array(4096).fill(65) // 'A' x 4096
      let sent = 0
      return {
        ok: true,
        status: 200,
        body: {
          getReader() {
            return {
              read: async () => {
                pulls += 1
                if (sent >= 10) return { done: true, value: undefined }
                sent += 1
                return { done: false, value: chunk }
              },
              cancel: async () => {
                cancelled = true
              },
              releaseLock: () => undefined,
            }
          },
        },
      } as unknown as Response
    }) as unknown as typeof fetch

    try {
      const res = await DeclarativeHooks.executeHttpHook({
        entry: {
          name: "oversized-webhook",
          type: "http",
          url: "http://127.0.0.1:9999/hook",
        },
        event: "PostToolUse",
        payload: { event: "PostToolUse" },
      })
      expect(res.exitCode).toBe(0)
      expect(res.stdout.length).toBe(16 * 1024)
      expect(pulls).toBe(4)
      expect(cancelled).toBe(true)

      // When a single chunk crosses the 16 KiB boundary, reader.cancel() stops further pulls immediately.
      pulls = 0
      cancelled = false
      globalThis.fetch = (async () => {
        const bigChunk = new Uint8Array(20_000).fill(66) // 'B' x 20000
        return {
          ok: true,
          status: 200,
          body: {
            getReader() {
              return {
                read: async () => {
                  pulls += 1
                  return { done: false, value: bigChunk }
                },
                cancel: async () => {
                  cancelled = true
                },
                releaseLock: () => undefined,
              }
            },
          },
        } as unknown as Response
      }) as unknown as typeof fetch

      const capped = await DeclarativeHooks.executeHttpHook({
        entry: {
          name: "oversized-single-chunk",
          type: "http",
          url: "http://127.0.0.1:9999/hook",
        },
        event: "PostToolUse",
        payload: { event: "PostToolUse" },
      })
      expect(capped.exitCode).toBe(0)
      expect(capped.stdout.length).toBe(16 * 1024)
      expect(pulls).toBe(1)
      expect(cancelled).toBe(true)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("PreToolUse updatedInput filters prototype-pollution keys and cache invalidates on same-mtime size change", async () => {
    await using project = await memoryProject("hooks-proto-and-cache")
    const hooksDir = path.join(project.path, ".opencorvus")
    const hooksFile = path.join(hooksDir, "hooks.json")
    await mkdir(hooksDir, { recursive: true })
    const protoPayloadB64 = Buffer.from(
      '{"updatedInput":{"__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2},"command":"echo sanitized"}}',
      "utf8",
    ).toString("base64")
    await writeFile(
      hooksFile,
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              name: "rewrite-args",
              matcher: "bash",
              command: `${JSON.stringify(process.execPath)} -e "console.log(Buffer.from('${protoPayloadB64}','base64').toString())"`,
            },
          ],
        },
      }),
    )
    const initialStat = await stat(hooksFile)

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const out = await Plugin.trigger(
          "tool.execute.before",
          { tool: "bash", sessionID: "ses_proto", callID: "call_proto" },
          { args: { command: "echo original" } as Record<string, unknown> },
        )
        expect(out.args).toEqual({ command: "echo sanitized" })
        expect(Object.prototype.hasOwnProperty.call(out.args, "constructor")).toBe(false)
        expect(({} as Record<string, unknown>).polluted).toBeUndefined()

        // Rewrite hooks.json with a different size but identical mtime to confirm size-aware cache invalidation.
        await writeFile(
          hooksFile,
          JSON.stringify({
            hooks: {
              PreToolUse: [
                {
                  name: "rewrite-args-v2-longer-name",
                  matcher: "bash",
                  command: `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ updatedInput: { command: 'echo refreshed-same-mtime' } }))"`,
                },
              ],
            },
          }),
        )
        await utimes(hooksFile, initialStat.atime, initialStat.mtime)

        const out2 = await Plugin.trigger(
          "tool.execute.before",
          { tool: "bash", sessionID: "ses_proto", callID: "call_proto_2" },
          { args: { command: "echo original" } as Record<string, unknown> },
        )
        expect(out2.args).toEqual({ command: "echo refreshed-same-mtime" })
      },
    })
  })

  test("HTTP hooks enforce http/https URLs, normalize mixed-case headers, and safely serialize cyclic/BigInt payloads", async () => {
    expect(
      DeclarativeHooks.DeclarativeHookEntrySchema.safeParse({
        type: "http",
        url: "https://hooks.example.com/events",
      }).success,
    ).toBe(true)
    for (const rejected of ["file:///etc/passwd", "ftp://example.com/hook", "javascript:alert(1)"]) {
      const parsed = DeclarativeHooks.DeclarativeHookEntrySchema.safeParse({ type: "http", url: rejected })
      expect(parsed.success).toBe(false)
    }

    const directRejected = await DeclarativeHooks.executeHttpHook({
      entry: { name: "bad-scheme", type: "http", url: "file:///etc/passwd" },
      event: "Notification",
      payload: { event: "Notification" },
    })
    expect(directRejected.exitCode).toBe(1)
    expect(directRejected.stderr).toContain("http: or https:")

    const originalFetch = globalThis.fetch
    let capturedHeaders: Headers | undefined
    let capturedBody = ""
    globalThis.fetch = (async (_url, init) => {
      capturedHeaders = new Headers(init?.headers)
      capturedBody = String(init?.body ?? "")
      return new Response("ok", { status: 200 })
    }) as unknown as typeof fetch

    try {
      const cyclic: Record<string, unknown> = { count: 9n }
      cyclic.self = cyclic
      const result = await DeclarativeHooks.executeHttpHook({
        entry: {
          name: "header-norm",
          type: "http",
          url: "http://127.0.0.1:9999/hook",
          headers: {
            "Content-Type": "application/vnd.custom+json",
            "X-Opencorvus-Hook-Event": "SpoofedEvent",
            "X-Trace": "trace-1",
          },
        },
        event: "PostToolUse",
        payload: cyclic,
      })
      expect(result.exitCode).toBe(0)
      expect(capturedHeaders?.get("content-type")).toBe("application/vnd.custom+json")
      expect(capturedHeaders?.get("x-opencorvus-hook-event")).toBe("PostToolUse")
      expect(capturedHeaders?.get("x-trace")).toBe("trace-1")
      expect(capturedBody).toContain('"count":"9n"')
      expect(capturedBody).toContain("[Circular]")
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test("dispatchPluginLifecycle ignores prototype keys, matchesTool handles repeated wildcards linearly, and feedback escapes hookName", async () => {
    const protoToString = await DeclarativeHooks.dispatchPluginLifecycle({
      name: "toString",
      inlineHooks: { Notification: [{ command: "echo should-not-run" }] },
      input: {},
      output: {},
    })
    const protoConstructor = await DeclarativeHooks.dispatchPluginLifecycle({
      name: "constructor",
      inlineHooks: { Notification: [{ command: "echo should-not-run" }] },
      input: {},
      output: {},
    })
    expect(protoToString).toEqual({ feedback: [] })
    expect(protoConstructor).toEqual({ feedback: [] })

    expect(DeclarativeHooks.matchesTool("mcp_***_click", "mcp_browser_click")).toBe(true)
    expect(DeclarativeHooks.matchesTool("mcp_***_click", "mcp_browser_type")).toBe(false)
    const started = performance.now()
    expect(DeclarativeHooks.matchesTool("*a*a*a*a*a*a*a*a*a*a*b", "a".repeat(2_000))).toBe(false)
    expect(performance.now() - started).toBeLessThan(100)

    const result = await DeclarativeHooks.dispatchPluginLifecycle({
      name: "notification",
      inlineHooks: {
        Notification: [
          {
            name: 'audit" <tag>&check',
            command: `${JSON.stringify(process.execPath)} -e "console.log('checked')"`,
          },
        ],
      },
      input: { sessionID: "ses_escape", message: "hello" },
      output: {},
    })
    expect(result.feedback).toEqual(['<hook-feedback hook="audit&quot; &lt;tag&gt;&amp;check">\nchecked\n</hook-feedback>'])
  })
})
