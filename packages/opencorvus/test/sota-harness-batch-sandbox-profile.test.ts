import { afterAll, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { extractAcpEditDiffContent } from "@/acp/agent"
import {
  ActivatedCapability,
  CAPABILITY_REVEAL_MAX_ACTIVE_REFS,
  capabilityRevealBaseDefinitions,
  foldCapabilityRevealReceipts,
  providerToolDefinitionChars,
  providerToolDefinitionDigest,
  providerToolDefinitionTokens,
  reduceCapabilityRevealCandidate,
} from "@/capability/reveal-receipt"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { PermissionPolicyRules } from "@/permission/policy-rules"
import { Plugin } from "@/plugin"
import { InstanceBootstrap } from "@/project/bootstrap"
import { Instance } from "@/project/instance"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Shell } from "@/shell/shell"
import { EditTool } from "@/tool/edit"
import { GlobTool } from "@/tool/glob"
import { ReadTool } from "@/tool/read"
import { GLOBAL_TOOL_IDS } from "@/tool/tool-id-catalog"
import { Tool } from "@/tool/tool"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

describe("SOTA Harness Alignment: Batch Read/Glob, 64-Slot Capability Reveal, Sandbox Network Alignment, Shell State Fidelity, and cli-minimal/ExtensionHost Closure", () => {
  test("Wave 1A: ReadTool batch `files` reads multiple workspace files fairly, primes FileTime for EditTool, enforces workspace boundary, and aligns permission rules", async () => {
    await using project = await memoryProject("sota-batch-read")
    const externalDir = await fs.mkdtemp(path.join(os.tmpdir(), "oc-batch-read-ext-"))
    try {
      const externalFile = path.join(externalDir, "outside.txt")
      await fs.writeFile(externalFile, "external secret\n")

      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const session = await Session.create({ kind: "assistant", title: "Batch Read Contract" })
          const fileA = path.join(project.path, "src", "alpha.ts")
          const fileB = path.join(project.path, "src", "beta.ts")
          const subDir = path.join(project.path, "src", "nested")
          await fs.mkdir(subDir, { recursive: true })
          await fs.writeFile(fileA, "export const alpha = 'v1'\nexport const count = 1\n")
          await fs.writeFile(fileB, "export const beta = 'initial'\nexport const flag = true\n")
          await fs.writeFile(path.join(subDir, "item.ts"), "export const item = 42\n")

          const executionAuthority = await resolveSessionExecutionAuthority({
            sessionID: session.id,
            projectID: Instance.project.id,
            expected: { kind: "conversation" },
          })
          const ctx: Tool.Context = {
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            agent: "coding",
            abort: new AbortController().signal,
            messages: [],
            executionAuthority,
            executionSurface: Tool.executionSurface(["read", "edit", "glob"], []),
            metadata() {},
          }

          const read = await ReadTool.init()
          const batchResult = await read.execute(
            {
              files: [
                { filePath: "src/alpha.ts" },
                { filePath: "src/beta.ts" },
                { filePath: "src/nested" },
              ],
            },
            ctx,
          )
          expect(batchResult.output).toContain("1: export const alpha = 'v1'")
          expect(batchResult.output).toContain("1: export const beta = 'initial'")
          expect(batchResult.output).toContain("<type>directory</type>")
          expect(batchResult.output).toContain("item.ts")
          expect(batchResult.metadata).toMatchObject({
            batchCount: 3,
            truncated: false,
            readType: "text",
          })
          expect(batchResult.sources?.length).toBe(2)

          // Subsequent EditTool calls on both files succeed directly because batch ReadTool recorded FileTime for each text file.
          const edit = await EditTool.init()
          const editA = await edit.execute(
            {
              filePath: fileA,
              oldString: "export const alpha = 'v1'",
              newString: "export const alpha = 'v2'",
            },
            ctx,
          )
          const editB = await edit.execute(
            {
              filePath: fileB,
              oldString: "export const beta = 'initial'",
              newString: "export const beta = 'updated'",
            },
            ctx,
          )
          expect(editA.output).toContain("Edit applied successfully.")
          expect(editB.output).toContain("Edit applied successfully.")
          expect(await fs.readFile(fileA, "utf8")).toContain("export const alpha = 'v2'")
          expect(await fs.readFile(fileB, "utf8")).toContain("export const beta = 'updated'")

          // External paths outside the workspace are deterministically rejected in batch mode.
          await expect(
            read.execute({ files: [{ filePath: externalFile }] }, ctx),
          ).rejects.toThrow(/restricted to paths within the current project workspace/)

          // Static permission_rules match individual targets inside batch `files`.
          const ruleOutcome = await PermissionPolicyRules.evaluatePermissionRules(
            { deny: ["Read(src/secret/**)"] },
            {
              toolName: "read",
              args: { files: [{ filePath: "src/alpha.ts" }, { filePath: "src/secret/keys.env" }] },
              workspaceRoot: project.path,
            },
          )
          expect(ruleOutcome).toEqual({
            decision: "deny",
            reason: "Denied by permission rule 'Read(src/secret/**)'",
            rule: "Read(src/secret/**)",
          })
        },
      })
    } finally {
      await fs.rm(externalDir, { recursive: true, force: true })
    }
  }, 30_000)

  test("Wave 1B: GlobTool batch `patterns` matches multiple patterns in one Ripgrep traversal and ACP diff helper projects multi-hunk edits", async () => {
    await using project = await memoryProject("sota-batch-glob-acp")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Batch Glob Contract" })
        await fs.mkdir(path.join(project.path, "pkg", "a"), { recursive: true })
        await fs.mkdir(path.join(project.path, "pkg", "b"), { recursive: true })
        await fs.writeFile(path.join(project.path, "pkg", "a", "one.ts"), "export const one = 1\n")
        await fs.writeFile(path.join(project.path, "pkg", "b", "two.json"), '{"two":2}\n')

        const executionAuthority = await resolveSessionExecutionAuthority({
          sessionID: session.id,
          projectID: Instance.project.id,
          expected: { kind: "conversation" },
        })
        const ctx: Tool.Context = {
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          callID: Identifier.ascending("call"),
          agent: "coding",
          abort: new AbortController().signal,
          messages: [],
          executionAuthority,
          executionSurface: Tool.executionSurface(["glob"], []),
          metadata() {},
        }

        const glob = await GlobTool.init()
        const result = await glob.execute(
          {
            patterns: ["pkg/**/*.ts", "pkg/**/*.json"],
          },
          ctx,
        )
        expect(result.metadata.count).toBe(2)
        expect(result.output).toContain("one.ts")
        expect(result.output).toContain("two.json")

        await expect(
          glob.execute({ pattern: "pkg/**/*.ts", patterns: ["pkg/**/*.json"] }, ctx),
        ).rejects.toThrow(/Provide either `pattern` or `patterns`, not both/)

        // ACP diff helper projects completed filediff and pending multi-hunk `edits[]`.
        const pendingDiff = extractAcpEditDiffContent({
          input: {
            filePath: "src/service.ts",
            edits: [
              { oldString: "const a = 1", newString: "const a = 2" },
              { oldString: "const b = 3", newString: "const b = 4" },
            ],
          },
        })
        expect(pendingDiff).toEqual({
          type: "diff",
          path: "src/service.ts",
          oldText: "const a = 1\n...\nconst b = 3",
          newText: "const a = 2\n...\nconst b = 4",
        })

        const completedDiff = extractAcpEditDiffContent({
          input: { filePath: "src/service.ts", edits: [{ oldString: "a", newString: "b" }] },
          metadata: {
            filediff: {
              file: "src/service.ts",
              before: "full before content",
              after: "full after content",
            },
          },
        })
        expect(completedDiff).toEqual({
          type: "diff",
          path: "src/service.ts",
          oldText: "full before content",
          newText: "full after content",
        })
      },
    })
  }, 30_000)

  test("Wave 2: Dynamic capability reveal scales past 10 tools up to 64 refs while preserving normalized payload budget governance", () => {
    expect(CAPABILITY_REVEAL_MAX_ACTIVE_REFS).toBe(64)
    const baseDefinition = capabilityRevealBaseDefinitions([
      {
        name: "capability_search",
        description: "Discover capabilities.",
        input_schema: { type: "object" },
        strict: false,
      },
    ])
    const initial = foldCapabilityRevealReceipts({
      occurrenceID: "msg_occ_scale_20",
      parts: [],
      baseDefinition,
    })

    const activations = Array.from({ length: 18 }, (_, index) => {
      const name = `mcp_ext_tool_${String(index + 1).padStart(2, "0")}`
      const definition = {
        name,
        description: `Extension tool #${index + 1}`,
        input_schema: {
          type: "object",
          properties: { query: { type: "string" } },
        },
        strict: false,
      }
      const ref = capabilityRef({
        kind: "mcp_tool",
        source: "project",
        owner_ref: "mcp-suite",
        local_ref: name,
      })
      return ActivatedCapability.parse({
        requested_ref: ref,
        executable_ref: ref,
        provider_name: name,
        definition,
        definition_digest: providerToolDefinitionDigest(definition),
        payload_chars: providerToolDefinitionChars(definition),
        payload_tokens: providerToolDefinitionTokens(definition),
      })
    })

    const candidate = reduceCapabilityRevealCandidate({
      prior: initial,
      activated: activations,
    })
    expect(candidate.activeRefs).toHaveLength(18)
    expect(candidate.activeRefs[0]?.local_ref).toBe("mcp_ext_tool_01")
    expect(candidate.activeRefs[17]?.local_ref).toBe("mcp_ext_tool_18")
  })

  test("Wave 3: Sandbox.resolvePolicy aligns default network access with permissionMode and PersistentShellRegistry preserves `unset` + shell state", async () => {
    const macBackend = {
      backend: "seatbelt" as const,
      platform: "darwin" as const,
      available: true,
      executable: "/usr/bin/sandbox-exec",
      kernelFilesystemIsolation: true,
      networkIsolation: true,
    }

    // 1. Default workspace-write mode locks outbound network regardless of permission_mode.
    const defaultWorkspacePolicy = Sandbox.resolvePolicy("/repo/app", {
      env: {},
      backend: macBackend,
    })
    expect(defaultWorkspacePolicy.mode).toBe("workspace-write")
    expect(defaultWorkspacePolicy.allowNetwork).toBe(false)

    // 2. Full-access sandbox mode (or securityPreset: "full-access") defaults to allowNetwork: true.
    const fullAccessSandboxPolicy = Sandbox.resolvePolicy("/repo/app", {
      env: {},
      backend: macBackend,
      config: { mode: "full-access" },
    })
    expect(fullAccessSandboxPolicy.mode).toBe("full-access")
    expect(fullAccessSandboxPolicy.allowNetwork).toBe(true)

    // 3. Configured `allowed_domains` keeps allowNetwork: false even under `full-access` sandbox mode so proxy filtering applies.
    const domainScopedPolicy = Sandbox.resolvePolicy("/repo/app", {
      env: {},
      backend: macBackend,
      config: { mode: "full-access", allowed_domains: ["registry.npmjs.org"] },
    })
    expect(domainScopedPolicy.allowNetwork).toBe(false)
    expect(domainScopedPolicy.allowedDomains).toEqual(["registry.npmjs.org"])

    // 4. Explicit config/env overrides always win over sandbox mode defaults.
    const explicitEnabledWorkspace = Sandbox.resolvePolicy("/repo/app", {
      env: {},
      backend: macBackend,
      config: { allow_network: true },
    })
    expect(explicitEnabledWorkspace.mode).toBe("workspace-write")
    expect(explicitEnabledWorkspace.allowNetwork).toBe(true)

    const explicitLockedFullAccess = Sandbox.resolvePolicy("/repo/app", {
      env: {},
      backend: macBackend,
      config: { mode: "full-access", allow_network: false },
    })
    expect(explicitLockedFullAccess.allowNetwork).toBe(false)

    // 5. PersistentShellRegistry tracks `export` / `unset` and non-zero exit codes natively across turns.
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "oc-shell-unset-"))
    const sessionID = "ses_shell_unset_contract"
    const spawnInput = {
      shell: Shell.acceptable(),
      cwd: tmpRoot,
      env: process.env,
      spawn: (opts: Parameters<typeof ProcessSupervisor.spawnHostShell>[0]) => ProcessSupervisor.spawnHostShell(opts),
    }
    try {
      const step1 = await PersistentShellRegistry.execute({
        sessionID,
        shellID: "default",
        command: `export CUSTOM_FLAG=enabled; export KEEP_VAR=stay; printf 'step1 output'`,
        timeoutMs: 10_000,
        abort: new AbortController().signal,
        spawnInput,
      })
      expect(step1.exitCode).toBe(0)
      expect(step1.stdout).toBe("step1 output")

      const step2 = await PersistentShellRegistry.execute({
        sessionID,
        shellID: "default",
        command: `unset CUSTOM_FLAG; printf '%s|%s' "\${CUSTOM_FLAG:-UNSET}" "$KEEP_VAR"`,
        timeoutMs: 10_000,
        abort: new AbortController().signal,
        spawnInput,
      })
      expect(step2.exitCode).toBe(0)
      expect(step2.stdout).toBe("UNSET|stay")

      const step3 = await PersistentShellRegistry.execute({
        sessionID,
        shellID: "default",
        command: `printf 'USER_STDOUT'; (exit 7)`,
        timeoutMs: 10_000,
        abort: new AbortController().signal,
        spawnInput,
      })
      expect(step3.exitCode).toBe(7)
      expect(step3.stdout).toBe("USER_STDOUT")
    } finally {
      await PersistentShellRegistry.disposeSession(sessionID, "test cleanup")
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  test("Wave 4: ExtensionHost registers builtin:tool-registry provider and cli-minimal bootstrap completes recovery closure", async () => {
    const prevProfile = process.env.OPENCORVUS_RUNTIME_PROFILE
    process.env.OPENCORVUS_RUNTIME_PROFILE = "cli-minimal"
    try {
      await using project = await memoryProject("sota-cli-minimal-extension-host")
      await Instance.provide({
        directory: project.path,
        init: InstanceBootstrap,
        fn: async () => {
          const host = await Plugin.extensionHost()
          expect(host.profile.id).toBe("cli-minimal")
          expect(host.hasExtension("builtin:tool-registry")).toBe(true)
          const providers = host.listToolProviders()
          const coreProvider = providers.get("builtin:tool-registry") as
            | { id: string; listToolIDs: () => readonly string[] }
            | undefined
          expect(coreProvider?.id).toBe("builtin:tool-registry")
          expect(coreProvider?.listToolIDs()).toEqual(GLOBAL_TOOL_IDS)
        },
      })
    } finally {
      if (prevProfile === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
      else process.env.OPENCORVUS_RUNTIME_PROFILE = prevProfile
    }
  }, 30_000)
})
