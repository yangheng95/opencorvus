import { afterEach, describe, expect, test } from "bun:test"
import path from "node:path"
import type { McpServer } from "@agentclientprotocol/sdk"
import type { OpenCorvusClient } from "@opencorvus-ai/sdk"
import { ACPSessionManager } from "../src/acp/session"
import { Instance } from "../src/project/instance"
import { normalizeCommitMessage, streamCommitMessage } from "../src/project/vcs-commit-message"
import { Pty } from "../src/pty"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 36 PTY cwd matching, ACP session snapshot isolation, and VCS commit message hardening", () => {
  test("Pty.projectCwd matches case-variant Windows paths and rejects sibling directories outside the project", async () => {
    await using project = await memoryProject("r36-pty-cwd")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const canonical = Instance.directory
        const variant =
          process.platform === "win32"
            ? `${canonical[0]!.toLowerCase() === canonical[0] ? canonical[0]!.toUpperCase() : canonical[0]!.toLowerCase()}${canonical.slice(1)}`
            : `${canonical}/`
        expect(Pty.projectCwd(variant)).toBe(canonical)
        expect(() => Pty.projectCwd(path.dirname(canonical))).toThrow("PTY cwd must match current project directory")
      },
    })
  })

  test("ACPSessionManager.snapshot and restore deeply isolate nested mcpServers fields", async () => {
    const fakeSdk = {
      session: {
        create: async () => ({ data: { id: "ses_r36_acp" } }),
      },
    } as unknown as OpenCorvusClient
    const manager = new ACPSessionManager(fakeSdk)
    const servers = [
      {
        name: "remote",
        type: "http",
        url: "https://mcp.example.test",
        headers: [{ name: "Authorization", value: "Bearer initial-token" }],
      },
    ] as unknown as McpServer[]

    const created = await manager.create("/repo", servers, { providerID: "openai", modelID: "gpt-5" }, "build")
    const snap = manager.snapshot(created.id)
    expect(snap).toBeDefined()

    // Mutate nested headers on live state and verify snapshot remains untouched.
    const liveServer = created.mcpServers[0] as unknown as { headers: Array<{ name: string; value: string }> }
    liveServer.headers[0]!.value = "Bearer mutated-live"
    const snapServer = snap!.mcpServers[0] as unknown as { headers: Array<{ name: string; value: string }> }
    expect(snapServer.headers[0]!.value).toBe("Bearer initial-token")

    // Restore from snapshot and verify live state recovers original nested values cleanly.
    manager.restore(created.id, snap)
    const restored = manager.get(created.id)
    const restoredServer = restored.mcpServers[0] as unknown as { headers: Array<{ name: string; value: string }> }
    expect(restoredServer.headers[0]!.value).toBe("Bearer initial-token")
  })

  test("normalizeCommitMessage strips case-insensitive/unclosed think blocks and preserves UTF-16 surrogate pairs, and streamCommitMessage honors pre-aborted signals", async () => {
    expect(normalizeCommitMessage("<THINK>\ninternal notes\n</THINK>\n\"fix: harden parser\"\nbody")).toBe(
      "fix: harden parser",
    )
    expect(normalizeCommitMessage("feat: clean subject\n<think>unclosed reasoning tail")).toBe("feat: clean subject")
    expect(normalizeCommitMessage("<think>unclosed only reasoning")).toBe("")

    // Place a 2-unit surrogate pair emoji right across the 160-unit boundary (index 159..160).
    const boundaryInput = `${"a".repeat(159)}😀tail`
    const normalized = normalizeCommitMessage(boundaryInput)
    expect(normalized).toBe("a".repeat(159))
    expect(normalized.length).toBe(159)

    const controller = new AbortController()
    const abortReason = new DOMException("Pre-aborted commit message", "AbortError")
    controller.abort(abortReason)
    let caught: unknown
    try {
      await streamCommitMessage({ signal: controller.signal })
    } catch (error) {
      caught = error
    }
    expect(caught).toBe(abortReason)
  })
})
