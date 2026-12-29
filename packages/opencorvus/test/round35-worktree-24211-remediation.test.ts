import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { ACP } from "@/acp/agent"
import { Config } from "@/config/config"
import { createDecisionLog } from "@/decision-log"
import { insertEngineInteractionRequest } from "@/engine/interaction-request"
import { listMailbox } from "@/engine/mailbox"
import { EngineInteractionRequestTable, EngineTaskTable } from "@/engine/engine.sql"
import { File } from "@/file"
import { Identifier } from "@/id/id"
import { createDeliverySliceContractTools } from "@/orchestrator/delivery-slice-contract-tools"
import { Instance } from "@/project/instance"
import { ProtocolEventTable } from "@/protocol/protocol.sql"
import { ProviderInUseByAutomationError } from "@/provider/removal"
import { create as createAutomation, update as updateAutomation } from "@/scheduler/automation/commands"
import { Server } from "@/server/server"
import { Session } from "@/session"
import { SessionCommand } from "@/session/command-exec"
import { SessionInbox } from "@/session/inbox"
import { isStrandedDirectInputInTransaction } from "@/session/inbox-replay"
import { SessionEventLog } from "@/session/event-log"
import { PromptInput } from "@/session/prompt/schema"
import { preflightUserMessageModel } from "@/session/prompt/parts"
import { MessageTable, SessionPromptOwnerTable } from "@/session/session.sql"
import { EffectiveConfig } from "@/config/effective"
import { resolveSessionMessageIdentity } from "@/session/message-identity"
import { Database, eq } from "@/storage/db"
import { RuntimeCapabilityCatalog } from "@/tool/capability-runtime-catalog"
import { HostSessionMcpRuntime } from "@/mcp/host-session-runtime"

const cleanupDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  cleanupDirs.push(dir)
  return dir
}

async function writeCanonicalProjectConfig(dir: string, config: Record<string, unknown>) {
  const configDir = path.join(dir, ".opencorvus")
  await fs.mkdir(configDir, { recursive: true })
  await fs.writeFile(path.join(configDir, "opencorvus.jsonc"), JSON.stringify(config, null, 2), "utf8")
}

function runGit(cwd: string, args: string[]) {
  execFileSync("git", args, {
    cwd,
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "R35 Test",
      GIT_AUTHOR_EMAIL: "r35@example.com",
      GIT_COMMITTER_NAME: "R35 Test",
      GIT_COMMITTER_EMAIL: "r35@example.com",
    },
  })
}

afterEach(async () => {
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop()!
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe("Round 35 Worktree Remediation Positive Contracts (EE-01..EE-03, EF-01..EF-05, EG-04, EH-04)", () => {
  test("EF-01: session-attached MCP server publishes under host-session owner without conflicting with project mcp-config revision", async () => {
    const dir = await makeTempDir("opencorvus-r35-ef01-")
    const scriptPath = path.join(dir, "mock-mcp.mjs")
    await fs.writeFile(
      scriptPath,
      [
        `import readline from "node:readline"`,
        `const rl = readline.createInterface({ input: process.stdin })`,
        `rl.on("line", (line) => {`,
        `  if (!line.trim()) return`,
        `  const msg = JSON.parse(line)`,
        `  if (msg.method === "initialize") {`,
        `    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "scoped", version: "1.0.0" } } }) + "\\n")`,
        `  } else if (msg.method === "tools/list") {`,
        `    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping_scoped", description: "Ping scoped", inputSchema: { type: "object", properties: {} } }] } }) + "\\n")`,
        `  } else if (msg.method === "prompts/list") {`,
        `    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { prompts: [] } }) + "\\n")`,
        `  } else if (msg.method === "resources/list") {`,
        `    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { resources: [] } }) + "\\n")`,
        `  }`,
        `})`,
      ].join("\n"),
      "utf8",
    )

    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const attachedSession = await Session.create({ kind: "assistant", title: "Attached MCP" })
        const plainFork = await Session.create({ kind: "assistant", title: "Plain Fork" })
        const config = await Config.get()
        const controller = new AbortController()
        const detach = await HostSessionMcpRuntime.attachSessionServers(
          attachedSession.id,
          { scoped: { type: "local", command: [process.execPath, scriptPath] } },
          controller.signal,
        )
        try {
          const first = await RuntimeCapabilityCatalog.snapshot({
            config,
            sessionID: attachedSession.id,
            agentID: "coding",
            executionToolIDs: ["read"],
            permission: [],
          })
          const second = await RuntimeCapabilityCatalog.snapshot({
            config,
            sessionID: plainFork.id,
            agentID: "coding",
            executionToolIDs: ["read"],
            permission: [],
          })

          const projectServers1 = first.snapshot.descriptors.filter(
            (entry) => entry.ref.kind === "mcp_server" && entry.ref.owner_ref === "mcp-config",
          )
          const projectServers2 = second.snapshot.descriptors.filter(
            (entry) => entry.ref.kind === "mcp_server" && entry.ref.owner_ref === "mcp-config",
          )
          expect(projectServers1).toEqual(projectServers2)
          expect(
            first.snapshot.descriptors.some(
              (entry) =>
                entry.ref.kind === "mcp_server" &&
                entry.ref.local_ref === "scoped" &&
                entry.ref.owner_ref.startsWith("host-session-mcp:"),
            ),
          ).toBe(true)
          expect(
            first.mcpToolParentBindings.some(
              (binding) =>
                binding.server_ref.local_ref === "scoped" &&
                binding.server_ref.owner_ref.startsWith("host-session-mcp:"),
            ),
          ).toBe(true)
          expect(second.snapshot.owner_revisions["mcp-config"]).toBe(first.snapshot.owner_revisions["mcp-config"])
        } finally {
          await detach()
        }
      },
    })
  }, { timeout: 30_000 })

  test("EF-02: DELETE /provider/:id returns 409 when active project automation explicitly requires that provider and commits 200 after pausing", async () => {
    const dir = await makeTempDir("opencorvus-r35-ef02-")
    await writeCanonicalProjectConfig(dir, {
      $schema: "https://opencorvus.ai/config.json",
      provider: {
        "r35-retire": {
          name: "R35 Retire Provider",
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "http://127.0.0.1:24229/v1", apiKey: "test-key" },
          models: { alpha: { name: "Alpha" } },
        },
        "r35-keep": {
          name: "R35 Keep Provider",
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "http://127.0.0.1:24229/v1", apiKey: "test-key" },
          models: { beta: { name: "Beta" } },
        },
      },
      model: "r35-keep/beta",
    })

    const { automationID } = await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "assistant", title: "EF-02 Session" })
        const created = await createAutomation({
          name: "EF-02 Active Job",
          target: { scope: "session", sessionId: session.id },
          recurrence: "DTSTART;TZID=UTC:20270101T000000\nRRULE:FREQ=DAILY;COUNT=1",
          prompt: "Check release health",
          model: { providerID: "r35-retire", modelID: "alpha" },
        })
        return { automationID: created.id }
      },
    })

    const app = Server.App()
    const blocked = await app.request(
      `/provider/r35-retire?directory=${encodeURIComponent(dir)}`,
      { method: "DELETE" },
    )
    expect(blocked.status).toBe(409)
    const blockedBody = (await blocked.json()) as {
      name: string
      data: { providerID: string; scope: string; automationIDs: string[] }
    }
    expect(blockedBody.name).toBe(ProviderInUseByAutomationError.name)
    expect(blockedBody.data.providerID).toBe("r35-retire")
    expect(blockedBody.data.automationIDs).toContain(automationID)

    // Pause the automation, then provider deletion succeeds cleanly.
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await updateAutomation({
          id: automationID,
          expectedRevisionId: automationID,
          status: "paused",
        })
      },
    })

    const allowed = await app.request(
      `/provider/r35-retire?directory=${encodeURIComponent(dir)}`,
      { method: "DELETE" },
    )
    expect(allowed.status).toBe(200)
    const receipt = (await allowed.json()) as { status: string; providerID: string }
    expect(receipt.providerID).toBe("r35-retire")
    expect(receipt.status).toBe("committed")
  }, { timeout: 30_000 })

  test("EE-01: stranded direct user input under a dead prompt owner is detected before assistant creation and clears once replied", async () => {
    const dir = await makeTempDir("opencorvus-r35-ee01-")
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "assistant", title: "EE-01 Direct Crash" })
        const userMessageID = Identifier.ascending("message")
        const now = Date.now()
        Database.transaction((db) => {
          db.insert(MessageTable).values({
            id: userMessageID,
            session_id: session.id,
            time_created: now,
            time_updated: now,
            data: {
              role: "user",
              author: "user",
              agent: "coding",
              model: { providerID: "mock", modelID: "m1" },
              time: { created: now },
            },
          }).run()
          db.insert(SessionPromptOwnerTable).values({
            session_id: session.id,
            project_id: Instance.project.id,
            directory: dir,
            generation: "gen-dead-owner-ee01",
            owner_pid: 999999,
            owner_process_instance_id: "dead-proc-ee01",
            owner_occurrence_id: "dead-occ-ee01",
            time_acquired: now,
            inbox_wake_seq: 0,
            inbox_closing: false,
            active_input_message_id: userMessageID,
          }).run()
        })

        const beforeReply = Database.use((db) => isStrandedDirectInputInTransaction(db, session.id, userMessageID))
        expect(beforeReply).toBe(true)

        const assistantID = Identifier.ascending("message")
        Database.transaction((db) => {
          db.insert(MessageTable).values({
            id: assistantID,
            session_id: session.id,
            time_created: now + 10,
            time_updated: now + 10,
            data: {
              role: "assistant",
              parentID: userMessageID,
              agent: "coding",
              providerID: "mock",
              modelID: "m1",
              mode: "coding",
              path: { cwd: dir, root: dir },
              cost: 0,
              tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: now + 10, completed: now + 20 },
              finish: "stop",
            },
          }).run()
        })

        const afterReply = Database.use((db) => isStrandedDirectInputInTransaction(db, session.id, userMessageID))
        expect(afterReply).toBe(false)
      },
    })
  })

  test("EE-02: tool_result event uses logical outcome.time.end matching assistant_turn completion clock", async () => {
    const dir = await makeTempDir("opencorvus-r35-ee02-")
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "assistant", title: "EE-02 Logical Clock" })
        const userMessageID = Identifier.ascending("message")
        const assistantID = Identifier.ascending("message")
        const toolPartID = Identifier.ascending("part")
        const baseTime = Date.now() - 60_000
        const logicalCompletedAt = baseTime + 5_000

        await Session.updateMessage({
          id: userMessageID,
          sessionID: session.id,
          role: "user",
          author: "user",
          agent: "coding",
          model: { providerID: "mock", modelID: "m1" },
          time: { created: baseTime },
        })
        await Session.updateMessage({
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: userMessageID,
          agent: "coding",
          providerID: "mock",
          modelID: "m1",
          mode: "coding",
          path: { cwd: dir, root: dir },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: baseTime + 1_000 },
        })
        await Session.updatePart({
          id: toolPartID,
          sessionID: session.id,
          messageID: assistantID,
          type: "tool",
          callID: "call-ee02",
          tool: "bash",
          state: {
            status: "running",
            input: { command: "echo hi" },
            time: { start: baseTime + 2_000 },
          },
        })
        await Session.updatePart({
          id: toolPartID,
          sessionID: session.id,
          messageID: assistantID,
          type: "tool",
          callID: "call-ee02",
          tool: "bash",
          state: {
            status: "error",
            input: { command: "echo hi" },
            failure: {
              kind: "process_interrupted",
              name: "ProcessExecutionInterruptedError",
              message: "Process interrupted before restart",
              originSite: "recovery",
              classification: "tool-execution",
            },
            time: { start: baseTime + 2_000, end: logicalCompletedAt },
          },
        })
        await Session.updateMessage({
          id: assistantID,
          sessionID: session.id,
          role: "assistant",
          author: "coding",
          parentID: userMessageID,
          agent: "coding",
          providerID: "mock",
          modelID: "m1",
          mode: "coding",
          path: { cwd: dir, root: dir },
          cost: 0,
          tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
          time: { created: baseTime + 1_000, completed: logicalCompletedAt },
          finish: "error",
        })

        const events = SessionEventLog.list(session.id, { afterSeq: 0, limit: 50 })
        const toolResult = events.find((event) => event.kind === "tool_result")
        const assistantCompleted = events.find(
          (event) => event.kind === "assistant_turn" && (event.payload as { completed_at?: number }).completed_at === logicalCompletedAt,
        )
        expect(toolResult?.time_created).toBe(logicalCompletedAt)
        expect(assistantCompleted?.time_created).toBe(logicalCompletedAt)
        expect(toolResult!.time_created).toBeLessThanOrEqual(assistantCompleted!.time_created)
      },
    })
  })

  test("EE-03: Delivery Slice contract tools persist exact goalID on DecisionLog entries", async () => {
    const dir = await makeTempDir("opencorvus-r35-ee03-")
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const taskID = Identifier.ascending("task")
        const orchSession = await Session.create({ kind: "root", title: "EE-03 Orchestrator Root" })
        const orchMsgID = Identifier.ascending("message")
        const now = Date.now()
        Database.transaction((db) => {
          db.insert(EngineTaskTable).values({
            id: taskID,
            project_id: Instance.project.id,
            session_id: orchSession.id,
            source: "test",
            product_pillar: "code",
            title: "EE-03 Decision Provenance",
            request: "Verify structured goalID references",
            time_created: now,
          }).run()
          db.insert(MessageTable).values({
            id: orchMsgID,
            session_id: orchSession.id,
            time_created: now,
            time_updated: now,
            data: {
              role: "assistant",
              parentID: Identifier.ascending("message"),
              agent: "orchestrator",
              providerID: "mock",
              modelID: "m1",
              mode: "orchestrator",
              path: { cwd: dir, root: dir },
              cost: 0,
              tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
              time: { created: now },
            },
          }).run()
        })

        const registerToolInvocation = async (toolName: "add_goal" | "modify_goal" | "delete_goal", callID: string) => {
          const toolPartID = Identifier.ascending("part")
          await Session.updatePart({
            id: toolPartID,
            sessionID: orchSession.id,
            messageID: orchMsgID,
            type: "tool",
            callID,
            tool: toolName,
            state: {
              status: "running",
              input: {},
              time: { start: Date.now() },
            },
          })
          return {
            toolCallId: callID,
            messages: [],
            opencorvus: {
              sessionID: orchSession.id,
              messageID: orchMsgID,
              toolCallID: callID,
              toolPartID,
              visibleToolName: toolName,
            },
          } as any
        }

        const tools = createDeliverySliceContractTools({ taskID, agentSessionID: orchSession.id })
        const added = await tools.add_goal.execute!(
          {
            goal: {
              title: "Release slice",
              objective:
                "Deliver the complete release slice verification contract and verify every structured provenance entry persisted in SQLite.",
              acceptance_specs: [
                {
                  id: "acc-1",
                  title: "Verify release artifact",
                  severity: "essential",
                  scorers: [
                    {
                      type: "heuristic",
                      name: "check-readme",
                      spec: { kind: "shell", cmd: "echo ok" },
                    },
                  ],
                },
              ],
              owned_paths: ["README.md"],
              kind: "feature",
              priority: "blocking",
            },
            reason: "Initial delivery slice",
          },
          await registerToolInvocation("add_goal", "tc-ee03-add"),
        )
        const goalID = (added as { goalID: string }).goalID
        const decisions = createDecisionLog(taskID)
          .read()
          .filter((entry) => entry.goalID === goalID)
        expect(decisions.length).toBe(1)
        expect(decisions[0]?.goalID).toBe(goalID)
        expect(decisions[0]?.key).toBe(`added_goal_${goalID}`)

        const revised = await tools.modify_goal.execute!(
          {
            goalID,
            updates: {
              objective:
                "Deliver the updated release slice verification contract and confirm revision decision provenance stays linked to the revised goal ID.",
            },
            reason: "Refine objective",
          },
          await registerToolInvocation("modify_goal", "tc-ee03-mod"),
        )
        const revisedGoalID = (revised as { goalID: string }).goalID
        const revisedDecisions = createDecisionLog(taskID)
          .read()
          .filter((entry) => entry.goalID === revisedGoalID)
        expect(revisedDecisions.length).toBe(1)
        expect(revisedDecisions[0]?.goalID).toBe(revisedGoalID)

        await tools.delete_goal.execute!(
          { goalID: revisedGoalID, reason: "Obsolete slice" },
          await registerToolInvocation("delete_goal", "tc-ee03-del"),
        )
        const allForRevised = createDecisionLog(taskID)
          .read()
          .filter((entry) => entry.goalID === revisedGoalID)
        expect(allForRevised.map((entry) => entry.key)).toEqual([
          `revised_goal_${revisedGoalID}`,
          `retracted_goal_${revisedGoalID}`,
        ])
      },
    })
  })

  test("EF-04: tri-state variant contract clears inherited reasoning when variant is null and preserves inheritance when omitted", async () => {
    const dir = await makeTempDir("opencorvus-r35-ef04-")
    await writeCanonicalProjectConfig(dir, {
      $schema: "https://opencorvus.ai/config.json",
      provider: {
        ef04: {
          name: "EF04 Local",
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "http://127.0.0.1:24229/v1", apiKey: "test-key" },
          models: {
            alpha: {
              name: "Alpha",
              reasoning: true,
              variants: {
                deep: { reasoningEffort: "high" },
                brief: { reasoningEffort: "low" },
              },
            },
          },
        },
      },
      model: "ef04/alpha",
      variant: "deep",
    })

    expect(PromptInput.shape.variant.parse(null)).toBeNull()
    expect(SessionCommand.CommandInput.shape.variant.parse(null)).toBeNull()

    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "assistant", title: "EF-04 Variant" })
        const layers = await EffectiveConfig.layers({ sessionID: session.id })
        const config = await layers.effective()
        const identity = await resolveSessionMessageIdentity({ session, requestedAgentID: "coding", config })
        const carryVariantFrom = { model: { providerID: "ef04", modelID: "alpha" }, variant: "deep" }

        const explicitBase = await preflightUserMessageModel({
          prompt: { sessionID: session.id, model: { providerID: "ef04", modelID: "alpha" }, variant: null },
          config,
          identity,
          layers,
          requireAvailableModel: true,
          carryVariantFrom,
        })
        expect(explicitBase.variant).toBeUndefined()

        const inherited = await preflightUserMessageModel({
          prompt: { sessionID: session.id, model: { providerID: "ef04", modelID: "alpha" }, variant: undefined },
          config,
          identity,
          layers,
          requireAvailableModel: true,
          carryVariantFrom,
        })
        expect(inherited.variant).toBe("deep")

        const explicitBrief = await preflightUserMessageModel({
          prompt: { sessionID: session.id, model: { providerID: "ef04", modelID: "alpha" }, variant: "brief" },
          config,
          identity,
          layers,
          requireAvailableModel: true,
          carryVariantFrom,
        })
        expect(explicitBrief.variant).toBe("brief")

        // Queued inbox prompts also preserve explicit base model selection (variant: null).
        const enqueued = SessionInbox.enqueue(
          {
            sessionID: session.id,
            agent: "coding",
            model: { providerID: "ef04", modelID: "alpha" },
            variant: null,
            parts: [{ type: "text", text: "explicit base turn" }],
          },
          { wakeup: false },
        )
        expect(enqueued.item.variant).toBeUndefined()
        expect(enqueued.item.metadata?.sessionInboxExplicitBaseVariant).toBe(true)
      },
    })
  })

  test("EF-05: concurrent ACP setSessionConfigOption and setSessionMode serialize per session and publish committed model", async () => {
    const dir = await makeTempDir("opencorvus-r35-ef05-")
    await writeCanonicalProjectConfig(dir, {
      $schema: "https://opencorvus.ai/config.json",
      provider: {
        ef05: {
          name: "EF05",
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "http://127.0.0.1:24229/v1", apiKey: "test-key" },
          models: {
            alpha: { name: "Alpha" },
            beta: { name: "Beta", variants: { deep: { reasoningEffort: "high" } } },
          },
        },
      },
      model: "ef05/alpha",
    })

    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const session = await Session.create({ kind: "assistant", title: "EF-05 Concurrent ACP" })
        const updates: Array<{ currentValue?: string }> = []
        let providerCallCount = 0
        const fakeSdk: any = {
          session: {
            get: async () => ({ data: await Session.get(session.id), error: undefined }),
            messages: async () => ({ data: [], error: undefined }),
            config: {
              update: async (params: { sessionID: string; model?: string | null; variant?: string | null; agent?: any }) => {
                const { session: updated, effective } = await Session.mergeConfigOverlayInProject({
                  sessionID: params.sessionID,
                  projectID: Instance.project.id,
                  patch: {
                    ...(params.model !== undefined ? { model: params.model } : {}),
                    ...(params.variant !== undefined ? { variant: params.variant } : {}),
                    ...(params.agent !== undefined ? { agent: params.agent } : {}),
                  },
                  rejectArchived: true,
                })
                return { data: { config: effective, session: updated }, error: undefined }
              },
            },
          },
          config: {
            providers: async () => {
              providerCallCount += 1
              // Delay first call slightly so concurrent requests would overlap without serialization.
              await new Promise((resolve) => setTimeout(resolve, providerCallCount === 1 ? 60 : 5))
              return {
                data: {
                  providers: [
                    {
                      id: "ef05",
                      name: "EF05",
                      models: {
                        alpha: { id: "alpha", name: "Alpha", variants: {} },
                        beta: { id: "beta", name: "Beta", variants: { deep: {} } },
                      },
                    },
                  ],
                },
              }
            },
          },
        }
        const controller = new AbortController()
        const connection: any = {
          signal: controller.signal,
          sessionUpdate: async (payload: any) => {
            const option = payload?.update?.configOptions?.[0]
            if (option) updates.push({ currentValue: option.currentValue })
          },
        }
        const agent = new ACP.Agent(connection, { sdk: fakeSdk } as any)
        try {
          ;(agent as any).sessionManager.restore(session.id, {
            id: session.id,
            cwd: dir,
            modeId: "coding",
            model: { providerID: "ef05", modelID: "alpha" },
            variant: undefined,
            createdAt: new Date(),
          })

          const [configResult] = await Promise.all([
            agent.setSessionConfigOption({ sessionId: session.id, configId: "model", value: "ef05/beta/deep" }),
            agent.setSessionMode({ sessionId: session.id, modeId: "coding" }),
          ])
          expect(configResult.configOptions[0]?.currentValue).toBe("ef05/beta/deep")
          expect(updates.at(-1)?.currentValue).toBe("ef05/beta/deep")
        } finally {
          controller.abort()
        }
      },
    })
  })

  test("EH-04: File.status reports unmerged Git merge conflicts as conflicted while keeping modified and added distinct", async () => {
    const dir = await makeTempDir("opencorvus-r35-eh04-")
    runGit(dir, ["init", "-b", "main"])
    await fs.writeFile(path.join(dir, "conflict.txt"), "base\n", "utf8")
    await fs.writeFile(path.join(dir, "normal.txt"), "one\n", "utf8")
    runGit(dir, ["add", "."])
    runGit(dir, ["commit", "-m", "base"])

    runGit(dir, ["checkout", "-b", "alt"])
    await fs.writeFile(path.join(dir, "conflict.txt"), "east\n", "utf8")
    runGit(dir, ["commit", "-am", "alt"])

    runGit(dir, ["checkout", "main"])
    await fs.writeFile(path.join(dir, "conflict.txt"), "north\n", "utf8")
    runGit(dir, ["commit", "-am", "main"])
    try {
      runGit(dir, ["merge", "alt"])
    } catch {
      // Expected merge conflict
    }

    await fs.writeFile(path.join(dir, "normal.txt"), "two\n", "utf8")
    await fs.writeFile(path.join(dir, "added.txt"), "new\n", "utf8")

    const entries = await Instance.provide({
      directory: dir,
      fn: () => File.status(),
    })
    const byPath = new Map(entries.map((entry) => [entry.path, entry.status]))
    expect(byPath.get("conflict.txt")).toBe("conflicted")
    expect(byPath.get("normal.txt")).toBe("modified")
    expect(byPath.get("added.txt")).toBe("added")
  })

  test("EG-04: Mailbox projects structured permission toolName for both new events and legacy rows via interaction table", async () => {
    const dir = await makeTempDir("opencorvus-r35-eg04-")
    await Instance.provide({
      directory: dir,
      fn: async () => {
        await Instance.ensureRegistered()
        const taskID = Identifier.ascending("task")
        const root = await Session.create({ kind: "root", title: "EG-04 Mailbox Task" })
        const now = Date.now()
        const interactionID = Database.transaction((db) => {
          db.insert(EngineTaskTable).values({
            id: taskID,
            project_id: Instance.project.id,
            session_id: root.id,
            source: "test",
            product_pillar: "code",
            title: "EG-04 Mailbox Task",
            request: "Verify structured permission tool name",
            time_created: now,
          }).run()
          return insertEngineInteractionRequest(db, {
            taskID,
            sessionID: root.id,
            externalID: "per_r35_eg04_test",
            requestType: "permission",
            title: "Permission: manage_task",
            body: "Approve manage_task",
            payload: { toolName: "manage_task" },
            eventSource: "interaction.permission",
            eventSummary: "Permission requested: manage_task",
          })
        })

        const page = listMailbox({ view: "active", limit: 50 })
        const freshItem = page.items.find((item) => item.taskID === taskID && item.eventType === "interaction.requested")
        expect(freshItem?.toolName).toBe("manage_task")

        // Simulate a legacy persisted interaction.requested protocol event without payload.toolName;
        // mailbox resolves toolName structurally from EngineInteractionRequestTable via interactionID.
        const legacyTaskID = Identifier.ascending("task")
        const legacyRoot = await Session.create({ kind: "root", title: "EG-04 Legacy Mailbox Task" })
        const legacyInteractionID = Identifier.ascending("interaction")
        Database.transaction((db) => {
          db.insert(EngineTaskTable).values({
            id: legacyTaskID,
            project_id: Instance.project.id,
            session_id: legacyRoot.id,
            source: "test",
            product_pillar: "code",
            title: "EG-04 Legacy Mailbox Task",
            request: "Verify legacy interaction projection",
            time_created: now + 10,
          }).run()
          db.insert(EngineInteractionRequestTable).values({
            id: legacyInteractionID,
            task_id: legacyTaskID,
            session_id: legacyRoot.id,
            external_id: "per_r35_eg04_legacy",
            request_type: "permission",
            title: "Permission: manage_task",
            body: "Approve manage_task",
            payload: { toolName: "manage_task" },
            time_created: now + 11,
          }).run()
          db.insert(ProtocolEventTable).values({
            id: Identifier.ascending("protocol_event"),
            kind: "event",
            type: "interaction.requested",
            aggregate_type: "task",
            aggregate_id: legacyTaskID,
            project_id: Instance.project.id,
            task_id: null,
            session_id: legacyRoot.id,
            interaction_id: legacyInteractionID,
            source: "interaction.permission",
            seq: 1,
            emitted_at: now + 12,
            payload: {
              requestType: "permission",
              summary: "Permission requested: manage_task",
            },
          }).run()
        })

        const legacyPage = listMailbox({ view: "active", limit: 50 })
        const legacyItem = legacyPage.items.find(
          (item) => item.taskID === legacyTaskID && item.eventType === "interaction.requested",
        )
        expect(legacyItem?.toolName).toBe("manage_task")
      },
    })
  })
})
