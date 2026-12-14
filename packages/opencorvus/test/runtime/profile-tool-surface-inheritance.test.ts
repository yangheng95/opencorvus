import { afterEach, describe, expect, test } from "bun:test"
import { capabilityRef } from "@opencorvus-ai/util/capability-ref"
import { AgentToolPool } from "@/agent/tool-pool-contract"
import { createHarnessGrantSet } from "@/capability/harness-projection"
import {
  CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS,
  deferredRoutineToolNames,
  routineToolRefs,
} from "@/capability/routine-tools"
import { Config } from "@/config/config"
import { Instance } from "@/project/instance"
import {
  composeRuntimeProfile,
  registerRuntimeProfile,
  resolveRuntimeProfile,
  unregisterRuntimeProfile,
} from "@/runtime/extension-host"
import { Session } from "@/session"
import { SessionPrompt } from "@/session/prompt"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

const savedProfile = process.env.OPENCORVUS_RUNTIME_PROFILE
const registeredIDs: string[] = []

afterEach(async () => {
  if (savedProfile === undefined) delete process.env.OPENCORVUS_RUNTIME_PROFILE
  else process.env.OPENCORVUS_RUNTIME_PROFILE = savedProfile
  for (const id of registeredIDs.splice(0)) {
    unregisterRuntimeProfile(id)
  }
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

describe("Phase 4 (P1-6): declarative inheritable RuntimeProfile.toolSurface", () => {
  test("renaming a profile derived from cli-minimal preserves the exact 7-tool surface and supports declarative overrides within role grants", () => {
    const codingPool = AgentToolPool.assignment("coding").global
    const grants = createHarnessGrantSet({
      context: { kind: "conversation", agent_id: "coding" },
      owner_revision: "p1-6-inheritance",
      grants: codingPool.map((toolID) => ({
        ref: capabilityRef({ kind: "tool", source: "platform", owner_ref: "tool-registry", local_ref: toolID }),
        access: "discover_execute" as const,
      })),
    })

    const reviewMinimal = composeRuntimeProfile({
      id: "review-minimal",
      base: "cli-minimal",
    })
    registerRuntimeProfile(reviewMinimal)
    registeredIDs.push("review-minimal")

    expect(reviewMinimal.toolSurface).toEqual({ mode: "core-minimal" })

    const model = { id: "claude-sonnet-4", providerID: "anthropic" }
    const cliMinimalRefs = routineToolRefs({
      harness: grants,
      visibleToolIDs: codingPool,
      model,
      runtimeProfile: resolveRuntimeProfile("cli-minimal"),
    }).map((ref) => ref.local_ref)
    const reviewMinimalRefs = routineToolRefs({
      harness: grants,
      visibleToolIDs: codingPool,
      model,
      runtimeProfile: resolveRuntimeProfile("review-minimal"),
    }).map((ref) => ref.local_ref)

    expect(reviewMinimalRefs).toEqual(cliMinimalRefs)
    expect(reviewMinimalRefs).toEqual([...CLI_MINIMAL_CORE_ROUTINE_TOOL_IDS].filter((id) => id !== "apply_patch").sort())
    expect(reviewMinimalRefs).toHaveLength(7)

    // Without capability_search in permanentRefs, deferredRoutineToolNames is empty.
    expect(
      deferredRoutineToolNames({
        harness: grants,
        visibleToolIDs: codingPool,
        model,
        runtimeProfile: reviewMinimal,
      }),
    ).toEqual([])

    // Declarative includeTools / excludeTools & allowlist respect HarnessGrantSet boundaries (ungranted tools are ignored).
    const readOnlyInspector = composeRuntimeProfile({
      id: "readonly-inspector",
      base: "cli-minimal",
      toolSurface: {
        mode: "allowlist",
        allowlist: ["read", "glob", "search_code"],
        includeTools: ["todo", "unauthorized_phantom_tool"],
        excludeTools: ["glob"],
      },
    })
    const inspectorRefs = routineToolRefs({
      harness: grants,
      visibleToolIDs: codingPool,
      model,
      runtimeProfile: readOnlyInspector,
    }).map((ref) => ref.local_ref)
    expect(inspectorRefs).toEqual(["read", "search_code", "todo"])
  })

  test("delivers identical 7 tools to a real local streaming provider for both cli-minimal and composed review-minimal", async () => {
    await using project = await memoryProject("p1-6-wire-inheritance")
    const reviewMinimal = composeRuntimeProfile({
      id: "review-minimal",
      base: "cli-minimal",
    })
    registerRuntimeProfile(reviewMinimal)
    registeredIDs.push("review-minimal")

    const capturedByProfile: Record<string, string[]> = {}
    let activeLabel = "cli-minimal"

    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      async fetch(req) {
        const body = (await req.json()) as {
          tools?: Array<{ function?: { name?: string }; name?: string }>
        }
        capturedByProfile[activeLabel] = (body.tools ?? [])
          .map((t) => t.function?.name ?? t.name ?? "")
          .filter(Boolean)
          .sort()
        return new Response(
          [
            `data: ${JSON.stringify({
              id: `cmpl_${activeLabel}`,
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }],
            })}\n\n`,
            `data: ${JSON.stringify({
              id: `cmpl_${activeLabel}`,
              object: "chat.completion.chunk",
              choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
              usage: { prompt_tokens: 50, completion_tokens: 5, total_tokens: 55 },
            })}\n\n`,
            "data: [DONE]\n\n",
          ].join(""),
          { headers: { "content-type": "text/event-stream; charset=utf-8" } },
        )
      },
    })

    try {
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          await Config.updateProjectPatch({
            provider: {
              "local-p4": {
                name: "Local Phase 4 Provider",
                npm: "@ai-sdk/openai-compatible",
                api: `http://127.0.0.1:${server.port}/v1`,
                options: { apiKey: "test-key", baseURL: `http://127.0.0.1:${server.port}/v1` },
                models: {
                  "test-coder": {
                    id: "test-coder",
                    name: "Test Coder",
                    attachment: false,
                    reasoning: false,
                    temperature: true,
                    tool_call: true,
                    release_date: "2026-12-13",
                    cost: { input: 0, output: 0 },
                    limit: { context: 128000, output: 4096 },
                    modalities: { input: ["text"], output: ["text"] },
                  },
                },
              },
            },
            model: "local-p4/test-coder",
            mcp: { browser: { enabled: false }, computer: { enabled: false } },
          })

        },
      })
      for (const profileID of ["cli-minimal", "review-minimal"] as const) {
        await Instance.disposeAll()
        activeLabel = profileID
        process.env.OPENCORVUS_RUNTIME_PROFILE = profileID
        await Instance.provide({
          directory: project.path,
          fn: async () => {
            const session = await Session.create({ kind: "assistant", title: `Profile ${profileID}` })
            await SessionPrompt.prompt({
              sessionID: session.id,
              author: "user",
              agent: "coding",
              model: { providerID: "local-p4", modelID: "test-coder" },
              parts: [{ type: "text", text: "Hello" }],
            })
          },
        })
      }
      expect(capturedByProfile["cli-minimal"]).toEqual(["bash", "edit", "glob", "process", "read", "search_code", "write"])
      expect(capturedByProfile["review-minimal"]).toEqual(capturedByProfile["cli-minimal"])
    } finally {
      await server.stop(true)
    }
  }, 90_000)
})
