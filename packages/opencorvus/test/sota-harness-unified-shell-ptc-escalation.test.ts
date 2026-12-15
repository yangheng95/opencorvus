import { conversationAuthority } from "./fixture/conversation-authority"
import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { ModelMessage } from "ai"
import { PrimaryAssistantRegistry } from "@/agent/primary-assistant-registry"
import { sessionRuntimeFromNativeAgent } from "@/agent/session-agent-runtime"
import { CapabilityRules } from "@/capability/rules"
import { CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS } from "@/capability/routine-tools"
import { Identifier } from "@/id/id"
import { PermissionAuthority } from "@/permission/authority"
import {
  isWorkspaceReadOnlyBuiltin,
  isWorkspaceSerializedBuiltin,
  permissionDescriptor,
} from "@/permission/invocation"
import { Instance } from "@/project/instance"
import type { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import {
  composeRuntimeProfile,
  ExtensionHost,
  listRuntimeProfiles,
  registerRuntimeProfile,
  resolveRuntimeProfile,
  UnknownRuntimeProfileError,
  unregisterRuntimeProfile,
} from "@/runtime/extension-host"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionEventLog } from "@/session/event-log"
import { SessionHarnessDriver } from "@/session/harness-driver"
import type { Message } from "@/session/message"
import { composeSystemPrompt } from "@/session/prompt-assembler"
import { SessionProcessor } from "@/session/processor"
import { SystemPrompt } from "@/session/system"
import { SessionRuntimeContext } from "@/session/runtime-context"
import { Database } from "@/storage/db"
import {
  buildPersistentPowerShellWorkerScript,
  detectPersistentShellFlavor,
  isPersistentShellSupported,
  PersistentShellRegistry,
} from "@/shell/persistent-shell"
import { ProcessSupervisor } from "@/shell/process-supervisor"
import { Shell } from "@/shell/shell"
import { which } from "@/util/which"
import { Skill } from "@/skill/skill"
import type { ResolvedSkillSurface } from "@/skill/surface"
import { BashTool } from "@/tool/bash"
import { ProcessTool } from "@/tool/process"
import { RunScriptTool } from "@/tool/run-script"
import { visibleChatSkillNames } from "@/tool/surface-resolver"
import { TodoTool } from "@/tool/todo"
import { Tool } from "@/tool/tool"
import { resetMemoryDatabase } from "./fixture/memory"

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeFakeModel(input: {
  providerID: string
  apiId: string
  npm: string
}): Provider.Model {
  return {
    id: `${input.providerID}/${input.apiId}`,
    providerID: input.providerID,
    name: input.apiId,
    family: input.apiId,
    api: {
      id: input.apiId,
      url: "https://api.example.test/v1",
      npm: input.npm,
    },
    status: "active",
    headers: {},
    options: {},
    cost: {
      input: 0,
      output: 0,
      cache: { read: 0, write: 0 },
    },
    limit: {
      context: 128_000,
      output: 16_384,
    },
    capabilities: {
      temperature: true,
      reasoning: true,
      attachment: false,
      toolcall: true,
      input: { text: true, audio: false, image: false, video: false, pdf: false },
      output: { text: true, audio: false, image: false, video: false, pdf: false },
      interleaved: false,
    },
    release_date: "2026-01-01",
  } as Provider.Model
}

function makeUserMessage(sessionID: string, id: string, text: string): Message.WithParts {
  return {
    info: {
      id,
      sessionID,
      role: "user",
      author: "user",
      agent: "coding",
      model: { providerID: "deepseek", modelID: "deepseek-reasoner" },
      time: { created: Date.now() },
    } as Message.User,
    parts: [
      {
        id: Identifier.ascending("part"),
        sessionID,
        messageID: id,
        type: "text",
        text,
      } as Message.TextPart,
    ],
  }
}

afterEach(async () => {
  delete process.env.OPENCORVUS_SANDBOX_MODE
  for (const profile of listRuntimeProfiles()) {
    if (profile.id !== "cli-minimal" && profile.id !== "studio-full") {
      unregisterRuntimeProfile(profile.id)
    }
  }
  await PersistentShellRegistry.disposeAll("test cleanup").catch(() => undefined)
  await Instance.disposeAll()
  await resetMemoryDatabase()
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("SOTA Harness Alignment: KV Cache, Cross-Platform Persistent Shell, Controlled PTC, Sandbox Escalation, and HarnessPort", () => {
  test("Pillar 1A: ProviderTransform preserves structured json and error-json tool outputs alongside system updates", async () => {
    const deepseekModel = makeFakeModel({
      providerID: "deepseek",
      apiId: "deepseek-reasoner",
      npm: "@ai-sdk/openai-compatible",
    })
    const stablePrefix = "STATIC_SYSTEM_BASELINE_V1"
    const volatileBody = "[Active Todo State]\n- [in_progress] step 1"

    const buildMessages = (toolOutput: { type: "json" | "error-json"; value: Record<string, unknown> }): ModelMessage[] => [
      { role: "system", content: stablePrefix },
      { role: "system", content: volatileBody },
      { role: "user", content: [{ type: "text", text: "Inspect build status" }] },
      {
        role: "assistant",
        content: [{ type: "tool-call", toolCallId: "call_json_1", toolName: "status_probe", input: {} }],
      },
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "call_json_1",
            toolName: "status_probe",
            output: toolOutput as never,
          },
        ],
      },
    ]

    for (const type of ["json", "error-json"] as const) {
      const input = buildMessages({ type, value: { progress: 6 } })
      const transformed = await ProviderTransform.message(input, deepseekModel)
      expect(transformed.map((message) => message.role)).toEqual(["system", "system", "user", "assistant", "tool"])
      expect(transformed[1]?.content).toBe(volatileBody)
      expect(transformed.at(-1)?.content).toMatchObject([
        { type: "tool-result", output: { type, value: { progress: 6 } } },
      ])
    }
  })

  test("Pillar 1B: @skill directives accumulate monotonically across turns while freezing system[0] <available_skills> baseline", async () => {
    const dir = await makeTempDir("oc-skill-prefix-")
    const skillAlphaDir = path.join(dir, ".opencorvus", "skills", "alpha-guide")
    const skillBetaDir = path.join(dir, ".opencorvus", "skills", "beta-guide")
    await fs.mkdir(skillAlphaDir, { recursive: true })
    await fs.mkdir(skillBetaDir, { recursive: true })
    await fs.writeFile(
      path.join(skillAlphaDir, "SKILL.md"),
      "---\nname: alpha-guide\ndescription: Alpha domain guide\n---\nAlpha body\n",
      "utf8",
    )
    await fs.writeFile(
      path.join(skillBetaDir, "SKILL.md"),
      "---\nname: beta-guide\ndescription: Beta domain guide\n---\nBeta body\n",
      "utf8",
    )

    await Instance.provide({
      directory: dir,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Skill Continuity" })
        const codingAgent = await PrimaryAssistantRegistry.get("coding")
        expect(codingAgent).toBeDefined()

        const m1 = makeUserMessage(session.id, Identifier.ascending("message"), 'Start task with @skill("alpha-guide")')
        const m2 = makeUserMessage(session.id, Identifier.ascending("message"), "Now continue to phase two")
        const m3 = makeUserMessage(session.id, Identifier.ascending("message"), 'Also apply @skill("beta-guide")')

        expect(visibleChatSkillNames([m1])).toEqual(["alpha-guide"])
        expect(visibleChatSkillNames([m1, m2])).toEqual(["alpha-guide"])
        expect(visibleChatSkillNames([m1, m2, m3])).toEqual(["alpha-guide", "beta-guide"])

        const alphaSkill = await Skill.get("alpha-guide")
        const betaSkill = await Skill.get("beta-guide")
        expect(alphaSkill).toBeDefined()
        expect(betaSkill).toBeDefined()

        const buildSurface = (explicitNames: readonly string[]): ResolvedSkillSurface => ({
          family: "production",
          tool_id: "skill",
          agent: "coding",
          base_role: "coding",
          scope: "session",
          tool_available: true,
          unmounted_pool_count: 2 - explicitNames.length,
          skills: [alphaSkill!, betaSkill!].map((item) => ({
            name: item.name,
            description: item.description,
            location: item.location,
            enabled: explicitNames.includes(item.name),
            skill: item,
          })),
        })

        const surfaceTurn1 = buildSurface(visibleChatSkillNames([m1]))
        const turn1Skills = SystemPrompt.sessionSkills({
          sessionID: session.id,
          surface: surfaceTurn1,
        })
        expect(turn1Skills.stable).toContain("- alpha-guide: Alpha domain guide")
        Database.immediateTransaction((db) => turn1Skills.commitBaseline!(db))

        const surfaceTurn2 = buildSurface(visibleChatSkillNames([m1, m2]))
        const turn2Skills = SystemPrompt.sessionSkills({
          sessionID: session.id,
          surface: surfaceTurn2,
        })
        expect(turn2Skills.stable).toBe(turn1Skills.stable)
        expect(turn2Skills.currentEntries).toEqual(turn2Skills.baselineEntries)

        // Simulate full process restart: durable SessionEventLog baseline keeps `system[0]` byte-identical!
        SystemPrompt.clearSession(session.id)
        const surfaceTurn3 = buildSurface(visibleChatSkillNames([m1, m2, m3]))
        const turn3Skills = SystemPrompt.sessionSkills({
          sessionID: session.id,
          surface: surfaceTurn3,
        })
        expect(turn3Skills.stable).toBe(turn1Skills.stable)
        expect(SessionRuntimeContext.diffSkillCatalog(turn3Skills.baselineEntries, turn3Skills.currentEntries).added)
          .toEqual(["beta-guide"])

        const runtimeAgent = sessionRuntimeFromNativeAgent(codingAgent!)
        const fakeModel = makeFakeModel({
          providerID: "deepseek",
          apiId: "deepseek-reasoner",
          npm: "@ai-sdk/openai-compatible",
        })
        const assembled1 = await composeSystemPrompt({
          agentID: "coding",
          agent: runtimeAgent,
          model: fakeModel,
          sessionID: session.id,
          system: [turn1Skills.stable ?? ""],
          systemLabels: ["skills"],
        })
        const assembled3 = await composeSystemPrompt({
          agentID: "coding",
          agent: runtimeAgent,
          model: fakeModel,
          sessionID: session.id,
          system: [turn3Skills.stable ?? ""],
          systemLabels: ["skills"],
        })
        expect(assembled3).toEqual(assembled1)
      },
    })
  })

  test("Pillar 2A & 2B: PersistentShellRegistry supports native PowerShell/POSIX state across turns and unifies with ProcessTool list/stop", async () => {
    expect(detectPersistentShellFlavor("pwsh.exe")).toBe("powershell")
    expect(detectPersistentShellFlavor("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe")).toBe("powershell")
    expect(detectPersistentShellFlavor("/bin/bash")).toBe("posix")
    expect(detectPersistentShellFlavor("cmd.exe")).toBe("unsupported")
    expect(isPersistentShellSupported("pwsh")).toBe(true)
    expect(isPersistentShellSupported("cmd.exe")).toBe(false)
    expect(buildPersistentPowerShellWorkerScript()).toContain("__OC_OUT_")

    const dir = await makeTempDir("oc-persistent-shell-")
    const subDir = path.join(dir, "nested-step")
    await fs.mkdir(subDir, { recursive: true })

    await Instance.provide({
      directory: dir,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Unified Persistent Shell" })
        const executionAuthority = await conversationAuthority(session.id)
        const preferredShell = Shell.preferred()
        const flavor = detectPersistentShellFlavor(preferredShell)
        expect(flavor === "powershell" || flavor === "posix").toBe(true)

        const bash = await BashTool.init()
        const procTool = await ProcessTool.init()
        const executionSurface = Tool.executionSurface(
          CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
          CapabilityRules.fromConfig({ "*": "allow" }),
        )
        const makeCtx = (callID: string): Tool.Context => ({
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          agent: "coding",
          abort: new AbortController().signal,
          callID,
          messages: [],
          executionAuthority,
          executionSurface,
          metadata: () => {},
        })

        const cmd1 =
          flavor === "powershell"
            ? `$myLocal = '你好SOTA'; $env:OC_PERSIST_FLAG = 'active'; function Get-Tag { "tag:$myLocal" }; Set-Location -LiteralPath 'nested-step'; Write-Output "init=$(Get-Tag)"`
            : `myLocal='你好SOTA'; export OC_PERSIST_FLAG='active'; get_tag() { printf 'tag:%s' "$myLocal"; }; cd nested-step && printf 'init=%s\\n' "$(get_tag)"`

        const res1 = await bash.execute(
          {
            command: cmd1,
            description: "Initialize persistent shell state",
            shell_id: "sota-shell",
          },
          makeCtx("call_ps_1"),
        )
        expect(res1.metadata.exit).toBe(0)
        expect(res1.output).toContain("init=tag:你好SOTA")

        const cmd2 =
          flavor === "powershell"
            ? `Write-Output "again=$(Get-Tag)|env=$($env:OC_PERSIST_FLAG)|leaf=$(Split-Path -Leaf (Get-Location))" `
            : `printf 'again=%s|env=%s|leaf=%s\\n' "$(get_tag)" "$OC_PERSIST_FLAG" "$(basename "$PWD")"`

        const res2 = await bash.execute(
          {
            command: cmd2,
            description: "Verify persistent shell variables and cwd",
            shell_id: "sota-shell",
          },
          makeCtx("call_ps_2"),
        )
        expect(res2.metadata.exit).toBe(0)
        expect(res2.output).toContain("again=tag:你好SOTA|env=active|leaf=nested-step")

        const listed = await procTool.execute({ action: "list" }, makeCtx("call_proc_list"))
        expect(listed.metadata.count).toBe(1)
        expect(listed.metadata.persistentShells).toHaveLength(1)
        expect(listed.metadata.persistentShells?.[0]?.shellID).toBe("sota-shell")
        expect(listed.metadata.persistentShells?.[0]?.commandCount).toBe(2)
        expect(listed.output).toContain("shell:sota-shell")

        const pid = listed.metadata.persistentShells?.[0]?.pid
        if (typeof pid !== "number") throw new Error("The persistent worker needs its physical process ID")
        const observed = await procTool.execute(
          { action: "output", process_id: pid }, makeCtx("call_proc_output"),
        )
        expect(observed.metadata.snapshot).toMatchObject({ id: "shell:sota-shell", pid, sessionID: session.id })
        const other = await Session.create({ kind: "assistant", title: "Independent process scope" })
        await expect(procTool.execute({ action: "stop", process_id: pid }, {
          ...makeCtx("call_foreign_stop"), sessionID: other.id, executionAuthority: await conversationAuthority(other.id),
        })).rejects.toThrow(`Background process '${pid}' was not found in session ${other.id}.`)
        const stopped = await procTool.execute(
          { action: "stop", process_id: pid }, makeCtx("call_proc_stop"),
        )
        expect(stopped.metadata.stoppedPersistentShellID).toBe("sota-shell")
        const reopened = await bash.execute(
          { shell_id: "sota-shell", command: "echo restarted", description: "Start a fresh shell" },
          makeCtx("call_proc_reopen"),
        )
        expect(reopened.metadata.exit).toBe(0)
        expect(PersistentShellRegistry.list(session.id)).toMatchObject([{ shellID: "sota-shell", commandCount: 1 }])
        const named = await procTool.execute(
          { action: "stop", process_id: "shell:sota-shell" }, makeCtx("call_named_stop"),
        )
        expect(named.metadata.stoppedPersistentShellID).toBe("sota-shell")

        // Explicitly exercise native PowerShell (`pwsh` / `powershell`) persistent worker when available on host
        const psExe = which("pwsh") ?? (process.platform === "win32" ? which("powershell") : null)
        if (psExe) {
          const psSpawnInput = {
            shell: psExe,
            cwd: dir,
            env: { ...process.env },
            spawn: (opts: {
              command: string
              shell: string
              cwd: string
              env: NodeJS.ProcessEnv
              stdin: "pipe"
              terminateChildrenOnRootExit: false
            }) => ProcessSupervisor.spawnHostShell(opts),
          }
          const ps1 = await PersistentShellRegistry.execute({
            sessionID: session.id,
            shellID: "explicit-pwsh",
            command: `$psGreeting = '你好PowerShell'; $env:OC_PS_ENV = '77'; function Format-Ps { "ps:$psGreeting" }; Set-Location -LiteralPath 'nested-step'; Write-Output (Format-Ps)`,
            timeoutMs: 15_000,
            abort: new AbortController().signal,
            spawnInput: psSpawnInput,
          })
          expect(ps1.exitCode).toBe(0)
          expect(ps1.stdout.trim()).toBe("ps:你好PowerShell")

          const ps2 = await PersistentShellRegistry.execute({
            sessionID: session.id,
            shellID: "explicit-pwsh",
            command: `Write-Output "persist=$(Format-Ps)|env=$($env:OC_PS_ENV)|dir=$(Split-Path -Leaf (Get-Location))"`,
            timeoutMs: 15_000,
            abort: new AbortController().signal,
            spawnInput: psSpawnInput,
          })
          expect(ps2.exitCode).toBe(0)
          expect(ps2.stdout.trim()).toBe("persist=ps:你好PowerShell|env=77|dir=nested-step")

          const psStopped = await procTool.execute(
            { action: "stop", process_id: "shell:explicit-pwsh" },
            makeCtx("call_proc_stop_ps"),
          )
          expect(psStopped.metadata.stoppedPersistentShellID).toBe("explicit-pwsh")
        }
      },
    })
  })

  test("Pillar 2C: ToolLoopState calibrates post-completion timestamp so long-running (>120s) identical tool calls still trigger loop protection", () => {
    const { evaluateRepeatedToolCall, REPEATED_CALL_RUN_IDLE_MS, REPEATED_CALL_SOFT_THRESHOLD } =
      SessionProcessor.RepeatedCallTestHooks
    const state = SessionProcessor.createToolLoopState("long-cmd-session")
    const args = { command: "bun run slow-suite", description: "Run slow suite" }

    // Each call runs for 180_000ms (> REPEATED_CALL_RUN_IDLE_MS = 120_000ms),
    // and the model re-invokes the exact same call 5_000ms after completion.
    let clock = 1_000
    const actions: string[] = []
    for (let i = 0; i <= REPEATED_CALL_SOFT_THRESHOLD; i++) {
      const decision = evaluateRepeatedToolCall(state, "bash", args, clock, `msg_${i}`, undefined, "user_turn_1")
      actions.push(decision.action)
      if (decision.action === "allow") {
        clock += REPEATED_CALL_RUN_IDLE_MS + 60_000 // 180s execution duration
        decision.recordCompletion({ output: "identical output", metadata: { exit: 0 } }, clock)
        clock += 5_000 // 5s post-completion idle gap before next retry
      }
    }
    expect(actions.slice(0, REPEATED_CALL_SOFT_THRESHOLD).every((a) => a === "allow")).toBe(true)
    expect(actions.at(-1)).toBe("advisory_allow")
  })

  test("Pillar 4: run_script(allow_mutations: true) orchestrates multi-file reads, apply_patch, write, and todo in one QuickJS turn while enforcing capability boundaries", async () => {
    expect(isWorkspaceReadOnlyBuiltin("run_script", {})).toBe(true)
    expect(isWorkspaceReadOnlyBuiltin("run_script", { allow_mutations: false })).toBe(true)
    expect(isWorkspaceReadOnlyBuiltin("run_script", { allow_mutations: true })).toBe(false)
    expect(isWorkspaceSerializedBuiltin("run_script", {})).toBe(false)
    expect(isWorkspaceSerializedBuiltin("run_script", { allow_mutations: true })).toBe(true)

    const dir = await makeTempDir("oc-ptc-mutate-")
    await fs.writeFile(path.join(dir, "a.ts"), "export const a = 1\n", "utf8")
    await fs.writeFile(path.join(dir, "b.ts"), "export const b = 2\n", "utf8")

    await Instance.provide({
      directory: dir,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "PTC Controlled Mutations" })
        const executionAuthority = await conversationAuthority(session.id)
        const runScript = await RunScriptTool.init()
        const fullSurface = Tool.executionSurface(
          CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
          CapabilityRules.fromConfig({ "*": "allow" }),
        )
        const makeCtx = (surface: Tool.Context["executionSurface"], callID: string): Tool.Context => ({
          sessionID: session.id,
          messageID: Identifier.ascending("message"),
          agent: "coding",
          abort: new AbortController().signal,
          callID,
          messages: [],
          executionAuthority,
          executionSurface: surface,
          metadata: () => {},
        })

        // 1. Default allow_mutations=false rejects write calls with explicit observation-only error
        await expect(
          runScript.execute(
            {
              code: `await tools.call("write", { filePath: "blocked.txt", content: "nope" })`,
            },
            makeCtx(fullSurface, "call_ptc_ro"),
          ),
        ).rejects.toThrow("Tool 'write' is denied by the current execution surface")

        // 2. Read-only subagent surface cannot escalate via allow_mutations: true
        const readOnlySubagentSurface = Tool.executionSurface(
          ["read", "glob", "search_code", "run_script"],
          CapabilityRules.fromConfig({
            "*": "allow",
            write: "deny",
            edit: "deny",
            apply_patch: "deny",
          }),
        )
        await expect(
          runScript.execute(
            {
              allow_mutations: true,
              code: `await tools.call("write", { filePath: "subagent-blocked.txt", content: "nope" })`,
            },
            makeCtx(readOnlySubagentSurface, "call_ptc_subagent"),
          ),
        ).rejects.toThrow("Tool 'write' is denied by the current execution surface")

        // 3. Authorized coding surface with allow_mutations: true reads & patches multiple files + updates todo in 1 turn
        const result = await runScript.execute(
          {
            allow_mutations: true,
            description: "Batch read and patch two TypeScript modules",
            code: `
              const available = tools.available()
              const [ra, rb] = await Promise.all([
                tools.read({ filePath: "a.ts" }),
                tools.read({ filePath: "b.ts" }),
              ])
              const patch = [
                "*** Begin Patch",
                "*** Update File: a.ts",
                "@@",
                "-export const a = 1",
                "+export const a = 10",
                "*** Update File: b.ts",
                "@@",
                "-export const b = 2",
                "+export const b = 20",
                "*** End Patch",
              ].join("\\n")
              await tools.apply_patch({ patchText: patch })
              await tools.write({ filePath: "sum.ts", content: "export const total = 30\\n" })
              await tools.todo({
                action: "write",
                todos: [{ content: "Batch PTC refactor complete", status: "completed", priority: "high" }],
              })
              return {
                hasApplyPatch: available.some((entry: { name: string }) => entry.name === "apply_patch"),
                readBoth: ra.output.includes("a = 1") && rb.output.includes("b = 2"),
              }
            `,
          },
          makeCtx(fullSurface, "call_ptc_mut"),
        )
        expect(result.metadata.rpcCalls).toBe(5)
        expect(result.metadata.allowMutations).toBe(true)
        expect(result.output).toContain('"hasApplyPatch": true')
        expect(result.output).toContain('"readBoth": true')
        expect(await fs.readFile(path.join(dir, "a.ts"), "utf8")).toBe("export const a = 10\n")
        expect(await fs.readFile(path.join(dir, "b.ts"), "utf8")).toBe("export const b = 20\n")
        expect(await fs.readFile(path.join(dir, "sum.ts"), "utf8")).toBe("export const total = 30\n")
        const todoReader = await TodoTool.init()
        const todoReadRes = await todoReader.execute({ action: "read" }, makeCtx(fullSurface, "call_todo_verify"))
        expect(todoReadRes.output).toContain("Batch PTC refactor complete")
      },
    })
  })

  test("Pillar 5: sandbox_permissions='require_escalated' enforces justification, isolates grant_key, and pauses for operator approval under explicit sandbox even in full_access mode", async () => {
    const dir = await makeTempDir("oc-sandbox-escalate-")
    process.env.OPENCORVUS_SANDBOX_MODE = "workspace-write"

    await Instance.provide({
      directory: dir,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "Sandbox Escalation Approval" })
        const executionAuthority = await conversationAuthority(session.id)

        // Missing justification fails immediately during permission descriptor building
        await expect(
          permissionDescriptor({
            providerKind: "builtin",
            providerID: "opencorvus.builtin",
            toolName: "bash",
            args: {
              command: "git status",
              description: "Check git status",
              sandbox_permissions: "require_escalated",
            },
          }),
        ).rejects.toThrow("justification' is required")

        // Combining require_escalated with persistent shell_id fails immediately
        await expect(
          permissionDescriptor({
            providerKind: "builtin",
            providerID: "opencorvus.builtin",
            toolName: "bash",
            args: {
              command: "git status",
              description: "Check git status",
              sandbox_permissions: "require_escalated",
              justification: "Need host git access",
              shell_id: "default",
            },
          }),
        ).rejects.toThrow("cannot be combined with persistent 'shell_id'")

        const normalDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "opencorvus.builtin",
          toolName: "bash",
          args: { command: "echo escalated_ok", description: "Echo marker" },
        })
        const escalatedDesc = await permissionDescriptor({
          providerKind: "builtin",
          providerID: "opencorvus.builtin",
          toolName: "bash",
          args: {
            command: "echo escalated_ok",
            description: "Echo marker",
            sandbox_permissions: "require_escalated",
            justification: "Commit metadata outside workspace-write sandbox",
          },
        })
        expect(normalDesc).toBeDefined()
        expect(escalatedDesc).toBeDefined()
        expect(escalatedDesc!.summary).toContain("[sandbox-escalated: Commit metadata outside workspace-write sandbox]")
        expect(escalatedDesc!.scope.grant_key).toBeDefined()
        expect(escalatedDesc!.scope.grant_key !== normalDesc!.scope.grant_key).toBe(true)
        expect((escalatedDesc!.scope.grant_pattern as Record<string, unknown>).sandbox_escalated).toBe(true)

        const bash = await BashTool.init()
        const executionSurface = Tool.executionSurface(
          CONVERSATION_CODING_CORE_ROUTINE_TOOL_IDS,
          CapabilityRules.fromConfig({ "*": "allow" }),
        )
        const msgID = Identifier.ascending("message")
        const callID = "call_escalated_1"
        const args = {
          command: "echo ESCALATED_HOST_EXEC_OK",
          description: "Run host command after escalation approval",
          sandbox_permissions: "require_escalated" as const,
          justification: "Verify approved single-command sandbox bypass",
        }

        const executionPromise = PermissionAuthority.authorizeAndExecute(
          {
            projectID: Instance.project.id,
            sessionID: session.id,
            messageID: msgID,
            toolCallID: callID,
            providerKind: "builtin",
            providerID: "opencorvus.builtin",
            toolName: "bash",
            args,
          },
          () =>
            bash.execute(args, {
              sessionID: session.id,
              messageID: msgID,
              agent: "coding",
              abort: new AbortController().signal,
              callID,
              messages: [],
              executionAuthority,
              executionSurface,
              metadata: () => {},
            }),
        )

        // Wait until PermissionAuthority records the pending ask request
        let pending = await PermissionAuthority.list()
        for (let attempt = 0; pending.length === 0 && attempt < 40; attempt++) {
          await Bun.sleep(15)
          pending = await PermissionAuthority.list()
        }
        expect(pending).toHaveLength(1)
        const req = pending[0]!
        expect(req.mode).toBe("ask")
        expect(req.summary).toContain("sandbox-escalated")

        // Approve through HTTP /permission/:requestID/reply (which routes through SessionHarnessDriver)
        const replyRes = await Server.App().request(`/permission/${req.id}/reply`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-directory": dir,
          },
          body: JSON.stringify({
            decision: "allow_once",
            actorID: "operator-e2e",
            message: "Approved single escalated command",
          }),
        })
        expect(replyRes.status).toBe(200)
        const replyJson = (await replyRes.json()) as { decision: string }
        expect(replyJson.decision).toBe("allow_once")

        const bashResult = await executionPromise
        expect(bashResult.metadata.exit).toBe(0)
        expect(bashResult.metadata.sandbox_escalated).toBe(true)
        expect(bashResult.output).toContain("ESCALATED_HOST_EXEC_OK")
        expect(bashResult.output).toContain("sandbox_permissions: escalated")

        const decisionEvents = SessionEventLog.list(session.id, { kinds: ["permission_decision"] })
        expect(decisionEvents.length).toBeGreaterThanOrEqual(1)
        expect(decisionEvents.at(-1)?.payload.decision).toBe("allow_once")
      },
    })
  })

  test("Pillar 6: Composable RuntimeProfile with requiredFeatures and HTTP /session/:id/inbox convergence through SessionHarnessDriver", async () => {
    const custom = registerRuntimeProfile(
      composeRuntimeProfile({
        id: "ci-vcs-headless",
        base: "cli-minimal",
        description: "Headless CI profile enabling VCS without schedulers",
        features: {
          vcs: true,
          schedulers: false,
        },
      }),
    )
    expect(resolveRuntimeProfile("ci-vcs-headless")).toEqual(custom)
    expect(custom.features.agentLoop).toBe(true)
    expect(custom.features.vcs).toBe(true)
    expect(custom.features.schedulers).toBe(false)
    expect(() =>
      registerRuntimeProfile(composeRuntimeProfile({ id: "studio-full", base: "cli-minimal" })),
    ).toThrow("Cannot overwrite built-in")
    expect(() => resolveRuntimeProfile("non-existent-profile")).toThrow(UnknownRuntimeProfileError)

    const host = ExtensionHost.create({
      profile: "ci-vcs-headless",
      featureOverrides: { memoryOrganizer: true },
    })
    const vcsReg = await host.register({
      id: "test:vcs",
      kind: "subsystem",
      requiredFeatures: ["vcs", "memoryOrganizer"],
      register(ctx) {
        ctx.registerService("svc:vcs", { ready: true })
      },
    })
    const schedReg = await host.register({
      id: "test:schedulers",
      kind: "subsystem",
      requiredFeatures: ["schedulers"],
      register(ctx) {
        ctx.registerService("svc:schedulers", { ready: true })
      },
    })
    expect(vcsReg.status).toBe("registered")
    expect(schedReg.status).toBe("skipped")
    expect(host.getService("svc:vcs")).toEqual({ ready: true })
    await host.dispose()

    const dir = await makeTempDir("oc-harness-inbox-")
    await Instance.provide({
      directory: dir,
      fn: async () => {
        const session = await Session.create({ kind: "assistant", title: "HarnessPort Inbox Route" })
        const inboxRes1 = await Server.App().request(`/session/${session.id}/inbox`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-directory": dir,
          },
          body: JSON.stringify({
            requestID: "req_steer_dedup_1",
            lane: "next_step",
            wakeup: false,
            parts: [{ type: "text", text: "Focus on core protocol tests" }],
          }),
        })
        expect(inboxRes1.status).toBe(200)
        const payload1 = (await inboxRes1.json()) as {
          accepted: boolean
          deduplicated: boolean
          item: { lane: string }
        }
        expect(payload1.accepted).toBe(true)
        expect(payload1.deduplicated).toBe(false)
        expect(payload1.item.lane).toBe("next_step")

        const inboxRes2 = await Server.App().request(`/session/${session.id}/inbox`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-opencorvus-directory": dir,
          },
          body: JSON.stringify({
            requestID: "req_steer_dedup_1",
            lane: "next_step",
            wakeup: false,
            parts: [{ type: "text", text: "Focus on core protocol tests" }],
          }),
        })
        expect(inboxRes2.status).toBe(200)
        const payload2 = (await inboxRes2.json()) as { deduplicated: boolean }
        expect(payload2.deduplicated).toBe(true)

        const snap = await SessionHarnessDriver.open(session.id).snapshot()
        expect(snap.pendingInboxCount).toBe(1)
      },
    })
  })
})
