import { afterEach, describe, expect, test } from "bun:test"
import fsSync from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import {
  CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
  CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS,
} from "@/agent/role-contract"
import { persistedPriorSessionRevealedCapabilities } from "@/capability/reveal-owner"
import {
  CAPABILITY_REVEAL_RECEIPT_METADATA_KEY,
  createCapabilityRevealReceipt,
  providerToolDefinitionChars,
  providerToolDefinitionDigest,
  providerToolDefinitionTokens,
  type CapabilityRevealReceiptV3,
} from "@/capability/reveal-receipt"
import { routineToolPrompt } from "@/capability/routine-tools"
import { Config } from "@/config/config"
import { FileWriteConflictError } from "@/file/content-revision"
import { FileTime } from "@/file/time"
import { Identifier } from "@/id/id"
import { permissionDescriptor } from "@/permission/invocation"
import { PermissionAuthority } from "@/permission/authority"
import { Instance } from "@/project/instance"
import { Sandbox } from "@/sandbox"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { Message } from "@/session/message"
import { SessionObservationMicroCompactor } from "@/session/observation-micro-compaction"
import { ToolContextPruning } from "@/session/tool-context-pruning"
import {
  applyManagedSubagent,
  createSubagentWorktree,
  inspectSubagentWorktree,
  removeSubagentWorktree,
} from "@/session/subagent-worktree"
import { PersistentShellRegistry } from "@/shell/persistent-shell"
import { FileCheckpoints } from "@/snapshot/checkpoint"
import { ApplyPatchTool } from "@/tool/apply_patch"
import { BashTool } from "@/tool/bash"
import { EditTool } from "@/tool/edit"
import { bindSurfaceTools, createToolExecutionSurface } from "@/tool/execution-surface"
import { ProcessTool } from "@/tool/process"
import { ReadTool } from "@/tool/read"
import { RunScriptTool } from "@/tool/run-script"
import { Tool } from "@/tool/tool"
import { BUILTIN_TOOL_MANIFEST } from "@/tool/tool-manifest"
import { WriteTool } from "@/tool/write"
import { hostGit } from "@/util/git"
import { conversationAuthority } from "./fixture/conversation-authority"
import { platformToolRef } from "./fixture/capability-occurrence"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { historicalObservationPolicy } from "./fixture/observation-pruning"

async function makeToolCtx(sessionID: string, toolIDs: readonly string[], messageID = Identifier.ascending("message")): Promise<Tool.Context> {
  return {
    sessionID,
    messageID,
    agent: "coding",
    callID: Identifier.ascending("part"),
    abort: AbortSignal.timeout(30_000),
    messages: [],
    executionAuthority: await conversationAuthority(sessionID),
    executionSurface: Tool.executionSurface([...toolIDs], []),
    metadata: () => {},
  }
}

afterEach(async () => {
  await resetMemoryDatabase()
})

describe("Harness Intuitiveness, Subtraction & Full-Loop Contracts", () => {
  test("P0-1: persistent shell_id supports yield_time_ms/background and full process tool control (list/output/input/stop) while preserving JSON stdout/stderr envelope", async () => {
    await using project = await memoryProject("p0-1-unified-persistent-shell")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.update({ permission_mode: "full_access" })
        const session = await Session.create({ kind: "assistant", title: "Unified Persistent Shell" })
        const bash = await BashTool.init()
        const proc = await ProcessTool.init()
        const ctx = await makeToolCtx(session.id, ["bash", "process"])

        try {
          // 1. Seed environment state in persistent shell, then yield a slow command into background without killing the shell.
          const seeded = await bash.execute(
            {
              command: "export HARNESS_PERSIST_TOKEN=alive_42 && echo $HARNESS_PERSIST_TOKEN",
              description: "Seed env in persistent shell",
              shell_id: "dev",
            },
            ctx,
          )
          expect(seeded.metadata.exit).toBe(0)
          expect(seeded.output).toContain('"stdout": "alive_42')
          expect(seeded.output).toContain("<bash_metadata>")

          const yielded = await bash.execute(
            {
              command: "sleep 0.5 && echo AFTER_YIELD_$HARNESS_PERSIST_TOKEN",
              description: "Run slow command with yield_time_ms on persistent shell",
              shell_id: "dev",
              yield_time_ms: 120,
            },
            ctx,
          )
          expect(yielded.metadata.background).toBe(true)
          expect((yielded.metadata as Record<string, unknown>).process_id).toBe("shell:dev")

          // 2. Poll completion via `process(action: "output", process_id: "shell:dev", wait_ms: ...)`.
          let combinedOutput = ""
          let nextCursor = 0
          for (let attempt = 0; attempt < 15; attempt += 1) {
            const outRes = await proc.execute(
              {
                action: "output",
                process_id: "shell:dev",
                cursor: nextCursor,
                wait_ms: 400,
              },
              ctx,
            )
            expect(outRes.output).toContain("process_id: shell:dev")
            const meta = outRes.metadata as {
              snapshot: { id: string; status: string }
              nextCursor: number
            }
            expect(meta.snapshot.id).toBe("shell:dev")
            combinedOutput += outRes.output
            nextCursor = meta.nextCursor
            if (meta.snapshot.status !== "running" && combinedOutput.includes("AFTER_YIELD_alive_42")) {
              break
            }
          }
          expect(combinedOutput).toContain("AFTER_YIELD_alive_42")

          // 3. Deliver next command to the idle persistent shell via `process(action: "input", process_id: "shell:dev")` and verify state persisted.
          const inputRes = await proc.execute(
            {
              action: "input",
              process_id: "shell:dev",
              input: "echo VIA_PROCESS_INPUT_$HARNESS_PERSIST_TOKEN\n",
              wait_ms: 1_500,
            },
            ctx,
          )
          expect(inputRes.output).toContain("VIA_PROCESS_INPUT_alive_42")

          // 4. `process(action: "list")` includes `shell:dev` and `process(action: "stop")` resets it cleanly.
          const listRes = await proc.execute({ action: "list" }, ctx)
          expect(listRes.output).toContain("shell:dev")

          const stopRes = await proc.execute({ action: "stop", process_id: "shell:dev" }, ctx)
          expect(stopRes.output).toContain("Stopped persistent shell shell:dev.")
        } finally {
          await PersistentShellRegistry.disposeSession(session.id)
        }
      },
    })
  }, 45_000)

  test("P0-2: edit and apply_patch allow context-anchored edits without redundant in-memory read, reject external drift once observed, keep write strict, and copy revisions across Session.fork", async () => {
    await using project = await memoryProject("p0-2-context-anchored-edit-and-fork")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.update({ permission_mode: "full_access" })
        const session = await Session.create({ kind: "assistant", title: "Context-Anchored Edits" })
        const editTool = await EditTool.init()
        const writeTool = await WriteTool.init()
        const readTool = await ReadTool.init()
        const applyPatchTool = await ApplyPatchTool.init()
        const ctx = await makeToolCtx(session.id, ["read", "edit", "write", "apply_patch"])

        const targetPath = path.join(project.path, "service.ts")
        await fs.writeFile(targetPath, "export const port = 3000\nexport const host = '127.0.0.1'\n", "utf8")

        // 1. Whole-file `write` still requires prior `read` when overwriting an existing unread file.
        await expect(
          writeTool.execute({ filePath: targetPath, content: "overwritten\n" }, ctx),
        ).rejects.toThrow("You must read file")

        // 2. Context-anchored `edit` succeeds directly without prior in-memory `read` and records the new FileTime revision.
        await editTool.execute(
          {
            filePath: targetPath,
            oldString: "export const port = 3000",
            newString: "export const port = 8080",
          },
          ctx,
        )
        expect(await fs.readFile(targetPath, "utf8")).toContain("export const port = 8080")

        // 3. `Session.fork` copies observed FileTime revisions to the forked session: external modification is caught by the forked session too!
        const siblingPath = path.join(project.path, "config.json")
        await fs.writeFile(siblingPath, '{"ok":true}\n', "utf8")
        await readTool.execute({ filePath: siblingPath }, ctx)

        const forked = await Session.fork({ sessionID: session.id })
        await fs.writeFile(siblingPath, '{"ok":false}\n', "utf8")

        const forkedCtx = await makeToolCtx(forked.id, ["read", "edit", "write", "apply_patch"])
        await expect(
          applyPatchTool.execute(
            {
              patchText: [
                "*** Begin Patch",
                "*** Update File: config.json",
                "@@",
                '-{"ok":false}',
                '+{"ok":"patched"}',
                "*** End Patch",
              ].join("\n"),
            },
            forkedCtx,
          ),
        ).rejects.toBeInstanceOf(FileWriteConflictError)
      },
    })
  }, 30_000)

  test("file reads follow the exact message boundary across consecutive session forks", async () => {
    await using project = await memoryProject("fork-observed-message")
    await Instance.provide({ directory: project.path, fn: async () => {
      const parent = await Session.create({ kind: "assistant", title: "Bounded reads" })
      const reader = await ReadTool.init(), writer = await WriteTool.init()
      const observe = async (name: string, created: number) => {
        const message = await Session.updateMessage({
          id: Identifier.ascending("message"), sessionID: parent.id, role: "user", author: "user",
          agent: "coding", model: { providerID: "test", modelID: "copy" }, time: { created },
        })
        const filePath = path.join(project.path, name)
        await fs.writeFile(filePath, name)
        await reader.execute({ filePath }, await makeToolCtx(parent.id, ["read"], message.id))
        return { id: message.id, filePath, revision: FileTime.get(parent.id, filePath) }
      }
      const first = await observe("first.txt", 1)
      const last = await observe("last.txt", 2)
      const before = await Session.fork({ sessionID: parent.id, messageID: last.id })
      const through = await Session.fork({ sessionID: parent.id, throughMessageID: first.id })
      const [copied] = await Session.messages({ sessionID: through.id })
      const nested = await Session.fork({ sessionID: through.id, throughMessageID: copied!.info.id })
      for (const child of [before, through, nested]) {
        expect(FileTime.get(child.id, first.filePath)).toBe(first.revision)
        const ctx = await makeToolCtx(child.id, ["write"])
        await expect(writer.execute({ filePath: last.filePath, content: "replace" }, ctx)).rejects.toThrow("You must read file")
      }
      const settled = await Session.fork({ sessionID: parent.id, settledOnly: true })
      const side = await Session.fork({ sessionID: parent.id, purpose: "side-chat" })
      for (const child of [settled, side]) {
        const ctx = await makeToolCtx(child.id, ["write"])
        await expect(writer.execute({ filePath: first.filePath, content: "replace" }, ctx)).rejects.toThrow("You must read file")
      }
      const ctx = await makeToolCtx(nested.id, ["write"])
      await writer.execute({ filePath: first.filePath, content: "allowed" }, ctx)
      expect(await fs.readFile(first.filePath, "utf8")).toBe("allowed")
      expect(await fs.readFile(last.filePath, "utf8")).toBe("last.txt")
    } })
  }, 30_000)

  test("P0-3: historical latched micro-compaction receipts project deterministically while unlatched history remains untouched for append-only KV cache stability", async () => {
    await using project = await memoryProject("p0-3-append-only-kv-stability")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Append-Only Prefix" })
        const userID = Identifier.ascending("message")
        const asstID = Identifier.ascending("message")
        const part1ID = Identifier.ascending("part")
        const part2ID = Identifier.ascending("part")
        const rawOut1 = "RAW_TOOL_OUTPUT_ONE_" + "A".repeat(4_000) + "\n<system-reminder>\nProject rule intact\n</system-reminder>"
        const rawOut2 = "RAW_TOOL_OUTPUT_TWO_" + "B".repeat(4_000)

        const messages: Message.WithParts[] = [
          {
            info: {
              id: userID,
              sessionID: session.id,
              role: "user",
              author: "user",
              agent: "coding",
              model: { providerID: "test", modelID: "test" },
              time: { created: 1 },
            },
            parts: [{ id: Identifier.ascending("part"), sessionID: session.id, messageID: userID, type: "text", kind: "user_content", text: "audit" }],
          },
          {
            info: Message.Assistant.parse({
              id: asstID,
              sessionID: session.id,
              role: "assistant",
              author: "coding",
              parentID: userID,
              agent: "coding",
              mode: "coding",
              providerID: "test",
              modelID: "test",
              path: { cwd: project.path, root: project.path },
              cost: 0,
              tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: 2, completed: 3 },
            }),
            parts: [
              {
                id: part1ID,
                sessionID: session.id,
                messageID: asstID,
                type: "tool",
                callID: "call_1",
                tool: "read",
                state: { status: "completed", input: { filePath: "a.ts" }, output: rawOut1, title: "a.ts", metadata: {}, time: { start: 2, end: 2 } },
              },
              {
                id: part2ID,
                sessionID: session.id,
                messageID: asstID,
                type: "tool",
                callID: "call_2",
                tool: "read",
                state: { status: "completed", input: { filePath: "b.ts" }, output: rawOut2, title: "b.ts", metadata: {}, time: { start: 2, end: 3 } },
              },
            ],
          },
        ]

        // 1. Fresh sessions with zero latched receipts return the exact message array reference (zero mid-session prefix mutation).
        const untouched = SessionObservationMicroCompactor.projectLatchedReceipts(session.id, messages)
        expect(untouched).toBe(messages)

        // 2. Historical persisted receipts replay deterministically and preserve trailing `<system-reminder>` blocks via tail_chars.
        const charsBefore = ToolContextPruning.countCodePoints(rawOut1)
        const policy = historicalObservationPolicy
        const charsAfter = ToolContextPruning.projectedChars(policy, charsBefore, ToolContextPruning.CURRENT_VERSION)
        const receipt = ToolContextPruning.Receipt.parse({
          version: ToolContextPruning.CURRENT_VERSION,
          actor: "orchestrator",
          policy,
          providerID: "test",
          modelID: "test",
          charsBefore,
          charsAfter,
          timeCreated: Date.now(),
          sourceMessageID: asstID,
          promptGeneration: userID,
        })
        SessionEventLog.append({
          sessionID: session.id,
          kind: "session_control",
          refID: `micro_compact:${asstID}`,
          payload: {
            control_kind: ToolContextPruning.CONTROL_KIND,
            receipts: {
              [part1ID]: receipt,
            },
          },
        })
        const projected = SessionObservationMicroCompactor.projectLatchedReceipts(session.id, messages)
        const p1 = projected[1]!.parts[0] as Message.ToolPart
        const p2 = projected[1]!.parts[1] as Message.ToolPart
        expect(p1.contextPruning).toEqual(receipt)
        const projectedOut = ToolContextPruning.project(
          { type: "text", value: rawOut1 },
          p1.contextPruning!.policy,
          p1.contextPruning!.version,
        )
        expect(projectedOut.output.type === "text" ? projectedOut.output.value : "").toContain(
          "<system-reminder>\nProject rule intact\n</system-reminder>",
        )
        expect(p2.contextPruning).toBeUndefined()
      },
    })
  }, 30_000)

  test("P0-4: list is promoted to core routine tools, revealed capabilities persist across compaction checkpoints, and routineToolPrompt stays byte-stable", async () => {
    expect(CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS.has("list")).toBe(true)
    expect(CONVERSATION_CHAT_CORE_ROUTINE_TOOL_IDS.has("list")).toBe(true)
    expect(CONVERSATION_WORK_CORE_ROUTINE_TOOL_IDS.has("list")).toBe(true)
    expect(CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS.has("list")).toBe(true)

    // Static cache-stable prompt guidance does not drift when external deferred MCP tools change.
    const permanentRefs = [platformToolRef("read"), platformToolRef("capability_search")]
    const promptA = routineToolPrompt(permanentRefs, { deferredToolNames: ["github_list_prs"] })
    const promptB = routineToolPrompt(permanentRefs, {
      deferredToolNames: ["github_list_prs", "linear_list_issues", "notion_search"],
    })
    expect(promptA.length).toBeGreaterThan(0)
    expect(promptA).toBe(promptB)

    // Cross-compaction monotonic capability persistence from SQLite.
    await using project = await memoryProject("p0-4-cross-compaction-reveal")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Cross-Compaction Reveal" })
        const u1 = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "test" },
          time: { created: 10 },
        })
        const a1ID = Identifier.ascending("message")
        await Session.updateMessage(
          Message.Assistant.parse({
            id: a1ID,
            sessionID: session.id,
            role: "assistant",
            author: "coding",
            parentID: u1.id,
            agent: "coding",
            mode: "coding",
            providerID: "test",
            modelID: "test",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 11 },
          }),
        )
        const browserRef = platformToolRef("browser_session")
        const def = {
          name: "browser_session",
          description: "Browser session control",
          input_schema: { type: "object", properties: {} },
          strict: false,
        }
        const digest = providerToolDefinitionDigest(def)
        const chars = providerToolDefinitionChars(def)
        const tokens = providerToolDefinitionTokens(def)
        const receipt: CapabilityRevealReceiptV3 = createCapabilityRevealReceipt({
          occurrence_id: u1.id,
          search_call_id: "call_reveal_1",
          prior_revision: 0,
          revision: 1,
          result_refs: [browserRef],
          activated: [
            {
              requested_ref: browserRef,
              executable_ref: browserRef,
              provider_name: "browser_session",
              definition: def,
              definition_digest: digest,
              payload_chars: chars,
              payload_tokens: tokens,
            },
          ],
          active_refs: [browserRef],
          active_definition_digest: digest,
          active_payload_chars: chars,
          active_payload_tokens: tokens,
        })
        const toolPartID = Identifier.ascending("part")
        await Session.updatePart({
          id: toolPartID,
          sessionID: session.id,
          messageID: a1ID,
          type: "tool",
          callID: "call_reveal_1",
          tool: "capability_search",
          state: {
            status: "completed",
            input: { query: "browser" },
            output: "revealed browser_session",
            title: "capability_search",
            metadata: { [CAPABILITY_REVEAL_RECEIPT_METADATA_KEY]: receipt },
            time: { start: 11, end: 12 },
          },
        })

        // Post-compaction turn passes only the compacted post-checkpoint `messages` slice (omitting `a1`),
        // yet `persistedPriorSessionRevealedCapabilities` recovers `browser_session` from durable SQLite history.
        const u2ID = Identifier.ascending("message")
        const carried = persistedPriorSessionRevealedCapabilities({
          sessionID: session.id,
          occurrenceID: u2ID,
          agentID: "coding",
        })
        expect(carried.map((item) => item.providerName)).toEqual(["browser_session"])
      },
    })
  }, 30_000)

  test("P1-1: Windows explicit and default workspace-write policies align on restricted_token and honor require_kernel_isolation=true", () => {
    const winBackend = Sandbox.detectBackend({ platform: "win32" })
    const defaultPolicy = Sandbox.resolvePolicy("/repo/app", { env: {}, backend: winBackend })
    const explicitPolicy = Sandbox.resolvePolicy("/repo/app", {
      config: { mode: "workspace-write" },
      env: {},
      backend: winBackend,
    })
    expect(defaultPolicy.requireKernelIsolation).toBe(false)
    expect(explicitPolicy.requireKernelIsolation).toBe(false)

    const defaultReport = Sandbox.describeEnforcement(defaultPolicy, winBackend)
    const explicitReport = Sandbox.describeEnforcement(explicitPolicy, winBackend)
    expect(explicitReport.degradedShellOnHost).toBe(true)
    expect(explicitReport.fileWriteEnforcement).toBe(defaultReport.fileWriteEnforcement)

    const envStrictKernel = Sandbox.resolvePolicy("/repo/app", {
      config: { mode: "workspace-write" },
      env: { OPENCORVUS_SANDBOX_REQUIRE_KERNEL: "true" },
      backend: winBackend,
    })
    expect(envStrictKernel.requireKernelIsolation).toBe(true)
    expect(() =>
      Sandbox.wrapShellCommand({
        shell: "pwsh.exe",
        command: "Get-Location",
        policy: envStrictKernel,
        backend: winBackend,
      }),
    ).toThrow(Sandbox.SandboxUnavailableError)
  })

  test("P1-2: subagent worktree syncs dirty parent state, shares node_modules junction safely, applies edits with conflict protection, and hydrates JSONL rollouts into playable Session.messages", async () => {
    await using project = await memoryProject("p1-2-worktree-apply-and-rollout")
    await fs.writeFile(path.join(project.path, ".gitignore"), "node_modules/\n", "utf8")
    await fs.writeFile(path.join(project.path, "tracked.txt"), "v1-committed\n", "utf8")
    await fs.writeFile(path.join(project.path, "obsolete.txt"), "to-be-deleted\n", "utf8")
    expect((await hostGit(["init"], { cwd: project.path })).exitCode).toBe(0)
    expect((await hostGit(["add", "."], { cwd: project.path })).exitCode).toBe(0)
    expect(
      (
        await hostGit(["-c", "user.name=Test", "-c", "user.email=test@opencorvus.local", "commit", "-m", "init"], {
          cwd: project.path,
        })
      ).exitCode,
    ).toBe(0)

    // Uncommitted parent modifications + untracked file + local node_modules dependency directory.
    await fs.writeFile(path.join(project.path, "tracked.txt"), "v2-parent-dirty\n", "utf8")
    await fs.writeFile(path.join(project.path, "draft.ts"), "export const draft = 1\n", "utf8")
    await fs.mkdir(path.join(project.path, "node_modules", "demo-pkg"), { recursive: true })
    await fs.writeFile(path.join(project.path, "node_modules", "demo-pkg", "index.js"), "module.exports = 42\n", "utf8")

    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.update({ permission_mode: "full_access" })
        // 1. Permission classification for `delegate_agent(action: "apply")` is `write_local` and workspace_auto-admitted.
        const applyDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "delegate_agent",
          toolName: "delegate_agent",
          args: { action: "apply", session_id: "ses_child" },
        })
        expect(applyDesc?.effectClass).toBe("write_local")
        expect(
          PermissionAuthority.isWorkspaceAutoAdmitted({
            mode: "workspace_auto",
            providerKind: "builtin",
            toolName: "delegate_agent",
            effectClass: "write_local",
            scope: applyDesc!.scope,
          }),
        ).toBe(true)

        // 2. Create isolated worktree and verify parent dirty edits + untracked file + node_modules junction exist immediately, with zero false-positive changed_files.
        const wt = await createSubagentWorktree(project.path)
        try {
          expect(await fs.readFile(path.join(wt.worktreeDir, "tracked.txt"), "utf8")).toBe("v2-parent-dirty\n")
          expect(await fs.readFile(path.join(wt.worktreeDir, "draft.ts"), "utf8")).toBe("export const draft = 1\n")
          expect(await fs.readFile(path.join(wt.worktreeDir, "node_modules", "demo-pkg", "index.js"), "utf8")).toBe(
            "module.exports = 42\n",
          )

          const parentSession = await Session.create({ kind: "assistant", title: "Parent" })
          const childMeta = {
            delegation: {
              kind: "session-local",
              worktreeIsolation: true,
              worktreeDirectory: wt.worktreeDir,
              baseWorktree: wt.baseWorktree,
              baseHead: wt.baseHead,
              worktreeBaselineDigests: wt.baselineDigests,
              worktreeParentBaselineDigests: wt.parentBaselineDigests,
              worktreeState: "active",
            },
          }
          const childSession = await Session.create({
            kind: "assistant",
            parentID: parentSession.id,
            title: "Worktree Child",
            metadata: childMeta,
          })

          const cleanInspect = await inspectSubagentWorktree(childMeta.delegation)
          expect(cleanInspect?.changed_files).toEqual([])

          // Subagent edits `tracked.txt` (from v2 -> v3), adds `added.ts`, and deletes `obsolete.txt`.
          await fs.writeFile(path.join(wt.worktreeDir, "tracked.txt"), "v3-subagent-edit\n", "utf8")
          await fs.writeFile(path.join(wt.worktreeDir, "added.ts"), "export const added = true\n", "utf8")
          await fs.rm(path.join(wt.worktreeDir, "obsolete.txt"))

          // Simulate concurrent conflicting edit in parent on `tracked.txt` -> zero-write conflict receipt!
          await fs.writeFile(path.join(project.path, "tracked.txt"), "v2-parent-concurrent-conflict\n", "utf8")
          const conflictReceipt = await applyManagedSubagent({
            parentSessionID: parentSession.id,
            sessionID: childSession.id,
          })
          expect(conflictReceipt.kind).toBe("apply_conflict")
          expect(conflictReceipt.applied).toBe(false)
          expect(conflictReceipt.conflicts.map((c) => c.path)).toEqual(["tracked.txt"])
          expect(fsSync.existsSync(path.join(project.path, "added.ts"))).toBe(false)
          expect(fsSync.existsSync(path.join(project.path, "obsolete.txt"))).toBe(true)

          // Restore parent `tracked.txt` to spawn baseline (`v2-parent-dirty`) -> atomic apply succeeds & cleans up worktree without touching parent `node_modules`!
          await fs.writeFile(path.join(project.path, "tracked.txt"), "v2-parent-dirty\n", "utf8")
          const parentMsgID = Identifier.ascending("message")
          const appliedReceipt = await applyManagedSubagent({
            parentSessionID: parentSession.id,
            sessionID: childSession.id,
            messageID: parentMsgID,
          })
          expect(appliedReceipt).toMatchObject({
            kind: "applied",
            applied: true,
            applied_files: ["added.ts", "tracked.txt"],
            deleted_files: ["obsolete.txt"],
            worktree_cleaned_up: true,
          })
          expect(await fs.readFile(path.join(project.path, "tracked.txt"), "utf8")).toBe("v3-subagent-edit\n")
          expect(await fs.readFile(path.join(project.path, "added.ts"), "utf8")).toBe("export const added = true\n")
          expect(fsSync.existsSync(path.join(project.path, "obsolete.txt"))).toBe(false)
          expect(await fs.readFile(path.join(project.path, "node_modules", "demo-pkg", "index.js"), "utf8")).toBe(
            "module.exports = 42\n",
          )
          expect(FileTime.get(parentSession.id, path.join(project.path, "tracked.txt"))).toBeDefined()
          const checkpoints = await FileCheckpoints.list(parentSession.id)
          expect(checkpoints.length).toBe(1)
        } finally {
          if (fsSync.existsSync(wt.worktreeDir)) {
            await removeSubagentWorktree(wt.baseWorktree, wt.worktreeDir)
          }
        }

        // 3. Self-contained JSONL Rollout export -> import hydrates complete playable `Session.messages`.
        const sourceSession = await Session.create({ kind: "assistant", title: "Rollout Source" })
        const uMsg = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: sourceSession.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "test", modelID: "test" },
          time: { created: 100 },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: sourceSession.id,
          messageID: uMsg.id,
          type: "text",
          kind: "user_content",
          text: "Explain persistent shell unification",
        })
        SessionEventLog.append({
          sessionID: sourceSession.id,
          kind: "user_input",
          refID: uMsg.id,
          payload: { agent: "coding" },
        })

        const aMsgID = Identifier.ascending("message")
        await Session.updateMessage(
          Message.Assistant.parse({
            id: aMsgID,
            sessionID: sourceSession.id,
            role: "assistant",
            author: "coding",
            parentID: uMsg.id,
            agent: "coding",
            mode: "coding",
            providerID: "test",
            modelID: "test",
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 101 },
          }),
        )
        const toolPartID = Identifier.ascending("part")
        await Session.updatePart({
          id: toolPartID,
          sessionID: sourceSession.id,
          messageID: aMsgID,
          type: "tool",
          callID: "call_rollout_read",
          tool: "read",
          state: {
            status: "completed",
            input: { filePath: "tracked.txt" },
            output: "1: v3-subagent-edit",
            title: "tracked.txt",
            metadata: {},
            time: { start: 101, end: 102 },
          },
        })
        await Session.updatePart({
          id: Identifier.ascending("part"),
          sessionID: sourceSession.id,
          messageID: aMsgID,
          type: "text",
          text: "Persistent shells now unify cleanly with process.",
        })
        await Session.updateMessage(
          Message.Assistant.parse({
            id: aMsgID,
            sessionID: sourceSession.id,
            role: "assistant",
            author: "coding",
            parentID: uMsg.id,
            agent: "coding",
            mode: "coding",
            providerID: "test",
            modelID: "test",
            path: { cwd: project.path, root: project.path },
            finish: "stop",
            cost: 0,
            tokens: { total: 20, input: 10, output: 10, reasoning: 0, cache: { read: 0, write: 0 } },
            time: { created: 101, completed: 103 },
          }),
        )
        SessionEventLog.append({
          sessionID: sourceSession.id,
          kind: "assistant_turn",
          refID: aMsgID,
          payload: { finish: "stop" },
        })

        const sourceEvents = SessionEventLog.list(sourceSession.id)
        const exportedJsonl = await SessionEventLog.exportJsonl(sourceSession.id)
        const importedTarget = await Session.create({ kind: "assistant", title: "Rollout Imported" })
        const importedEvents = await SessionEventLog.importJsonl(importedTarget.id, exportedJsonl)
        expect(importedEvents).toHaveLength(sourceEvents.length)

        const hydratedMessages = await Session.messages({ sessionID: importedTarget.id })
        expect(hydratedMessages).toHaveLength(2)
        expect(hydratedMessages[0]!.info.role).toBe("user")
        expect(hydratedMessages[1]!.info.role).toBe("assistant")
        if (hydratedMessages[1]!.info.role === "assistant") {
          expect(hydratedMessages[1]!.info.parentID).toBe(hydratedMessages[0]!.info.id)
          expect(hydratedMessages[1]!.info.finish).toBe("stop")
        }
        const hydratedTool = hydratedMessages[1]!.parts.find((p): p is Message.ToolPart => p.type === "tool")
        expect(hydratedTool).toBeDefined()
        if (hydratedTool && hydratedTool.state.status === "completed") {
          expect(hydratedTool.state.output).toBe("1: v3-subagent-edit")
        }
      },
    })
  }, 45_000)

  test("P2-1: PTC run_script exposes tools.schema/describe introspection, pure-memory Web globals, and allow_mutations bridging for non-readonly dynamic tools", async () => {
    expect(BUILTIN_TOOL_MANIFEST.browser_session.ptcAccess).toBe("dual")
    expect(BUILTIN_TOOL_MANIFEST.browser_act.ptcAccess).toBe("mutation_only")
    expect(BUILTIN_TOOL_MANIFEST.browser_eval.ptcAccess).toBe("mutation_only")
    expect(BUILTIN_TOOL_MANIFEST.computer_session.ptcAccess).toBe("dual")
    expect(BUILTIN_TOOL_MANIFEST.computer_act.ptcAccess).toBe("mutation_only")
    expect(BUILTIN_TOOL_MANIFEST.work_artifact_author.ptcAccess).toBe("mutation_only")

    await using project = await memoryProject("p2-1-ptc-full-power")
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await Config.update({ permission_mode: "full_access" })
        const session = await Session.create({ kind: "assistant", title: "PTC Full Power" })
        const runScript = await RunScriptTool.init()

        const invocations: Array<{ name: string; args: unknown }> = []
        const surface = createToolExecutionSurface({
          toolIDs: ["read", "edit", "run_script", "mcp_ticket_query", "mcp_ticket_create"],
          permission: [],
        })
        bindSurfaceTools(surface, [
          {
            name: "mcp_ticket_query",
            source: "mcp",
            readonly: true,
            description: "Query tickets",
            inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
            async invoke(args) {
              invocations.push({ name: "mcp_ticket_query", args })
              return { title: "mcp_ticket_query", output: JSON.stringify({ count: 2 }), metadata: {} }
            },
          },
          {
            name: "mcp_ticket_create",
            source: "mcp",
            readonly: false,
            description: "Create ticket",
            inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] },
            async invoke(args) {
              invocations.push({ name: "mcp_ticket_create", args })
              return { title: "mcp_ticket_create", output: JSON.stringify({ id: "T-101" }), metadata: {} }
            },
          },
        ])

        const baseCtx: Tool.Context = {
          ...(await makeToolCtx(session.id, ["read", "edit", "run_script"])),
          executionSurface: surface,
        }

        // 1. Default read-only mode exposes readonly MCP tool, `tools.schema`/`tools.describe`, and pure-memory Web globals.
        const roRes = await runScript.execute(
          {
            code: `
              const u = new URL("/v1/items?tag=a+b", "https://api.example.com:8443/base/");
              u.searchParams.append("page", "2");
              const bytes = new TextEncoder().encode("OpenCorvus 🚀");
              const decoded = new TextDecoder().decode(bytes);
              const b64 = btoa("hello:world");
              const unb64 = atob(b64);
              const readSchema = tools.schema("read");
              const queryDesc = tools.describe("mcp_ticket_query");
              return {
                available: tools.available(),
                href: u.href,
                origin: u.origin,
                tag: u.searchParams.get("tag"),
                decoded,
                unb64,
                hasReadSchema: Boolean(readSchema && typeof readSchema === "object"),
                queryRequired: queryDesc?.inputSchema?.required ?? [],
              };
            `,
          },
          baseCtx,
        )
        const roJson = JSON.parse(roRes.output.slice("Result:\n".length))
        expect(roJson.available).toEqual([
          { name: "read", source: "builtin" },
          { name: "mcp_ticket_query", source: "mcp" },
        ])
        expect(roJson.href).toBe("https://api.example.com:8443/v1/items?tag=a+b&page=2")
        expect(roJson.origin).toBe("https://api.example.com:8443")
        expect(roJson.tag).toBe("a b")
        expect(roJson.decoded).toBe("OpenCorvus 🚀")
        expect(roJson.unb64).toBe("hello:world")
        expect(roJson.hasReadSchema).toBe(true)
        expect(roJson.queryRequired).toEqual(["q"])

        // 2. `allow_mutations: true` unlocks non-readonly MCP/extension tools alongside builtin editors.
        const rwRes = await runScript.execute(
          {
            allow_mutations: true,
            code: `
              const createSchema = tools.schema("mcp_ticket_create");
              const created = JSON.parse((await tools.mcp_ticket_create({ title: "Fix shell loop" })).output);
              return {
                availableNames: tools.available().map((t) => t.name),
                required: createSchema?.required ?? [],
                ticketId: created.id,
              };
            `,
          },
          baseCtx,
        )
        const rwJson = JSON.parse(rwRes.output.slice("Result:\n".length))
        expect(rwJson.availableNames).toEqual(["read", "edit", "mcp_ticket_query", "mcp_ticket_create"])
        expect(rwJson.required).toEqual(["title"])
        expect(rwJson.ticketId).toBe("T-101")
        expect(invocations).toEqual([{ name: "mcp_ticket_create", args: { title: "Fix shell loop" } }])
      },
    })
  }, 45_000)
})
