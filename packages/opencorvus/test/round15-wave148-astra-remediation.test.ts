import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import yargs from "yargs"
import { TextDecodingError } from "@opencorvus-ai/util/text-decoding"
import { PrimaryAssistantRegistry } from "../src/agent/primary-assistant-registry"
import { executionOptions } from "../src/cli/cmd/run"
import { assertValidCliBooleanFlags, executionInvocation } from "../src/cli/run-error"
import { ConfigCandidateValidationError } from "../src/config/candidate-error"
import { validateConfigCandidate } from "../src/config/candidate-validation"
import { Config } from "../src/config/config"
import { FileTime } from "../src/file/time"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { toolFailureCauseFromUnknown } from "../src/session/tool-failure-cause"
import { ApplyPatchTool } from "../src/tool/apply_patch"
import { detectLineEnding } from "../src/tool/edit"
import { SearchCodeTool } from "../src/tool/grep"
import { Tool } from "../src/tool/tool"
import { replaceEditSpan } from "../src/util/replace-exact"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Round 15 Wave 148 — Astra Slices BI/BJ remediation contracts", () => {
  test("BI-01: apply_patch Delete File requires a current FileTime observation even after cache reset", async () => {
    await using project = await memoryProject("r15-bi01-delete-guard")
    const targetFile = path.join(project.path, "external-delete.txt")
    await fs.writeFile(targetFile, "original\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BI-01 Delete Guard" })
        const applyPatch = await ApplyPatchTool.init()
        const ctx = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: {
            kind: "conversation" as const,
            directory: Instance.directory,
            projectID: Instance.project.id,
            sessionID: session.id,
          },
          executionSurface: Tool.executionSurface(["apply_patch"], []),
        }
        const deletePatch = ["*** Begin Patch", "*** Delete File: external-delete.txt", "*** End Patch"].join("\n")

        // Simulate cold restart (empty FileTime cache) after external replacement: delete must refuse and preserve bytes.
        await fs.writeFile(targetFile, "operator replaced all of this\nunique data\n", "utf8")
        await expect(applyPatch.execute({ patchText: deletePatch }, ctx)).rejects.toThrow("must read file")
        expect(await fs.readFile(targetFile, "utf8")).toBe("operator replaced all of this\nunique data\n")

        // After reading the current bytes, delete succeeds cleanly.
        FileTime.read(session.id, targetFile, await fs.readFile(targetFile))
        const result = await applyPatch.execute({ patchText: deletePatch }, ctx)
        expect(result.title).toContain("D external-delete.txt")
        expect(await fs.stat(targetFile).catch((err: NodeJS.ErrnoException) => err.code)).toBe("ENOENT")
      },
    })
  }, 30_000)

  test("BJ-01: default_agent schema, candidate validation, and registry reject hidden roles consistently", async () => {
    for (const hiddenRole of ["chat", "control", "mission", "work"]) {
      const parsed = Config.Info.safeParse({ default_agent: hiddenRole })
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(parsed.error.issues[0]?.path).toEqual(["default_agent"])
      }
      await expect(
        validateConfigCandidate({
          config: { default_agent: hiddenRole } as unknown as Config.Info,
          root: "config",
          providerScope: "global",
        }),
      ).rejects.toBeInstanceOf(ConfigCandidateValidationError)
      await expect(
        PrimaryAssistantRegistry.defaultID({ config: { default_agent: hiddenRole } as unknown as Config.Info }),
      ).rejects.toBeInstanceOf(ConfigCandidateValidationError)
    }

    expect(Config.Info.safeParse({ default_agent: "coding" }).success).toBe(true)
    expect(Config.Info.safeParse({ command: { custom: { template: "hi", agent: "chat" } } }).success).toBe(true)
  })

  test("BI-04: search_code matches whole-line regex anchors across LF, CRLF, and bare CR files in content and count modes", async () => {
    await using project = await memoryProject("r15-bi04-line-endings")
    await fs.writeFile(path.join(project.path, "lines-lf.txt"), "a\nBETA\nBETA\nc\n", "utf8")
    await fs.writeFile(path.join(project.path, "lines-crlf.txt"), "a\r\nBETA\r\nBETA\r\nc\r\n", "utf8")
    await fs.writeFile(path.join(project.path, "lines-cr.txt"), "a\rBETA\rBETA\rc\r", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "BI-04 Search Line Endings" })
        const searchCode = await SearchCodeTool.init()
        const ctx = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          metadata() {},
          executionAuthority: {
            kind: "conversation" as const,
            directory: Instance.directory,
            projectID: Instance.project.id,
            sessionID: session.id,
          },
          executionSurface: Tool.executionSurface(["search_code"], []),
        }

        const contentRes = await searchCode.execute(
          { pattern: "^BETA$", include: "lines-*.txt", output_mode: "content" },
          ctx,
        )
        expect(contentRes.metadata.matches).toBe(6)
        expect(contentRes.output).toContain("lines-lf.txt")
        expect(contentRes.output).toContain("lines-crlf.txt")
        expect(contentRes.output).toContain("lines-cr.txt")
        expect(contentRes.output).toContain("Line 2: BETA")
        expect(contentRes.output).toContain("Line 3: BETA")

        const countRes = await searchCode.execute(
          { pattern: "^BETA$", include: "lines-*.txt", output_mode: "count" },
          ctx,
        )
        expect(countRes.metadata.matches).toBe(6)
        expect(countRes.output).toContain("Found 6 matches across 3 files")
        expect(countRes.output).toContain("lines-cr.txt: 2")
        expect(countRes.output).toContain("lines-crlf.txt: 2")
        expect(countRes.output).toContain("lines-lf.txt: 2")
      },
    })
  }, 30_000)

  test("BI-05: detectLineEnding and replaceEditSpan preserve standalone CR endings identically to apply_patch", () => {
    expect(detectLineEnding("a\rb\rc\r")).toBe("\r")
    expect(detectLineEnding("a\r\nb\r\n")).toBe("\r\n")
    expect(detectLineEnding("a\nb\n")).toBe("\n")

    expect(replaceEditSpan("a\rb\rc\r", "b", "line1\nline2", "\r")).toBe("a\rline1\rline2\rc\r")
    expect(replaceEditSpan("a\rb\rc", "b\nc", "B\nC", "\r")).toBe("a\rB\rC")
    expect(replaceEditSpan("a\rb\rc", "c", "c1\nc2", "\r")).toBe("a\rb\rc1\rc2")
    expect(replaceEditSpan("a\r\nb\r\nc\r\n", "b", "x\ny", "\r\n")).toBe("a\r\nx\r\ny\r\nc\r\n")
  })

  test("BI-06: toolFailureCauseFromUnknown preserves TextDecodingError INVALID_TEXT_ENCODING metadata", () => {
    const cause = toolFailureCauseFromUnknown({
      error: new TextDecodingError("utf-8", new TypeError("invalid byte sequence")),
      originSite: "tool:edit",
      classification: "tool-execution",
      data: { toolName: "edit" },
    })
    expect(cause.name).toBe("TextDecodingError")
    expect(cause.data).toMatchObject({
      toolName: "edit",
      canonical_error_metadata: {
        code: "INVALID_TEXT_ENCODING",
        encoding: "utf-8",
      },
    })
  })

  test("BJ-02 & BJ-04: CLI strict boolean validation covers session selectors and executionInvocation respects --json false", () => {
    expect(() => assertValidCliBooleanFlags(["run", "hi", "--fork=tru"])).toThrow(
      'Invalid --fork value "tru": must be true or false',
    )
    expect(() => assertValidCliBooleanFlags(["run", "hi", "--fork", "--no-fork"])).toThrow(
      "Conflicting --fork values: specify true or false, not both",
    )
    expect(() => assertValidCliBooleanFlags(["run", "hi", "--continue=bogus"])).toThrow(
      'Invalid --continue value "bogus": must be true or false',
    )
    expect(() => assertValidCliBooleanFlags(["run", "hi", "--last=nope"])).toThrow(
      'Invalid --last value "nope": must be true or false',
    )
    expect(() => assertValidCliBooleanFlags(["run", "hi", "--worktree=yes"])).toThrow(
      'Invalid --worktree value "yes": must be true or false',
    )
    const args = ["run", "hi", "--continue", "--fork", "--worktree=true"]
    assertValidCliBooleanFlags(args)
    const parsed = executionOptions(yargs(args.slice(1)).exitProcess(false)).parseSync()
    expect(parsed).toMatchObject({ continue: true, fork: true, worktree: true })

    expect(executionInvocation(["config", "get", "--dir", "B", "--json", "false"]).json).toBe(false)
    expect(executionInvocation(["config", "get", "--dir", "B", "--json=false"]).json).toBe(false)
    expect(executionInvocation(["config", "get", "--dir", "B", "--no-json"]).json).toBe(false)
    expect(executionInvocation(["config", "get", "--dir", "B", "--json", "true"]).json).toBe(true)
    expect(executionInvocation(["config", "get", "--dir", "B", "--json"]).json).toBe(true)
  })
})
