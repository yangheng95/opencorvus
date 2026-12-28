import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import yargs from "yargs"
import type { SessionMessageResponse } from "@opencorvus-ai/sdk"
import { acpCompactionResponse, acpPromptResponse } from "@/acp/prompt-response"
import { Message } from "@/session/message"
import { Vcs } from "@/project/vcs"
import { Instance } from "@/project/instance"
import { validateConfigModelReferences } from "@/config/model-reference-validation"
import { ConfigCandidateValidationError } from "@/config/candidate-error"
import { namedErrorStatus } from "@/server/error-handler"
import { ProtectedProjectMemoryError } from "@/memory/project/contracts"
import { panelLeafActionSchemaForAgent } from "@/panel/capability"
import { SessionImportRolloutCommand } from "@/cli/cmd/session-history"
import { isJsonRun } from "@/cli/run-error"

async function runGit(cwd: string, args: string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${code}): ${stderr || stdout}`)
  }
  return stdout
}

function abortedAssistantReply(sessionID: string, inputMessageID: string): SessionMessageResponse {
  return {
    info: {
      id: "msg_aborted_reply",
      sessionID,
      parentID: inputMessageID,
      acceptedInputMessageIDs: [inputMessageID],
      role: "assistant",
      author: "coding",
      agent: "coding",
      providerID: "mock",
      modelID: "stream",
      path: { cwd: "/tmp/proj", root: "/tmp/proj" },
      time: { created: 10, completed: 20 },
      finish: "error",
      error: new Message.AbortedError({ message: "session aborted" }).toObject(),
      cost: 0,
      orderKey: "ord_1",
      tokens: { total: 14, input: 10, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
    },
    parts: [],
  }
}

describe("Round 18 Slices BU-BV backend remediation contracts", () => {
  test("BV-01: ACP resolves cancelled stopReason from canonical aborted reply even when abort endpoint returned 409", () => {
    const sessionID = "ses_acp_bv01"
    const inputMessageID = "msg_acp_bv01"
    const settledAbort = abortedAssistantReply(sessionID, inputMessageID)
    const cancellation = {
      disposition: "pending" as const,
      status: 409,
      error: { name: "TaskCancellationIncompleteError", data: { message: "inactive timed out after 5000ms" } },
    }

    const fromConflict = acpPromptResponse({
      sessionID,
      inputMessageID,
      response: {
        error: {
          name: "PublicSessionPromptIdentityConflictError",
          data: { sessionID, messageID: inputMessageID },
        },
        response: { status: 409 },
      },
      messages: [settledAbort],
      cancellation,
    })
    expect(fromConflict.stopReason).toBe("cancelled")
    expect(fromConflict.usage?.totalTokens).toBe(14)

    let structuredError: unknown
    try {
      acpPromptResponse({
        sessionID,
        inputMessageID,
        response: {
          error: { name: "PublicSessionExecutionBusyError", data: { message: "busy" } },
          response: { status: 409 },
        },
        messages: [],
        cancellation,
      })
    } catch (error) {
      structuredError = error
    }
    expect(structuredError).toMatchObject({
      code: -32603,
      data: {
        sessionID,
        inputMessageID,
        abortStatus: 409,
        cancellationError: cancellation.error,
      },
    })

    const compactedCancelled = acpCompactionResponse({
      sessionID,
      response: { data: false },
      cancellation: { disposition: "cancelled" },
    })
    expect(compactedCancelled.stopReason).toBe("cancelled")
  })

  test("BV-02: Vcs.stashApply with pop preserves distinct staged-only and working-tree versions losslessly", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "oc-r18-bv02-"))
    try {
      await runGit(repo, ["init", "-b", "main"])
      await runGit(repo, ["config", "core.autocrlf", "false"])
      await runGit(repo, ["config", "user.email", "round18@opencorvus.local"])
      await runGit(repo, ["config", "user.name", "Round 18"])
      await fs.writeFile(path.join(repo, "base.txt"), "one\n", "utf8")
      await runGit(repo, ["add", "base.txt"])
      await runGit(repo, ["commit", "-m", "initial"])

      await fs.writeFile(path.join(repo, "base.txt"), "BV-index-only\n", "utf8")
      await runGit(repo, ["add", "base.txt"])
      await fs.writeFile(path.join(repo, "base.txt"), "BV-worktree-only\n", "utf8")

      const result = await Instance.provide({
        directory: repo,
        fn: async () => {
          await Vcs.stashPush({ message: "bv-mixed" })
          const stashes = await Vcs.stashes()
          expect(stashes.length).toBe(1)
          const applied = await Vcs.stashApply({
            ref: stashes[0]!.ref,
            expectedOid: stashes[0]!.oid,
            pop: true,
          })
          const remaining = await Vcs.stashes()
          return { applied, remaining }
        },
      })

      expect(result.remaining).toEqual([])
      expect(result.applied.staged).toBe(1)
      expect(result.applied.modified).toBe(1)
      const indexed = await runGit(repo, ["show", ":base.txt"])
      const worktree = await fs.readFile(path.join(repo, "base.txt"), "utf8")
      expect(indexed).toBe("BV-index-only\n")
      expect(worktree).toBe("BV-worktree-only\n")
    } finally {
      await Instance.disposeAll().catch(() => undefined)
      await fs.rm(repo, { recursive: true, force: true })
    }
  }, 60_000)

  test("BV-03: validateConfigModelReferences rejects enabled Feishu missing verification token before persistence and accepts valid or disabled configs", async () => {
    const previousToken = process.env.FEISHU_VERIFICATION_TOKEN
    delete process.env.FEISHU_VERIFICATION_TOKEN
    try {
      let thrown: unknown
      try {
        await validateConfigModelReferences(
          {
            channel: {
              feishu: {
                enabled: true,
                webhookHost: "127.0.0.1",
                webhookPort: 0,
                webhookPath: "/bv",
              },
            },
          },
          "config",
          "project",
        )
      } catch (error) {
        thrown = error
      }
      expect(ConfigCandidateValidationError.isInstance(thrown)).toBe(true)
      expect((thrown as { data?: { message?: string } }).data?.message).toContain("FEISHU_VERIFICATION_TOKEN")

      expect(
        await validateConfigModelReferences(
          {
            channel: {
              feishu: {
                enabled: false,
                webhookHost: "127.0.0.1",
                webhookPort: 0,
                webhookPath: "/bv",
              },
            },
          },
          "config",
          "project",
        ),
      ).toBe(true)

      expect(
        await validateConfigModelReferences(
          {
            channel: {
              feishu: {
                enabled: true,
                webhookHost: "127.0.0.1",
                webhookPort: 0,
                webhookPath: "/bv",
                verificationToken: "bv-secret-token",
              },
            },
          },
          "config",
          "project",
        ),
      ).toBe(true)

      process.env.FEISHU_VERIFICATION_TOKEN = "bv-env-token"
      expect(
        await validateConfigModelReferences(
          {
            channel: {
              feishu: {
                enabled: true,
                webhookHost: "127.0.0.1",
                webhookPort: 0,
                webhookPath: "/bv",
              },
            },
          },
          "config",
          "project",
        ),
      ).toBe(true)
    } finally {
      if (previousToken === undefined) delete process.env.FEISHU_VERIFICATION_TOKEN
      else process.env.FEISHU_VERIFICATION_TOKEN = previousToken
    }
  })

  test("BV-04: ProtectedProjectMemoryError maps to HTTP 403 in the canonical server error status map", () => {
    const err = new ProtectedProjectMemoryError({
      fileID: "mem_protected_bv04",
      code: "protected_project_memory",
      message: "Project memory ledger file mem_protected_bv04 is read-only",
    })
    expect(namedErrorStatus(err)).toBe(403)
  })

  test("BU-04: session import-rollout parses sessionID, file, --json, and --dir", () => {
    const parsed = yargs()
      .exitProcess(false)
      .strict()
      .command({ ...SessionImportRolloutCommand, handler() {} })
      .fail((message, error) => {
        throw error ?? new Error(message)
      })
      .parseSync(["import-rollout", "ses_target_123", "rollout.jsonl", "--json", "--dir", "/tmp/project"])
    expect(parsed.sessionID).toBe("ses_target_123")
    expect(parsed.file).toBe("rollout.jsonl")
    expect(parsed.json).toBe(true)
    expect(parsed.dir).toBe("/tmp/project")
  })

  test("BU-05: panel create_task directory description documents caller-project ownership constraints", () => {
    const schema = panelLeafActionSchemaForAgent("create_task", "mission") as {
      shape?: { directory?: { description?: string } }
    }
    const description = schema.shape?.directory?.description ?? ""
    expect(description).toContain("caller project")
    expect(description).toContain("different project are rejected")
  })

  test("BV-07: CLI pre-parse JSON error protocol matches per-subcommand option declarations", () => {
    expect(isJsonRun(["session", "list", "--format", "json"])).toBe(true)
    expect(isJsonRun(["--log-level", "INFO", "session", "list", "--format", "json", "--max-count", "bad"])).toBe(true)
    expect(isJsonRun(["session", "rollout", "ses_x", "--json"])).toBe(true)
    expect(isJsonRun(["session", "import-rollout", "ses_x", "out.jsonl", "--json"])).toBe(true)
    expect(isJsonRun(["agent", "list", "--json"])).toBe(true)
    expect(isJsonRun(["mcp", "scan", "--json"])).toBe(true)
    expect(isJsonRun(["db", "doctor", "--json"])).toBe(true)
    expect(isJsonRun(["mcp", "list", "--json"])).toBe(false)
    expect(isJsonRun(["--log-level", "INFO", "mcp", "list", "--json", "--badflag"])).toBe(false)
    expect(isJsonRun(["session", "list", "--json"])).toBe(false)
    expect(isJsonRun(["session", "delete", "bad", "--format", "json"])).toBe(false)
    expect(isJsonRun(["db", "reset", "--json"])).toBe(false)
  })
})
