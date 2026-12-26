import { expect, test } from "bun:test"
import path from "node:path"
import {
  cyclicComponents,
  literalCycleMetrics,
  runtimeGraph,
  stronglyConnectedComponents,
  workingTreeModules,
} from "../script/check/module-topology"
import { WorkerTurnSettlementError } from "@/agent/worker-settlement"
import { parseGitHubRemote, summarizeGitHubActionResponse } from "@/cli/cmd/github-format"
import { actionKindForDecision } from "@/engine/coordination-projection"
import { GoalGraphProjectionConflictError } from "@/engine/goal-graph-integrity"
import { zeroSeparated } from "@/engine/repository-tree"
import { ExpertSquadPackageManager } from "@/expert-squad/manager"
import { reconcilePendingPackageMutations } from "@/expert-squad/package-journal"
import { GlobalUserMemory } from "@/memory/global-user-memory"
import * as GlobalFacts from "@/memory/global-user-memory-facts"
import { SessionRolloutMemory } from "@/memory/rollout-summary"
import * as RolloutFacts from "@/memory/rollout-summary-facts"
import { serializeOrchestratorTaskError } from "@/orchestrator/invocation-failure"
import type { ProviderModel } from "@/provider/model-schema"
import { ProviderTransform } from "@/provider/transform"
import { transformSchema } from "@/provider/transform-schema"
import { Session } from "@/session"
import { apportionIntegerTokens } from "@/session/context-composition"
import { SessionEventRolloutLineSchema } from "@/session/event-log"
import { Message } from "@/session/message"
import * as Ownership from "@/session/ownership-reader"
import { SessionProcessor } from "@/session/processor"
import { consumeMidStreamToolContinuation, observeRepeatedToolCallDetail } from "@/session/repeated-tool-call"
import * as Hydration from "@/session/rollout-hydration"
import { SkillManager } from "@/skill/manager"
import { hasCatalogOwner, withCatalogProjection } from "@/skill/publication-owner"
import { withSkillCatalogReferenceRead } from "@/skill/reference-lock"

const root = path.resolve(import.meta.dir, "../../..")
const prefix = "packages/opencorvus/src/"
const modulePath = (name: string) => prefix + name + ".ts"

const owners = [
  ["session/loop", "session/loop-active-turn"],
  ["session/loop-active-turn", "session/turn-completion"],
  ["session/processor", "session/repeated-tool-call"],
  ["session/message", "session/tool-result-projection"],
  ["session/context-diagnostics", "session/context-composition"],
  ["agent/runner", "agent/worker-settlement"],
  ["engine/agent-coordination", "engine/coordination-projection"],
  ["engine/agent-coordination", "engine/coordination-outcomes"],
  ["engine/coordination-outcomes", "engine/coordination-projection"],
  ["engine/persist", "engine/goal-graph-integrity"],
  ["bus/index", "bus/outbox-facts"],
  ["expert-squad/manager/import", "expert-squad/package-archive-input"],
  ["engine/git", "engine/repository-tree"],
  ["orchestrator/agent", "orchestrator/invocation-failure"],
  ["provider/transform-options", "provider/transform-schema"],
  ["session/event-log", "session/rollout-hydration"],
  ["cli/cmd/github-impl", "cli/cmd/github-format"],
  ["expert-squad/registry/inventory", "expert-squad/package-journal"],
  ["skill/reference-lock", "skill/publication-owner"],
  ["skill/skill", "skill/publication-owner"],
  ["skill/manager", "skill/publication-owner"],
  ["util/process-facade", "shell/process-supervisor/spawn"],
  ["shell/process-supervisor/task-spawn", "engine/task-process-execution"],
  ["config/effective", "session/ownership-reader"],
  ["memory/project/read", "memory/global-user-memory-facts"],
  ["session/index", "session/message-part-operations"],
  ["session/message-part-operations", "memory/rollout-summary-facts"],
  ["session/message", "session/compaction-context"],
] as const

test("the production graph links each caller to its runtime owner and isolates durable reads", async () => {
  const { graph, literalImports, withLazyImports } = await runtimeGraph(root, await workingTreeModules())
  for (const [caller, owner] of owners) {
    expect([...graph.get(modulePath(caller))!]).toContain(modulePath(owner))
  }
  for (const caller of ["memory/global-user-memory", "memory/rollout-summary"]) {
    expect([...literalImports.get(modulePath(caller))!]).toContain(modulePath("memory/organizer-runtime"))
  }

  const components = stronglyConnectedComponents(withLazyImports)
  expect(components.filter(component => component.length === 1)).toHaveLength(withLazyImports.size)

  for (const name of [
    "util/process-facade", "shell/process-supervisor/index", "shell/process-supervisor/task-spawn",
    "execution-capsule/runtime", "engine/git-process", "session/ownership-reader",
    "expert-squad/package-journal", "memory/global-user-memory-facts", "memory/rollout-summary-facts",
    "session/compaction-context", "agent/worker-turn-descriptor-facts",
  ]) {
    const id = modulePath(name)
    expect(components.find(group => group.includes(id))).toEqual([id])
  }

  const platform = new Set([
    "storage", "project", "permission", "mcp", "lsp", "pty", "system-terminal", "acp",
    "file", "snapshot", "sandbox", "format", "auth", "plugin", "hooks",
  ])
  const sliceU = [...withLazyImports.keys()].filter(file => platform.has(file.slice(prefix.length).split("/")[0]!))
  const skills = ["manager", "publication-owner", "reference-lock", "skill"].map(name => modulePath("skill/" + name))
  for (const files of [sliceU, skills]) {
    const members = new Set(files)
    const induced = new Map(files.map(file => [file, new Set([...withLazyImports.get(file)!].filter(t => members.has(t)))]))
    expect(stronglyConnectedComponents(induced).flatMap(group => group.length === 1 ? group : []).sort()).toEqual(files.sort())
  }
}, 60_000)

test("literal cycle metrics count components and rank all participating subsystems", () => {
  const [one, two, three] = ["session/one", "engine/two", "session/three"].map(modulePath)
  const graph = new Map([[one, new Set([two])], [two, new Set([one])], [three, new Set([three])]])
  expect(literalCycleMetrics(cyclicComponents(graph))).toEqual({
    count: 2, largest: 2, top: [["session", 2], ["engine", 1]],
  })
})

test("one live processor state tracks signatures and bounds each input independently", () => {
  const state = SessionProcessor.createToolLoopState("session")
  const observed = SessionProcessor.RepeatedCallTestHooks.observeRepeatedToolCallDetail
  expect(observed).toBe(observeRepeatedToolCallDetail)
  observed(state, "read", { offset: 4, path: "a" }, 100)
  expect(observed(state, "read", { path: "a", offset: 4 }, 110)).toEqual({ count: 2, cycleLength: 1 })
  expect(Array.from({ length: 4 }, () => consumeMidStreamToolContinuation(state, "first"))).toEqual([
    { allowed: true, count: 1 }, { allowed: true, count: 2 }, { allowed: true, count: 3 }, { allowed: false, count: 3 },
  ])
  expect(consumeMidStreamToolContinuation(state, "second")).toEqual({ allowed: true, count: 1 })
  expect(apportionIntegerTokens(11, [3, 2, 1])).toEqual([5, 4, 2])
})

test("worker and graph errors retain their public class identities and projections", async () => {
  const runner = await import("@/agent/runner")
  const persist = await import("@/engine/persist")
  expect(runner.WorkerTurnSettlementError).toBe(WorkerTurnSettlementError)
  expect(persist.GoalGraphProjectionConflictError).toBe(GoalGraphProjectionConflictError)
  expect(actionKindForDecision("redispatch")).toBe("redispatch_worker")
  expect(serializeOrchestratorTaskError(new Error("lease expired")).taskError).toBe("Orchestrator error: lease expired")
})

test("public provider projection and strict normalization share a mode-specific cache", () => {
  const model = { providerID: "openai", api: { id: "gpt-5", npm: "@ai-sdk/openai", protocol: "openai-responses" } } as ProviderModel
  const schema = { type: "object" as const, properties: { count: { const: 3 } } }
  const projected = ProviderTransform.schema(model, schema)
  expect(projected).toMatchObject({ additionalProperties: false, required: ["count"] })
  expect(transformSchema(schema, ProviderTransform.schemaMode(model))).toBe(projected)
  const gemini = { providerID: "google", api: { id: "gemini", npm: "@ai-sdk/google", protocol: "google-gemini" } } as ProviderModel
  expect(ProviderTransform.schema(gemini, schema).properties?.count).toEqual({ const: 3, type: "number" })
})

test("session and memory readers share the public schema and persisted facts", async () => {
  expect(Session.getRoot).toBe(Ownership.getRoot)
  expect(Session.get).toBe(Ownership.get)
  expect(GlobalUserMemory.read).toBe(GlobalFacts.read)
  expect(SessionRolloutMemory.invalidateConversation).toBe(RolloutFacts.invalidateConversation)
  expect(SessionEventRolloutLineSchema).toBe(Hydration.SessionEventRolloutLineSchema)
  const line: Hydration.SessionEventRolloutLine = {
    version: 1, session_id: "source", seq: 1, kind: "tool_result", ref_id: "call", time_created: 5, payload: {},
  }
  expect(SessionEventRolloutLineSchema.parse(line)).toEqual(line)
  const model = { id: "local" } as Parameters<typeof Message.toolResultToModelOutput>[1]
  expect(await Message.toolResultToModelOutput({ toolCallId: "call", output: "done" }, model))
    .toEqual({ type: "text", value: "done" })
})

test("package settlement and nested Skill reads use the same durable owners", async () => {
  expect(ExpertSquadPackageManager.reconcilePendingPackageMutations).toBe(reconcilePendingPackageMutations)
  expect(SkillManager.withCatalogProjection).toBe(withCatalogProjection)
  await withSkillCatalogReferenceRead(async () => {
    expect(hasCatalogOwner()).toBe(true)
    await withCatalogProjection(async revision => {
      expect(await SkillManager.withCatalogProjection(async current => current)).toBe(revision)
    })
  })
})

test("Git path records and GitHub formatting retain path bytes and action authorship", async () => {
  expect(zeroSeparated(Buffer.from("directory/a b\0line\nbreak\0"), "paths")).toEqual(["directory/a b", "line\nbreak"])
  expect(parseGitHubRemote("git@github.com:team/repo.git")).toEqual({ owner: "team", repo: "repo" })
  const result = await summarizeGitHubActionResponse("ready", async (prompt, files, author) => {
    expect({ prompt, files, author }).toEqual({
      prompt: "Summarize the following in less than 40 characters:\n\nready", files: [], author: "github-action",
    })
    return "Ready"
  })
  expect(result).toBe("Ready")
})
