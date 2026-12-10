import { afterEach, describe, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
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
})
