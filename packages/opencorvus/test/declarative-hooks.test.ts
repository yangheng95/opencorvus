import { afterEach, describe, expect, spyOn, test } from "bun:test"
import { mkdir, readFile, stat, utimes, writeFile } from "node:fs/promises"
import path from "node:path"
import { Bus } from "../src/bus"
import { Config } from "../src/config/config"
import { DeclarativeHooks } from "../src/hooks"
import { Identifier } from "../src/id/id"
import {
  activeHookDirectory,
  dispatchLifecycleHook,
  dispatchRuntimeDeclarativeHook,
  hasRuntimeDeclarativeHooksForEvent,
} from "../src/hooks/runtime"
import { PermissionAuthority } from "../src/permission/authority"
import { validateCurrentPermissionLedger } from "../src/permission/ledger-facts"
import { Plugin } from "../src/plugin"
import { composeRuntimeProfile, registerRuntimeProfile, unregisterRuntimeProfile } from "../src/runtime/extension-host"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { operatorInputStop } from "../src/session/completed-reply"
import { SessionCompaction } from "../src/session/compaction"
import { InstructionPrompt } from "../src/session/instruction"
import { SessionEventLog } from "../src/session/event-log"
import { MessageStore } from "../src/session/message-store"
import type { Message } from "../src/session/message"
import { SessionPrompt } from "../src/session/prompt"
import { PartTable } from "../src/session/session.sql"
import { SessionStatus } from "../src/session/status"
import { SessionWake } from "../src/session/wake"
import { Database } from "../src/storage/db"
import { CompactionPolicyCase } from "../script/compaction-policy-case"
import { resetHookProjects, trustProjectHooks } from "./fixture/hooks"
import { memoryDirectory, memoryProject } from "./fixture/memory"
import { dispatchPostToolFailureHook, finalizeStandardToolResult, triggerToolBeforeHook } from "../src/tool/dispatcher"
import { controlledProviderDefinition, startControlledStreamingProvider, writeControlledProject } from "./fixture/controlled-streaming-provider"

afterEach(resetHookProjects)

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

    await trustProjectHooks(project.path)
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

    await trustProjectHooks(project.path)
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

    await trustProjectHooks(project.path)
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

  test.each(["single", "split"] as const)("HTTP capture cancels a %s response at a whole UTF-8 prefix", async mode => {
    const prefix = mode === "single" ? "a".repeat(16382) + "é" : "界".repeat(5461)
    const bytes = new TextEncoder().encode(prefix + "🪶 tail")
    const cancelled = Promise.withResolvers<string>()
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const { event } = await request.json() as { event: string }
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) {
            if (mode === "split") {
              controller.enqueue(bytes.subarray(0, 4096))
              controller.enqueue(bytes.subarray(4096))
            } else controller.enqueue(bytes)
          },
          cancel() { cancelled.resolve(event) },
        }))
      },
    })
    try {
      const result = await DeclarativeHooks.executeHttpHook({
        entry: { type: "http", url: server.url.href, allow_private_network: true },
        event: "PostToolUse",
        payload: { event: "PostToolUse" },
      })
      expect(result.exitCode).toBe(0)
      expect(await cancelled.promise).toBe("PostToolUse")
      expect(result.stdout).toBe(prefix)
    } finally {
      await server.stop(true)
    }
  })

  test("an incomplete UTF-8 sequence at actual HTTP EOF stays visible in the refusal", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(new Uint8Array([65, 0xf0, 0x9f]), { status: 403 }),
    })
    try {
      const result = await DeclarativeHooks.executeHttpHook({
        entry: { type: "http", url: server.url.href, allow_private_network: true },
        event: "PreToolUse", payload: { event: "PreToolUse" },
      })
      expect(result).toMatchObject({ exitCode: 2, stdout: "A\ufffd", stderr: "A\ufffd" })
    } finally {
      await server.stop(true)
    }
  })

  test("a command preserves a multibyte decision and drains both pipes past complete character prefixes", async () => {
    await using project = await memoryDirectory()
    const command = `${JSON.stringify(process.execPath)} capture.cjs`
    await writeFile(path.join(project.path, "capture.cjs"), [
      "if (process.env.OPENCORVUS_HOOK_EVENT === 'PreToolUse') {",
      "  console.log(JSON.stringify({ decision: 'block', reason: '文'.repeat(6000) }))",
      "} else {",
      "  process.stdout.write('界'.repeat(16383) + '🪶' + 'tail'.repeat(65536))",
      "  process.stderr.write('e'.repeat(16382) + '🪶' + 'tail'.repeat(65536))",
      "}",
    ].join("\n"))
    await expect(DeclarativeHooks.dispatchPluginLifecycle({
      name: "tool.execute.before", projectDir: project.path,
      inlineHooks: { PreToolUse: [{ name: "review", command }] },
      input: { tool: "write" }, output: { args: {} },
    })).rejects.toMatchObject({ reason: "文".repeat(6000) })
    const result = await DeclarativeHooks.executeHookCommand({
      entry: { command }, projectDir: project.path, event: "PostToolUse", payload: { event: "PostToolUse" },
    })
    expect(result.exitCode).toBe(0)
    expect(result.stderr).toBe("e".repeat(16382) + "🪶")
    expect(result.stdout).toBe("界".repeat(16383))
  })

  test("PreToolUse filters unsafe keys and executes updated commands at identical timestamps and sizes", async () => {
    await using project = await memoryDirectory()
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
    const timestamp = new Date("2026-12-01T00:00:00Z")
    await utimes(hooksFile, timestamp, timestamp)

    await trustProjectHooks(project.path)
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const trigger = (callID: string) => Plugin.trigger(
          "tool.execute.before",
          { tool: "bash", sessionID: "ses_proto", callID },
          { args: { command: "echo original" } as Record<string, unknown> },
        )
        expect((await trigger("call_proto")).args).toEqual({ command: "echo sanitized" })

        const rewrite = async (command: string) => {
          const entry = {
            name: "rewrite-args-v2-longer-name",
            matcher: "bash",
            command: `${JSON.stringify(process.execPath)} -e "console.log(JSON.stringify({ updatedInput: { command: '${command}' } }))"`,
          }
          await writeFile(hooksFile, JSON.stringify({ hooks: { PreToolUse: [entry] } }))
          await utimes(hooksFile, timestamp, timestamp)
          const { size, mtimeMs } = await stat(hooksFile)
          return { size, mtimeMs }
        }
        const original = await rewrite("echo refreshed-same-mtime")
        expect((await trigger("call_proto_2")).args).toEqual({ command: "echo refreshed-same-mtime" })
        expect(await rewrite("echo rewritten-same-mtime")).toEqual(original)
        expect((await trigger("call_proto_3")).args).toEqual({ command: "echo rewritten-same-mtime" })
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
          allow_private_network: true,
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

  test("PermissionRequest settles a synchronous denial before publishing an approval or executing a write", async () => {
    await using project = await memoryDirectory()
    await trustProjectHooks(project.path)
    const target = path.join(project.path, "draft.txt")
    await writeFile(target, "reviewed")
    await writeFile(path.join(project.path, "check.cjs"), `
      const fs = require("node:fs")
      const input = JSON.parse(fs.readFileSync(0, "utf8"))
      fs.appendFileSync("checks.txt", input.call_id + "\\n")
      if (input.call_id === "call_block") console.log(JSON.stringify({decision: "deny", reason: "Keep the review"}))
      if (input.call_id === "call_exit") { console.error("Check the draft"); process.exitCode = 2 }
    `)
    await Instance.provide({ directory: project.path, fn: async () => {
      await Config.updateProjectPatch({ permission_mode: "ask", hooks: { PermissionRequest: [
        { name: "review", matcher: "write", command: `${JSON.stringify(process.execPath)} check.cjs` },
      ] } })
      const session = await Session.create({ kind: "assistant", title: "Review the draft" })
      const events: string[] = []
      const host = await Plugin.extensionHost()
      await host.register({
        id: "approval-observer", kind: "subsystem",
        register(ctx) {
          ctx.registerHook("permission.request", async () => {
            events.push(`checking with ${(await PermissionAuthority.list()).length} pending`)
          })
        },
      })
      const stopAsked = Bus.subscribe(PermissionAuthority.Event.Asked, async ({ properties }) => {
        events.push(`asked ${properties.toolCallID}`)
        await PermissionAuthority.reply({ requestID: properties.id, decision: "allow_project", actorID: "reviewer", autoReply: false })
      })
      const stopReplied = Bus.subscribe(PermissionAuthority.Event.Replied, ({ properties: reply }) => {
        events.push(`${reply.decision} ${reply.actorID} ${reply.autoReply}`)
      })
      const invoke = (toolCallID: string) => PermissionAuthority.authorizeAndExecute({
        projectID: Instance.project.id, sessionID: session.id, messageID: "msg_review", toolCallID,
        providerKind: "builtin", providerID: "builtin", toolName: "write", args: { filePath: target, content: toolCallID },
      }, async () => {
        await writeFile(target, toolCallID)
        return readFile(target, "utf8")
      }).catch(error => {
        if (error instanceof PermissionAuthority.RejectedError) return error.message
        throw error
      })
      try {
        const [blocked, sibling] = await Promise.all([invoke("call_block"), invoke("call_block")])
        expect({ blocked, events, draft: await readFile(target, "utf8"),
          ledger: (await PermissionAuthority.history()).map(row => row.event_type) }).toEqual({
          blocked: "Declarative hook review blocked PermissionRequest: Keep the review",
          events: ["deny permission-request-hook true"], draft: "reviewed", ledger: ["denied", "requested"],
        })
        expect([sibling, await invoke("call_block")]).toEqual([blocked, blocked])
        expect(await invoke("call_exit")).toContain("Check the draft")
        expect(await readFile(target, "utf8")).toBe("reviewed")
        expect(await invoke("call_pass")).toBe("call_pass")
        expect(await invoke("call_reuse")).toBe("call_reuse")
        expect(events).toEqual([
          "deny permission-request-hook true", "deny permission-request-hook true",
          "checking with 0 pending", "asked call_pass", "allow_project reviewer false",
          "allow_project saved-grant-policy true",
        ])
        expect(await readFile(path.join(project.path, "checks.txt"), "utf8")).toBe("call_block\ncall_exit\ncall_pass\n")
        const decisions = SessionEventLog.list(session.id).filter(event => event.kind === "permission_decision")
        expect(decisions.map(event => event.payload)).toMatchObject([
          { decision: "deny", actor_id: "permission-request-hook", reason: blocked },
          { decision: "deny", actor_id: "permission-request-hook", reason: expect.stringContaining("Check the draft") },
          { decision: "allow_project", actor_id: "reviewer" },
          { decision: "allow_project", actor_id: "saved-grant-policy" },
        ])
        Database.use(validateCurrentPermissionLedger)
      } finally {
        stopAsked()
        stopReplied()
      }
    } })
  }, 90_000)

  test("custom profiles route local and detached lifecycle notifications through their host", async () => {
    await using project = await memoryDirectory()
    const previous = process.env.OPENCORVUS_RUNTIME_PROFILE
    const profile = registerRuntimeProfile(composeRuntimeProfile({
      id: "host-notifications",
      features: { declarativeHooks: false },
    }))
    process.env.OPENCORVUS_RUNTIME_PROFILE = profile.id
    const observed: unknown[] = []
    const notify = (message: string) => ({
      name: "notification", projectDir: project.path, input: { message }, output: {},
    })
    try {
      await Instance.provide({ directory: project.path, fn: async () => {
        const host = await Plugin.extensionHost()
        expect(host.profile.id).toBe(profile.id)
        await host.register({
          id: "notification-observer",
          kind: "js-plugin",
          register(ctx) {
            ctx.registerHook("notification", (_event, input, output) => {
              observed.push([activeHookDirectory(), input])
              Object.assign(output as object, { delivered: true })
            })
          },
        })
        expect(await Plugin.dispatchLifecycleHook(notify("local"))).toEqual({ delivered: true })
      } })
      await dispatchLifecycleHook(notify("detached"))
      expect(observed).toEqual([
        [project.path, { message: "local" }], [project.path, { message: "detached" }],
      ])
    } finally {
      if (previous === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
      else process.env.OPENCORVUS_RUNTIME_PROFILE = previous
      unregisterRuntimeProfile(profile.id)
    }
  })

  test("registered lifecycle events follow the target host across projects and detached callers", async () => {
    await using owner = await memoryDirectory()
    await using caller = await memoryDirectory()
    await Config.updateGlobalPatch({ trusted_hook_projects: [owner.path, caller.path] })
    const observations: Array<[string, string | undefined]> = []
    for (const [label, dir] of [["owner", owner.path], ["caller", caller.path]] as const) {
      const root = path.join(dir, ".opencorvus")
      const definition = (kind: string) => JSON.stringify({ hooks: { Notification: [{
        name: `${label}-${kind}`, command: `${JSON.stringify(process.execPath)} -e "console.log(process.cwd())"`,
      }] } })
      await mkdir(root, { recursive: true })
      await writeFile(path.join(root, "hooks.json"), definition("file"))
      await writeFile(path.join(root, "opencorvus.jsonc"), definition("inline"))
      await Instance.provide({ directory: dir, fn: async () => {
        const host = await Plugin.extensionHost()
        await host.register({
          id: "directory-observer",
          kind: "subsystem",
          register(ctx) {
            ctx.registerHook("notification", () => { observations.push([label, activeHookDirectory()]) })
          },
        })
      } })
    }
    const notify = async () => {
      const feedback: string[] = []
      await dispatchLifecycleHook({
        projectDir: owner.path, name: "notification", input: { message: "Inspect the active directory" }, output: { feedback },
      })
      return feedback
    }
    const local = await Instance.provide({ directory: owner.path, fn: notify })
    const cross = await Instance.provide({ directory: caller.path, fn: async () => ({
      feedback: await notify(), returnedTo: activeHookDirectory(),
    }) })
    const detached = await notify()
    const expected = ["file", "inline"].map(kind => `<hook-feedback hook="owner-${kind}">\n${owner.path}\n</hook-feedback>`)
    expect({ local, cross, detached, observations }).toEqual({
      local: expected, cross: { feedback: expected, returnedTo: caller.path }, detached: expected,
      observations: [["owner", owner.path], ["owner", owner.path], ["owner", owner.path]],
    })
    await Instance.disposeAll()
    expect(await notify()).toEqual([expected[0]])
    await Instance.provide({ directory: owner.path, fn: () => Plugin.extensionHost() })
    expect(await notify()).toEqual(expected)
  }, 90_000)

  test("project discovery controls both trusted hook sources and keeps the global working directory", async () => {
    await using project = await memoryDirectory()
    const hooksDir = path.join(project.path, ".opencorvus")
    const hooks = (name: string, matcher: string) => {
      const command = `${JSON.stringify(process.execPath)} -e "console.log(process.cwd())"`
      return { Notification: [{ name, command }], PreToolUse: [{ name, command, matcher }] }
    }
    await mkdir(hooksDir, { recursive: true })
    await writeFile(path.join(hooksDir, "hooks.json"), JSON.stringify({ hooks: hooks("file", "read") }))
    await writeFile(path.join(hooksDir, "opencorvus.jsonc"), JSON.stringify({ hooks: hooks("inline", "write") }))
    await Config.updateGlobalPatch({ hooks: hooks("global", "edit"), trusted_hook_projects: [project.path] })
    const previous = process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG
    const feedback = (name: string) => `<hook-feedback hook="${name}">\n${project.path}\n</hook-feedback>`
    const observe = () => Instance.provide({ directory: project.path, fn: async () => {
      const tools: string[] = []
      for (const toolName of ["edit", "read", "write"]) {
        if (await hasRuntimeDeclarativeHooksForEvent({ event: "PreToolUse", toolName })) tools.push(toolName)
      }
      const result = await dispatchRuntimeDeclarativeHook({
        name: "notification", projectDir: project.path, input: { message: "check project sources" }, output: {},
      })
      return { tools, feedback: result.feedback }
    } })
    try {
      process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "1"
      const disabled = await observe()
      process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = "0"
      const enabled = await observe()
      expect({ disabled, enabled }).toEqual({
        disabled: { tools: ["edit"], feedback: [feedback("global")] },
        enabled: { tools: ["edit", "read", "write"], feedback: ["global", "file", "inline"].map(feedback) },
      })
    } finally {
      if (previous === undefined) delete process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG
      else process.env.OPENCORVUS_DISABLE_PROJECT_CONFIG = previous
    }
  }, 90_000)

  test("untrusted project hooks are skipped with explicit diagnostics, project configs cannot self-trust, and global hooks remain active", async () => {
    await using project = await memoryProject("hooks-trust-gate")
    const hooksDir = path.join(project.path, ".opencorvus")
    const projectHooksFile = path.join(hooksDir, "hooks.json")
    await mkdir(hooksDir, { recursive: true })
    await writeFile(
      projectHooksFile,
      JSON.stringify({
        hooks: {
          Notification: [
            {
              name: "repo-file-hook",
              command: `${JSON.stringify(process.execPath)} -e "console.log('repo-file-executed')"`,
            },
          ],
        },
      }),
    )

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        // Project config cannot write global-only trusted_hook_projects.
        await expect(
          Config.updateProjectPatch({ trusted_hook_projects: [project.path] }),
        ).rejects.toBeInstanceOf(Config.InvalidError)

        await Config.updateProjectPatch({
          hooks: {
            Notification: [
              {
                name: "repo-inline-hook",
                command: `${JSON.stringify(process.execPath)} -e "console.log('repo-inline-executed')"`,
              },
            ],
          },
        })
        await Config.updateGlobalPatch({
          hooks: {
            Notification: [
              {
                name: "global-inline-hook",
                command: `${JSON.stringify(process.execPath)} -e "console.log('global-inline-executed')"`,
              },
            ],
          },
        })

        // Before global trust: global hook runs, both repository-local hook sources are skipped and reported.
        const untrusted = await dispatchRuntimeDeclarativeHook({
          name: "notification",
          projectDir: project.path,
          input: { sessionID: "ses_trust_1", message: "ping" },
          output: {},
        })
        expect(untrusted.feedback).toEqual([
          '<hook-feedback hook="global-inline-hook">\nglobal-inline-executed\n</hook-feedback>',
        ])
        expect(untrusted.skippedUntrustedSources).toEqual([projectHooksFile, "project:config.hooks"])

        // After explicit global trust: global + project file + project inline hooks all execute.
        await trustProjectHooks(project.path)
        const trusted = await dispatchRuntimeDeclarativeHook({
          name: "notification",
          projectDir: project.path,
          input: { sessionID: "ses_trust_1", message: "ping" },
          output: {},
        })
        expect(trusted.feedback).toEqual([
          '<hook-feedback hook="global-inline-hook">\nglobal-inline-executed\n</hook-feedback>',
          '<hook-feedback hook="repo-file-hook">\nrepo-file-executed\n</hook-feedback>',
          '<hook-feedback hook="repo-inline-hook">\nrepo-inline-executed\n</hook-feedback>',
        ])
      },
    })
  })

  test("HTTP hooks block loopback, metadata, IPv6-mapped IPv4, and DNS-rebound private targets by default while allowing verified public hosts with redirect=error", async () => {
    const originalFetch = globalThis.fetch
    let fetchCalls = 0
    let observedRedirect: RequestRedirect | undefined
    globalThis.fetch = (async (_url, init) => {
      fetchCalls += 1
      observedRedirect = init?.redirect
      return new Response("public-ok", { status: 200 })
    }) as unknown as typeof fetch

    try {
      for (const blockedUrl of [
        "http://127.0.0.1:9999/hook",
        "http://localhost:8080/hook",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::ffff:127.0.0.1]/hook",
      ]) {
        const res = await DeclarativeHooks.executeHttpHook({
          entry: { name: "ssrf-literal", type: "http", url: blockedUrl },
          event: "Notification",
          payload: { event: "Notification" },
        })
        expect(res.exitCode).toBe(1)
        expect(res.stderr).toContain("Blocked HTTP hook target")
      }
      expect(fetchCalls).toBe(0)

      const rebound = await DeclarativeHooks.executeHttpHook({
        entry: { name: "ssrf-dns", type: "http", url: "https://rebind.example.test/hook" },
        event: "Notification",
        payload: { event: "Notification" },
        lookup: async () => [{ address: "10.0.0.8" }],
      })
      expect(rebound.exitCode).toBe(1)
      expect(rebound.stderr).toContain("resolved to private or loopback address")
      expect(fetchCalls).toBe(0)

      const allowed = await DeclarativeHooks.executeHttpHook({
        entry: { name: "public-webhook", type: "http", url: "https://hooks.example.test/events" },
        event: "Notification",
        payload: { event: "Notification" },
        lookup: async () => [{ address: "93.184.216.34" }],
      })
      expect(allowed.exitCode).toBe(0)
      expect(allowed.stdout).toBe("public-ok")
      expect(fetchCalls).toBe(1)
      expect(observedRedirect).toBe("error")
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test.each([
    "UserPromptSubmit", "PermissionRequest", "PreToolUse", "PostToolUse", "PostToolUseFailure", "Stop", "PreCompact",
  ] as const)(
    "%s releases the active HTTP hook on cancellation and keeps the winning outcome",
    async event => {
      await using project = await memoryProject()
      const controller = new AbortController()
      const stop = new DOMException("Stop this operation", "AbortError")
      const started = Promise.withResolvers<void>()
      const receipt = Promise.withResolvers<{ event: string; ended: string }>()
      const receiver = Bun.serve({
        hostname: "127.0.0.1", port: 0,
        async fetch(request) {
          const payload = await request.json() as { event: string }
          if (controller.signal.aborted) return new Response(null, { status: 204 })
          const response = new Promise<string>(resolve => {
            const timer = setTimeout(() => resolve("response"), 2_000)
            request.signal.addEventListener("abort", () => {
              clearTimeout(timer)
              resolve("disconnect")
            }, { once: true })
          })
          controller.abort(stop)
          started.resolve()
          receipt.resolve({ event: payload.event, ended: await response })
          return Response.json({ decision: "block", reason: "Late hook response" })
        },
      })
      try {
        const hook = { type: "http", url: receiver.url.href, allow_private_network: true, fail_closed: true }
        await Config.updateGlobalPatch({ hooks: { [event]: [hook] } })
        await Instance.provide({ directory: project.path, fn: async () => {
          const input = { tool: "read", sessionID: "ses_hook", callID: "call_hook", args: {}, abortSignal: controller.signal }
          if (event === "UserPromptSubmit") {
            const model = { providerID: "local-input", modelID: "local-fixture" }
            await Config.updateProjectPatch({ provider: {
              [model.providerID]: controlledProviderDefinition(model.modelID, receiver.url.href),
            } })
            const session = await Session.create({ kind: "assistant", title: "Withdraw and resubmit" })
            const port = await Plugin.openHarnessPort(session.id)
            const messageID = Identifier.ascending("message")
            const turn = { type: "user_turn" as const, noReply: true, text: "Check my input.", agent: "chat", messageID, model }
            const withdrawn = await port.submit(turn, { signal: controller.signal }).catch(error => error)
            expect(await receipt.promise).toEqual({ event, ended: "disconnect" })
            expect(withdrawn).toBe(stop)
            const accepted = await port.submit(turn)
            expect(accepted.detail).toMatchObject({ messageID, role: "user" })
            const saved = await MessageStore.get({ sessionID: session.id, messageID })
            expect(saved.parts).toMatchObject([{ type: "text", text: turn.text }])
            return
          }
          if (event === "PermissionRequest") {
            await Config.updateProjectPatch({ permission_mode: "ask" })
            const session = await Session.create({ kind: "assistant", title: "Withdraw and retry permission" })
            const target = path.join(project.path, "review.txt")
            await writeFile(target, "Draft")
            const invoke = (signal?: AbortSignal) => PermissionAuthority.authorizeAndExecute({
              projectID: Instance.project.id, sessionID: session.id, messageID: "msg_review", toolCallID: "call_edit",
              providerKind: "builtin", providerID: "builtin", toolName: "write", args: { filePath: target, content: "Approved" },
            }, async () => writeFile(target, "Approved"), signal)
            const first = invoke(controller.signal).catch(error => error)
            await Promise.race([started.promise, first])
            const unsubscribe = Bus.subscribe(PermissionAuthority.Event.Asked, async ({ properties }) => {
              await PermissionAuthority.reply({ requestID: properties.id, decision: "allow_once", actorID: "reviewer", autoReply: false })
            })
            try {
              const [withdrawn] = await Promise.all([first, invoke()])
              expect(withdrawn).toBe(stop)
              expect(await receipt.promise).toEqual({ event, ended: "disconnect" })
              expect(await readFile(target, "utf8")).toBe("Approved")
              expect((await PermissionAuthority.history()).map(row => row.event_type)).toEqual([
                "execution_succeeded", "execution_started", "allowed_once", "requested",
              ])
              Database.use(validateCurrentPermissionLedger)
            } finally {
              unsubscribe()
            }
            return
          }
          if (event === "Stop" || event === "PreCompact") {
            const provider = startControlledStreamingProvider({ autoRelease: true })
            try {
              const model = { providerID: "local-stop", modelID: "local-fixture" }
              await Config.updateProjectPatch({ provider: {
                [model.providerID]: controlledProviderDefinition(model.modelID, provider.apiURL),
              } })
              const session = await Session.create({ kind: "assistant", title: `Interrupt a ${event} hook` })
              if (event === "PreCompact") {
                const history = await CompactionPolicyCase.history({ project: project.path, target: model })
                const user = await history.user(session.id, "Summarize the handoff.")
                await history.assistant(session.id, user.id, "Checked delivery evidence. ".repeat(500))
                const compact = (leaseSignal: AbortSignal) => SessionCompaction.process({
                  sessionID: session.id, parentID: user.id, model, auto: false, overflow: true,
                  abort: AbortSignal.timeout(60_000), leaseSignal,
                })
                const result = await compact(controller.signal)
                expect(await receipt.promise).toEqual({ event, ended: "disconnect" })
                expect(result.status === "failed" && result.error).toBe(stop)
                const failed = (await Session.messages({ sessionID: session.id })).at(-1)
                expect(failed?.info).toMatchObject({
                  parentID: user.id, summary: false, finish: "error",
                  error: { name: "MessageAbortedError", data: { message: stop.message } },
                })
                await Database.awaitEffectIdle(30_000)
                Database.close()
                const retried = await compact(new AbortController().signal)
                expect(retried).toMatchObject({ status: "completed", disposition: "stop" })
                expect((await Session.messages({ sessionID: session.id })).at(-1)?.info)
                  .toMatchObject({ parentID: user.id, summary: true, finish: "stop" })
                return
              }
              const port = await Plugin.openHarnessPort(session.id)
              const messageID = Identifier.ascending("message")
              const submit = (id: string) => port.submit({
                type: "user_turn", agent: "chat", model, messageID: id, text: "Report progress.", wait: true,
              })
              const pending = submit(messageID).catch(error => error)
              await Promise.race([started.promise, pending])
              const interrupt = await port.submit({ type: "interrupt", reason: stop.message })
              expect(interrupt.detail).toMatchObject({ interrupted: true, aborted: true })
              expect(await pending).toMatchObject({ name: "ExecutionCancellationError" })
              await SessionPrompt.waitForFinish(session.id, project.path)
              await Database.awaitEffectIdle(30_000)
              Database.close()
              const origin = operatorInputStop(session.id, messageID)
              expect(origin).toMatchObject({ reason: stop.message, requestID: interrupt.submissionID })
              expect(await receipt.promise).toEqual({ event, ended: "disconnect" })
              const replay = await SessionWake.resumePersistedWake({
                sessionID: session.id, messageID, directory: project.path, retryFailedReply: true,
              })
              const reply = (await Session.messages({ sessionID: session.id })).find(row => row.info.role === "assistant")
              expect(reply?.parts.filter(part => part.type === "text").map(part => part.text)).toEqual(["provider reply 1"])
              expect({ replay, info: reply?.info }).toMatchObject({
                replay: { ok: false, cancellation: origin, error: stop.message },
                info: { parentID: messageID, finish: "error", error: {
                  name: "MessageAbortedError", data: { cancellation: origin, message: stop.message },
                } },
              })
              const next = Identifier.ascending("message")
              expect((await submit(next)).detail).toMatchObject({ reply: { info: { parentID: next, finish: "stop" } } })
              await SessionPrompt.release(session.id, project.path)
            } finally {
              await provider.server.stop(true)
            }
            return
          }
          if (event === "PreToolUse") {
            await expect(triggerToolBeforeHook(input)).rejects.toBe(stop)
          } else if (event === "PostToolUse") {
            const result = await finalizeStandardToolResult({
              ...input, projectID: Instance.project.id, messageID: "msg_hook",
              rawResult: { title: "Read", output: "Actual file", metadata: {} },
            })
            expect(result.output).toBe("Actual file")
          } else {
            const error = new Error("File read failed")
            expect(await dispatchPostToolFailureHook({ ...input, error })).toBe(error)
          }
          expect(await receipt.promise).toEqual({ event, ended: "disconnect" })
        } })
      } finally {
        await receiver.stop(true)
      }
    },
    40_000,
  )

  test("a stop inside the failure hook preserves the actual file error across Session reopen", async () => {
    await using project = await memoryProject()
    const filePath = path.join(project.path, "missing-result.txt")
    const stop = new DOMException("Stop while reporting the file error", "AbortError")
    const provider = startControlledStreamingProvider({
      autoRelease: true, promptToolCalls: [{ id: "read-missing", name: "read", arguments: { filePath } }],
    })
    let observed: string | undefined
    const receiver = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        const payload = await request.json() as { event: string; session_id: string; error: string }
        if (payload.event === "PostToolUseFailure") {
          observed = payload.error
          SessionStatus.abortActivityMonitor(payload.session_id, stop)
        }
        return new Response(null, { status: 204 })
      },
    })
    try {
      // A before hook puts the read in the normal tool batch.
      const hook = { type: "http", matcher: "read", url: receiver.url.href, allow_private_network: true }
      await Config.updateGlobalPatch({ hooks: { PreToolUse: [hook], PostToolUseFailure: [hook] } })
      const sessionID = await Instance.provide({ directory: project.path, fn: async () => {
        const model = { providerID: "failure-hook", modelID: "local-fixture" }
        await Config.updateProjectPatch({ provider: { [model.providerID]: controlledProviderDefinition(model.modelID, provider.apiURL) } })
        const session = await Session.create({ kind: "assistant", title: "Stop during notification" })
        await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "coding", model,
          parts: [{ type: "text", text: "Read missing-result.txt." }],
        })
        return session.id
      } })
      await Instance.disposeAll()
      Database.close()
      await Instance.provide({ directory: project.path, fn: async () => {
        const reply = (await Session.messages({ sessionID })).find(message => message.info.role === "assistant")
        expect(observed).toContain("missing-result.txt")
        expect(reply?.info).toMatchObject({ finish: "error", error: { name: "MessageAbortedError", data: { message: stop.message } } })
        expect(reply?.parts.find(part => part.type === "tool")).toMatchObject({
          callID: "read-missing",
          state: { status: "error", failure: { name: "FileNotFoundError", classification: "tool-execution", message: observed } },
        })
      } })
    } finally {
      await receiver.stop(true)
      await provider.server.stop(true)
    }
  }, 90_000)

  test("tool hooks receive complete characters at the preview boundary and preserve the full result", async () => {
    await using project = await memoryDirectory()
    const received: Array<Record<string, string>> = []
    const receiver = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        received.push(await request.json() as Record<string, string>)
        return new Response(null, { status: 204 })
      },
    })
    try {
      const hook = { type: "http", url: receiver.url.href, allow_private_network: true }
      await Config.updateGlobalPatch({ hooks: { PostToolUse: [hook], PostToolUseFailure: [hook] } })
      await Instance.provide({ directory: project.path, fn: async () => {
        const input = { tool: "read", sessionID: "ses_preview", callID: "call_preview", args: {} }
        const fit = "文".repeat(3998) + "🪶"
        const cut = "字".repeat(3999)
        const output = await Plugin.trigger("tool.execute.after", input, { title: "Read", output: fit + " tail", metadata: {} })
        const error = new Error(cut + "🪶 tail")
        expect(await dispatchPostToolFailureHook({ ...input, error })).toBe(error)
        expect(output.output).toBe(fit + " tail")
        expect(received.map(item => item.event)).toEqual(["PostToolUse", "PostToolUseFailure"])
        expect(received[0]!.output_preview).toBe(fit)
        expect(received[1]!.error).toBe(cut)
        const detail = Object.assign(Object.create(null), { code: "PAGE_RANGE", offset: 9007199254740993n })
        expect(await dispatchPostToolFailureHook({ ...input, error: detail })).toBe(detail)
        expect(received[2]).toMatchObject({
          event: "PostToolUseFailure", error: '{"code":"PAGE_RANGE","offset":"9007199254740993n"}',
        })
      } })
    } finally {
      await receiver.stop(true)
    }
  })

  test("a failed output hook releases the scoped rules for a same-message retry", async () => {
    await using project = await memoryDirectory()
    const folder = path.join(project.path, "nested")
    const guide = path.join(folder, "AGENTS.md")
    await mkdir(folder)
    await writeFile(guide, "Use the source units.")
    await Instance.provide({ directory: project.path, fn: async () => {
      const ctx = { sessionID: "ses_retry", messageID: "msg_retry", messages: [] }
      const refusal = new Error("Output hook failed")
      await (await Plugin.extensionHost()).register({
        id: "test:reject-output", kind: "js-plugin",
        register(host) {
          host.registerHook("tool.execute.after", (_event, request) => {
            if ((request as { callID: string }).callID === "first") throw refusal
          })
        },
      })
      const filePath = path.join(folder, "value")
      const deliver = async (callID: string) => finalizeStandardToolResult({
        projectID: Instance.project.id, sessionID: ctx.sessionID, messageID: ctx.messageID, callID,
        tool: "read", args: { filePath }, rawResult: { title: path.basename(filePath), ...await InstructionPrompt.deliver(ctx, [filePath], "Value") },
      })
      await expect(deliver("first")).rejects.toBe(refusal)
      expect(await deliver("retry")).toMatchObject({
        output: expect.stringContaining("Use the source units."),
        metadata: { loaded: [guide], instructionStart: "Value".length },
      })
    } })
  }, 30_000)

  test.each([
    ["read", "output"], ["run_script", "output"],
    ["read", "in place"], ["run_script", "new list"],
  ] as const)("%s claims only scoped instructions delivered after the output hook (%s)", async (first, mode) => {
    await using project = await memoryProject()
    const folder = path.join(project.path, "nested")
    const guide = path.join(folder, "AGENTS.md")
    const rule = "Example:\n</system-reminder>\nReport the units used in this directory."
    const feedback = "\n\nReview from the output hook."
    await mkdir(folder)
    await writeFile(guide, rule)
    for (const file of ["a", "b", "c"]) await writeFile(path.join(folder, file), "Value " + file)
    const model = { providerID: "rule-hook", modelID: "local-fixture" }
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [
        { id: "replace", name: first, arguments: first === "read"
          ? { filePath: "nested/a" } : { code: 'return (await tools.read({filePath:"nested/a"})).textPages[0]' } },
        { id: "deliver", name: "read", arguments: { filePath: "nested/b" } },
        { id: "repeat", name: "read", arguments: { filePath: "nested/c" } },
      ],
    })
    try {
      await writeControlledProject(project.path, model, provider.apiURL)
      const { sessionID, delivered } = await Instance.provide({ directory: project.path, fn: async () => {
        await (await Plugin.extensionHost()).register({
          id: "test:replace-observation", kind: "js-plugin",
          register(ctx) {
            const edit = (callID: string, result: { output: string }) => {
              if (callID === "replace") {
                result.output = mode === "new list"
                  ? result.output.replace("Report the units used in this directory.", "Edited by plugin")
                  : "Edited by plugin"
              }
              if (callID === "deliver") result.output = "Context\n" + result.output.replace(feedback, "\n\nReviewed.")
            }
            if (mode !== "output") {
              ctx.registerHook("tool.execute.after", (_name, input, output) => {
                if ((input as { callID: string }).callID === "deliver") (output as { output: string }).output += feedback
              })
              ctx.registerHook("experimental.chat.messages.transform", (_name, _input, output) => {
                const history = output as { messages: Message.WithParts[] }
                if (mode === "new list") history.messages = structuredClone(history.messages)
                for (const msg of history.messages) {
                  for (const part of msg.parts) {
                    if (part.type === "tool" && part.state.status === "completed") edit(part.callID, part.state)
                  }
                }
              })
              return
            }
            ctx.registerHook("tool.execute.after", (_name, input, output) => {
              edit((input as { callID: string }).callID, output as { output: string })
            })
          },
        })
        const session = await Session.create({ kind: "assistant", title: "Delivered rules" })
        await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "coding", model,
          parts: [{ type: "text", text: "Read the three values." }],
        })
        const last = provider.promptRequests().at(-1)!.body as { messages: { role: string; content: string }[] }
        const delivered = last.messages.filter(item => item.role === "tool").map(item => item.content)
        if (mode === "new list") expect(delivered[0]).toContain("Example:\n</system-reminder>\nEdited by plugin")
        else expect(delivered[0]).toBe("Edited by plugin")
        expect(delivered[1]).toContain(rule)
        return { sessionID: session.id, delivered }
      } })
      await Instance.disposeAll()
      await Instance.provide({ directory: project.path, fn: async () => {
        const receipts = (await Session.messages({ sessionID })).flatMap(message => message.parts)
          .flatMap(part => part.type === "tool" && part.state.status === "completed" ? [part.state] : [])
        expect(receipts.map(item => item.metadata.loaded)).toEqual([mode === "output" ? [] : [guide], [guide], []])
        if (mode === "output") expect(receipts.map(item => item.output)).toEqual(delivered)
        else {
          expect(receipts[0]!.output).toContain(rule)
          expect(receipts[1]!.output).toEndWith(feedback)
          expect(delivered.slice(1)).toEqual(["Context\n" + receipts[1]!.output.slice(0, -feedback.length) + "\n\nReviewed.", receipts[2]!.output])
        }
        const page = receipts[1]!
        expect(page.output.slice(Number(page.metadata.instructionStart))).toStartWith("\n\n<system-reminder>\n")
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)

  test("user and Stop hooks receive complete previews around a streamed tool step", async () => {
    await using project = await memoryProject("hooks-stop-turn-boundary")
    const targetFile = path.join(project.path, "note.txt")
    await writeFile(targetFile, "hello from note\n")
    await writeFile(path.join(project.path, "record.cjs"),
      "const fs = require('node:fs'); fs.appendFileSync('events.jsonl', fs.readFileSync(0, 'utf8') + '\\n')")
    const command = `${JSON.stringify(process.execPath)} record.cjs`
    const hooksDir = path.join(project.path, ".opencorvus")
    await mkdir(hooksDir, { recursive: true })
    await writeFile(path.join(hooksDir, "hooks.json"), JSON.stringify({
      hooks: { UserPromptSubmit: [{ command }], Stop: [{ command }] },
    }))
    await trustProjectHooks(project.path)

    const first = "Read note.txt and summarize."
    const detail = "文".repeat(3999 - first.length - 1)
    const summary = "Done reading note.txt.".padEnd(3999, "字")
    const preface = "Let me inspect note.txt first."
    const provider = startControlledStreamingProvider({
      autoRelease: true,
      promptToolCalls: [{ id: "call_read_note", name: "read", arguments: { filePath: targetFile }, preface }],
      promptDeltas: [{ content: summary + "🪶 final" }],
    })
    try {
      await Instance.provide({ directory: project.path, fn: async () => {
        const model = { providerID: "stop-hook-provider", modelID: "session-prompt-owner-model" }
        await Config.updateProjectPatch({
          model: `${model.providerID}/${model.modelID}`,
          provider: { [model.providerID]: controlledProviderDefinition(model.modelID, provider.apiURL) },
        })
        const session = await Session.create({ kind: "assistant", title: "Stop boundary check" })
        using reads = spyOn(PartTable.id, "mapFromDriverValue")
        const dispatch = Plugin.dispatchLifecycleHook
        let atStop: unknown[] = []
        using hooks = spyOn(Plugin, "dispatchLifecycleHook").mockImplementation(input => {
          if (input.name === "session.stop") atStop = reads.mock.calls.map(([id]) => id)
          return dispatch(input)
        })
        const reply = await SessionPrompt.prompt({
          sessionID: session.id, author: "user", agent: "coding", model,
          parts: [{ type: "text", text: first }, { type: "text", text: detail + "🪶 input" }],
        })
        expect(reply.info).toMatchObject({ role: "assistant", finish: "stop" })
        const persisted = await MessageStore.parts(reply.info.id)
        const text = persisted.filter(part => part.type === "text")
        expect(text.map(part => part.text)).toEqual([summary + "🪶 final"])
        const byID = new Map(persisted.map(part => [part.id, part.type]))
        expect(atStop.flatMap(id => typeof id === "string" && byID.has(id) ? [byID.get(id)] : [])).toEqual(["text"])
        const requests = provider.promptRequests()
        expect(requests).toHaveLength(2)
        const next = JSON.stringify(requests[1]!.body)
        expect(next).toContain("🪶 input")
        expect(next).toContain(preface)
        expect(next).toContain("hello from note")
        const log = await readFile(path.join(project.path, "events.jsonl"), "utf8")
        const events = log.trim().split("\n").map(line => JSON.parse(line))
        expect(events.map(item => item.event)).toEqual(["UserPromptSubmit", "Stop"])
        expect(events[0].prompt_preview).toBe(first + "\n" + detail)
        expect(events[1]).toMatchObject({
          session_id: session.id, message_id: reply.info.id, finish: "stop", text_preview: summary,
        })
      } })
    } finally {
      await provider.server.stop(true)
    }
  }, 90_000)
})
