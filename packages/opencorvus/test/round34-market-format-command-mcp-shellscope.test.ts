import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { Command } from "../src/command"
import { Config } from "../src/config/config"
import { Format } from "../src/format"
import { materializeMcpToolResult } from "../src/mcp/materialize"
import { canonicalShellScope } from "../src/permission/shell-scope"
import { Instance } from "../src/project/instance"
import { SkillMarket } from "../src/skill/market"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

const originalFetch = globalThis.fetch

afterEach(async () => {
  globalThis.fetch = originalFetch
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 34 skill market, formatter, command, MCP materialization, and shell scope hardening", () => {
  test("SkillMarket cancels non-2xx bodies, bounds oversized JSON streams, and computes code-point deterministic SHA-256", async () => {
    let non2xxCancelled = false
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("upstream error body"))
          },
          cancel() {
            non2xxCancelled = true
          },
        }),
        { status: 503 },
      )) as unknown as typeof fetch

    await expect(SkillMarket.search({ query: "bounded", limit: 5 })).rejects.toMatchObject({
      name: "SkillMarketUpstreamError",
      data: { operation: "search", status: 503 },
    })
    expect(non2xxCancelled).toBe(true)

    let oversizedCancelled = false
    let pulls = 0
    const chunk = new Uint8Array(512 * 1024).fill(97)
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1
            controller.enqueue(chunk)
          },
          cancel() {
            oversizedCancelled = true
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      )) as unknown as typeof fetch

    await expect(SkillMarket.search({ query: "oversized", limit: 5 })).rejects.toMatchObject({
      name: "SkillMarketUpstreamError",
      data: { operation: "search", message: "Skill Market search response exceeded 2097152 bytes." },
    })
    expect(oversizedCancelled).toBe(true)
    expect(pulls).toBeLessThanOrEqual(6)

    const bundleFiles = [
      { path: "a.md", contents: "lower\n" },
      { path: "_b.md", contents: "underscore\n" },
      { path: "SKILL.md", contents: "# Skill\n" },
      { path: "B.md", contents: "upper\n" },
    ]
    globalThis.fetch = (async () => Response.json({ files: bundleFiles })) as unknown as typeof fetch
    const downloaded = await SkillMarket.download("owner/repo/skill")
    // Strict UTF-16/ASCII code-point order: "B.md" (66) < "SKILL.md" (83) < "_b.md" (95) < "a.md" (97)
    const expectedHash = createHash("sha256")
      .update("B.md\0upper\n\0")
      .update("SKILL.md\0# Skill\n\0")
      .update("_b.md\0underscore\n\0")
      .update("a.md\0lower\n\0")
      .digest("hex")
    expect(downloaded.hash).toBe(expectedHash)
  })

  test("Format.file preserves literal $ replacement tokens, replaces all $FILE occurrences, and matches uppercase extensions", async () => {
    await using project = await memoryProject("r34-format")
    const receiptPath = path.join(project.path, "formatter-receipt.json")
    const scriptPath = path.join(project.path, "record-args.cjs")
    const targetFile = path.join(project.path, "price$$1$&a.TS")
    await writeFile(
      scriptPath,
      `require("node:fs").writeFileSync(${JSON.stringify(receiptPath)}, JSON.stringify(process.argv.slice(2)), "utf8");\n`,
      "utf8",
    )
    await writeFile(targetFile, "export const x = 1\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({
          formatter: {
            custom_ts: {
              command: [process.execPath, scriptPath, "$FILE", "dup:$FILE"],
              extensions: [".ts"],
            },
          },
        })
        await Format.file(targetFile, { kind: "host", cwd: project.path })
      },
    })

    const received = JSON.parse(await readFile(receiptPath, "utf8")) as string[]
    expect(received).toEqual([targetFile, `dup:${targetFile}`])
  })

  test("Command.hints sorts placeholders numerically and default templates expand worktrees containing $ verbatim", async () => {
    expect(Command.hints("Run $10 then $2 then $1 with $ARGUMENTS...HEAD and $2. Budget $0.00 in $ARGUMENTS_TOTAL")).toEqual([
      "$1",
      "$2",
      "$10",
      "$ARGUMENTS",
    ])
    expect(Command.hints("$ARGUMENTS中第 $01 个")).toEqual(["$01", "$ARGUMENTS"])

    const parentDir = await mkdtemp(path.join(os.tmpdir(), "oc-r34-cmd-"))
    const dollarDir = path.join(parentDir, "work$$dir$&1")
    await mkdir(dollarDir, { recursive: true })
    execFileSync("git", ["init"], { cwd: dollarDir, stdio: "ignore" })
    try {
      await Instance.provide({
        directory: dollarDir,
        fn: async () => {
          expect(Instance.worktree).toContain("work$$dir$&1")
          const initCmd = (await Command.list()).find(command => command.name === Command.Default.INIT)
          expect(initCmd).toMatchObject({
            source: "command", hints: ["$ARGUMENTS"],
            template: expect.stringContaining(`located in ${Instance.worktree}`),
          })
        },
      })
    } finally {
      await Instance.disposeAll()
      await rm(parentDir, { recursive: true, force: true })
    }
  })

  test("materializeMcpToolResult handles omitted content arrays and cyclic/BigInt structuredContent safely", async () => {
    const omittedContent = await materializeMcpToolResult({
      projectID: "prj_r34",
      result: { structuredContent: { ok: true, count: 5 } } as unknown as CallToolResult,
    })
    expect(omittedContent.text).toBe('{"ok":true,"count":5}')
    expect(omittedContent.attachments).toEqual([])

    const cyclic: Record<string, unknown> = { count: 7n }
    cyclic.self = cyclic
    const cyclicResult = await materializeMcpToolResult({
      projectID: "prj_r34",
      result: { content: [], structuredContent: cyclic } as unknown as CallToolResult,
    })
    expect(cyclicResult.text).toContain('"count":"7n"')
    expect(cyclicResult.text).toContain("[Circular]")
  })

  test("canonicalShellScope preserves leading flags before subcommands in argument_sha256 and strips trailing FQDN dots", async () => {
    const scopeVerbose = await canonicalShellScope({
      command: "git -v commit -m hi",
      shell: "/bin/bash",
      workingDirectory: "/repo",
    })
    const scopeNoPager = await canonicalShellScope({
      command: "git --no-pager commit -m hi",
      shell: "/bin/bash",
      workingDirectory: "/repo",
    })
    const expectedVerboseHash = createHash("sha256")
      .update(JSON.stringify(["-v", "-m", "hi"]))
      .digest("hex")
    const expectedNoPagerHash = createHash("sha256")
      .update(JSON.stringify(["--no-pager", "-m", "hi"]))
      .digest("hex")

    expect(scopeVerbose.commands).toEqual([
      { executable: "git", subcommand: ["commit"], argument_sha256: expectedVerboseHash },
    ])
    expect(scopeNoPager.commands).toEqual([
      { executable: "git", subcommand: ["commit"], argument_sha256: expectedNoPagerHash },
    ])

    const trailingDot = await canonicalShellScope({
      command: "curl https://example.com./api",
      shell: "/bin/bash",
      workingDirectory: "/repo",
    })
    const canonicalHost = await canonicalShellScope({
      command: "curl https://example.com/api",
      shell: "/bin/bash",
      workingDirectory: "/repo",
    })
    expect(trailingDot.endpoints).toEqual(["https://example.com:443/api"])
    expect(trailingDot.endpoints).toEqual(canonicalHost.endpoints)
  })
})
