import { afterEach, describe, expect, spyOn, test } from "bun:test"
import path from "node:path"
import os from "node:os"
import { Config } from "@/config/config"
import { ConversationCapability } from "@/conversation/capability"
import { Identifier } from "@/id/id"
import { MCP } from "@/mcp"
import { PermissionAuthority } from "@/permission/authority"
import { permissionDescriptor } from "@/permission/invocation"
import { PermissionLedgerTable } from "@/permission/permission.sql"
import { Instance } from "@/project/instance"
import { Sandbox, type SandboxBackendInfo } from "@/sandbox"
import { Session } from "@/session"
import { Database, eq } from "@/storage/db"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Phase 4 (P1-8): 3-axis Capability / Permission / Sandbox orthogonality and workspace_auto", () => {
  test("switching permission_mode leaves Sandbox network/mode policy and ConversationCapability skill/MCP grants completely unchanged", async () => {
    await using project = await memoryProject("p1-8-three-axis-orthogonality")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const observed = spyOn(MCP, "observedCatalogSnapshot").mockResolvedValue(
          Object.freeze({
            owner_revision: "9".repeat(64),
            config_digest: "8".repeat(64),
            provenance: "runtime_observed" as const,
            tool_ids: Object.freeze([]),
            tool_bindings: Object.freeze({}),
            inventory_revision_vector: Object.freeze({}),
            statuses: Object.freeze({
              local_ready: Object.freeze({ status: "connected" as const }),
            }),
          }),
        )
        const macBackend = Sandbox.detectBackend({
          platform: "darwin",
          existsSync: (p) => p === "/usr/bin/sandbox-exec",
        })
        try {
          const results: Array<{
            mode: string
            sandboxMode: string
            allowNetwork: boolean
            skills: string[]
            mcps: string[]
          }> = []
          for (const mode of ["ask", "workspace_auto", "full_access"] as const) {
            const cfg = Config.Info.parse({
              permission_mode: mode,
              mcp: {
                browser: { enabled: false },
                computer: { enabled: false },
                local_ready: { type: "local", command: ["echo", "ok"] },
              },
            })
            const sandbox = Sandbox.resolvePolicy(project.path, {
              config: cfg.sandbox,
              securityPreset: cfg.security_preset,
              env: {},
              backend: macBackend,
            })
            const grants = await ConversationCapability.harnessGrants("work", { config: cfg })
            results.push({
              mode,
              sandboxMode: sandbox.mode,
              allowNetwork: sandbox.allowNetwork,
              skills: grants.grants.filter((g) => g.ref.kind === "skill").map((g) => g.ref.local_ref).sort(),
              mcps: grants.grants.filter((g) => g.ref.kind === "mcp_server").map((g) => g.ref.local_ref).sort(),
            })
          }

          expect(results.map((r) => ({ sandboxMode: r.sandboxMode, allowNetwork: r.allowNetwork }))).toEqual([
            { sandboxMode: "workspace-write", allowNetwork: false },
            { sandboxMode: "workspace-write", allowNetwork: false },
            { sandboxMode: "workspace-write", allowNetwork: false },
          ])
          expect(results[1]!.skills).toEqual(results[0]!.skills)
          expect(results[2]!.skills).toEqual(results[0]!.skills)
          expect(results[0]!.mcps).toEqual(["local_ready"])
          expect(results[1]!.mcps).toEqual(["local_ready"])
          expect(results[2]!.mcps).toEqual(["local_ready"])
        } finally {
          observed.mockRestore()
        }
      },
    })
  }, 60_000)

  test("security_preset expands cleanly onto Permission and Sandbox while explicit fields override individual properties", async () => {
    await using project = await memoryProject("p1-8-security-preset-expansion")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const macBackend = Sandbox.detectBackend({
          platform: "darwin",
          existsSync: (p) => p === "/usr/bin/sandbox-exec",
        })
        await Config.updateProjectPatch({ security_preset: "auto" })
        const autoCfg = await Config.get()
        expect(autoCfg.permission_mode).toBe("workspace_auto")
        expect(
          Sandbox.resolvePolicy(project.path, {
            config: autoCfg.sandbox,
            securityPreset: autoCfg.security_preset,
            env: {},
            backend: macBackend,
          }),
        ).toMatchObject({ mode: "workspace-write", allowNetwork: false })

        // Explicit sandbox.allow_network: true and permission_mode: "ask" override preset fields cleanly.
        await Config.updateProjectPatch({
          security_preset: "auto",
          permission_mode: "ask",
          sandbox: { allow_network: true },
        })
        const overriddenCfg = await Config.get()
        expect(overriddenCfg.permission_mode).toBe("ask")
        expect(
          Sandbox.resolvePolicy(project.path, {
            config: overriddenCfg.sandbox,
            securityPreset: overriddenCfg.security_preset,
            env: {},
            backend: macBackend,
          }),
        ).toMatchObject({ mode: "workspace-write", allowNetwork: true })
      },
    })
  }, 60_000)

  test("workspace_auto auto-admits workspace edits and sandbox-safe workspace shell with durable ledger audit, while pausing on degraded Windows mutating shell, external paths, network, destructive, and MCP calls", async () => {
    await using project = await memoryProject("p1-8-workspace-auto-matrix")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.updateProjectPatch({ security_preset: "auto" })
        const cfg = await Config.get()
        expect(cfg.permission_mode).toBe("workspace_auto")

        const macBackend = Sandbox.detectBackend({
          platform: "darwin",
          existsSync: (p) => p === "/usr/bin/sandbox-exec",
        })
        const winBackend = Sandbox.detectBackend({ platform: "win32" })

        const evaluateAdmission = async (
          input: Parameters<typeof permissionDescriptor>[0],
          backend: SandboxBackendInfo,
          escalationRequiresApproval = false,
        ) => {
          const desc = await permissionDescriptor(input)
          if (!desc) throw new Error(`Expected descriptor for ${input.toolName}`)
          return PermissionAuthority.isWorkspaceAutoAdmitted(
            {
              mode: "workspace_auto",
              providerKind: desc.providerKind,
              toolName: desc.toolName,
              effectClass: desc.effectClass,
              scope: desc.scope,
            },
            { config: cfg, backend, escalationRequiresApproval },
          )
        }

        const inWorkspaceFile = path.join(project.path, "src", "index.ts")
        const outsideWorkspaceFile = path.join(os.tmpdir(), "outside-workspace-file.txt")

        // 1. Workspace file edit/write: auto-admitted on all platforms
        expect(
          await evaluateAdmission(
            {
              providerKind: "builtin",
              providerID: "opencorvus.builtin",
              toolName: "write",
              args: { filePath: inWorkspaceFile, content: "export const ok = 1\n" },
            },
            winBackend,
          ),
        ).toBe(true)

        // 2. Out-of-workspace file write: requires approval
        expect(
          await evaluateAdmission(
            {
              providerKind: "builtin",
              providerID: "opencorvus.builtin",
              toolName: "write",
              args: { filePath: outsideWorkspaceFile, content: "outside\n" },
            },
            macBackend,
          ),
        ).toBe(false)

        // 3. Workspace AST read_only_safe bash: auto-admitted on all platforms
        expect(
          await evaluateAdmission(
            {
              providerKind: "builtin",
              providerID: "opencorvus.builtin",
              toolName: "bash",
              args: { command: "git status", description: "Check git status" },
            },
            winBackend,
          ),
        ).toBe(true)

        // 4. Workspace AST standard bash: auto-admitted under kernel sandbox (macOS seatbelt), requires approval under degraded Windows host shell
        const standardBashInput = {
          providerKind: "builtin" as const,
          providerID: "opencorvus.builtin",
          toolName: "bash",
          args: { command: "mkdir build-output", description: "Create build output dir" },
        }
        expect(await evaluateAdmission(standardBashInput, macBackend)).toBe(true)
        expect(await evaluateAdmission(standardBashInput, winBackend)).toBe(false)

        // 5. Destructive bash, discard subagent, webfetch, MCP, and sandbox escalation: all require approval
        expect(
          await evaluateAdmission(
            {
              providerKind: "builtin",
              providerID: "opencorvus.builtin",
              toolName: "bash",
              args: { command: "rm -rf ./dist", description: "Remove dist" },
            },
            macBackend,
          ),
        ).toBe(false)
        expect(
          await evaluateAdmission(
            {
              providerKind: "builtin",
              providerID: "opencorvus.builtin",
              toolName: "delegate_agent",
              args: { action: "discard", session_id: "ses_demo" },
            },
            macBackend,
          ),
        ).toBe(false)
        expect(
          await evaluateAdmission(
            {
              providerKind: "builtin",
              providerID: "opencorvus.builtin",
              toolName: "webfetch",
              args: { url: "https://example.com" },
            },
            macBackend,
          ),
        ).toBe(false)
        expect(
          await evaluateAdmission(
            {
              providerKind: "mcp",
              providerID: "demo-mcp",
              providerDigest: "a".repeat(64),
              toolName: "demo_mcp_action",
              args: {},
            },
            macBackend,
          ),
        ).toBe(false)
        expect(
          await evaluateAdmission(
            {
              providerKind: "builtin",
              providerID: "opencorvus.builtin",
              toolName: "bash",
              args: {
                command: "git status",
                description: "Escalated check",
                sandbox_permissions: "require_escalated",
                justification: "Need access outside sandbox",
              },
            },
            macBackend,
            true,
          ),
        ).toBe(false)

        // 6. Real PermissionAuthority.authorizeAndExecute under workspace_auto commits immutable workspace-auto-policy ledger audit
        const session = await Session.create({ kind: "assistant", title: "Workspace auto ledger audit" })
        const result = await PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            toolCallID: "call_ws_auto_write",
            providerKind: "builtin",
            providerID: "opencorvus.builtin",
            toolName: "write",
            args: { filePath: inWorkspaceFile, content: "export const ok = 2\n" },
          },
          async () => ({ output: "written ok" }),
        )
        expect(result).toEqual({ output: "written ok" })
        const ledgerRows = Database.use((db) =>
          db
            .select()
            .from(PermissionLedgerTable)
            .where(eq(PermissionLedgerTable.session_id, session.id))
            .all(),
        )
        const requestRow = ledgerRows.find((row) => row.event_type === "requested")
        expect(requestRow?.mode).toBe("workspace_auto")
        const decisionRows = Database.use((db) =>
          db
            .select()
            .from(PermissionLedgerTable)
            .where(eq(PermissionLedgerTable.request_id, requestRow!.request_id))
            .all(),
        )
        const allowedRow = decisionRows.find((row) => row.event_type === "allowed_once")
        expect(allowedRow).toMatchObject({
          actor_id: "workspace-auto-policy",
          decision_scope: "invocation",
        })
      },
    })
  }, 60_000)
})
