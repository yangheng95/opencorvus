import { currentRuntimeProcessOccurrence } from "../../src/runtime/process-occurrence"
import { evidenceProjection } from "../../src/rsi/evidence-projection"
import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Database, sql } from "../../src/storage/db"
import { Instance, runOutsideInstanceContext } from "../../src/project/instance"
import { Config } from "../../src/config/config"
import { EffectiveConfig } from "../../src/config/effective"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { EngineService, TaskCreationCommitTestHooks } from "../../src/task-api"
import { settleEstablishedTaskIdle } from "../fixture/engine-task"
import { MissionSessionTestHooks } from "../../src/mission/session"
import { taskWorkInTransaction } from "../../src/engine/task-observation"
import { Session } from "../../src/session"
import { SessionTable } from "../../src/session/session.sql"
import { ProjectTable } from "../../src/project/project.sql"
import { RsiPublicationAuthority } from "../../src/rsi/publication-authority"
import { currentMissionExecutionClosure } from "../../src/mission/execution-closure"
import { SessionEventLog } from "../../src/session/event-log"
import { SystemPrompt } from "../../src/session/system"
import { PrimaryAssistantRegistry } from "../../src/agent/primary-assistant-registry"
import { HelperAgentRegistry } from "../../src/agent/helper-agent-registry"
import { RuntimeTemplateRegistry } from "../../src/agent/runtime-template-registry"
import { CapabilityRules } from "../../src/capability/rules"
import { resolveSessionExecutionAuthority } from "../../src/engine/task-session-lineage"
import { Tool } from "../../src/tool/tool"
import { Identifier } from "../../src/id/id"
import { DeclarativeHooks } from "../../src/hooks"
import { sanitizeMemoryText } from "../../src/memory/sanitize-text"
import { Skill } from "../../src/skill/skill"
import { SkillManager } from "../../src/skill/manager"
import { ToolCapabilityInventory } from "../../src/tool/capability-inventory"
import { EffectiveGenome } from "../../src/rsi/effective-genome"
import { FactoryGenomeAssets } from "../../src/rsi/factory-assets"
import { GenomeTreeCache } from "../../src/rsi/tree-cache"
import {
  GenomeRepository as Repo,
  createGitCommitPlumbing,
  GenomeSmokeBootError,
  verifyGenomeSmokeBoot,
} from "../../src/rsi/genome-repo"
import { InvariantVerifier as Verify } from "../../src/rsi/invariant-verifier"
import { RsiDomainError, RsiSkillActionRequestSchema, type RsiAssetKind, type ScopeRef } from "../../src/rsi/types"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { RsiRecovery } from "../../src/rsi/recovery"
import {
  RsiOperationTable as Ops,
  RsiActivationTable as Activations,
  RsiGenomeGenerationTable,
} from "../../src/rsi/rsi.sql"
import { ensureSessionGenomePin, readSessionGenomePin } from "../../src/rsi/session-pin"
import { settleOccurrence } from "../../src/rsi/occurrence"
import { createGenomeMicroToolInfo, RsiGenomeMicroToolExtension } from "../../src/rsi/micro-tool-provider"
import { ExtensionHost } from "../../src/runtime/extension-host"
import { SkillCrystallizer } from "../../src/rsi/skill-crystallizer"
import { FrictionCollector } from "../../src/rsi/friction-collector"
import { RsiEvaluator } from "../../src/rsi/evaluator"
import { EvaluationPlan, verifierRevision, type FrozenPlan } from "../../src/rsi/evaluation-plan"
import { type GenerationBasis, prepareCandidate } from "../../src/rsi/generation-basis"
import { EvalBank } from "../../src/rsi/eval-bank"
import { evolutionPolicy } from "../../src/rsi/operator-policy"
import { runtimeProfileID } from "../../src/snapshot/materialize"
import { QualityDiversity } from "../../src/rsi/quality-diversity"
import { generalization } from "../../src/rsi/generalization"
import { applyRsiRetention, reclaimReplayWorkspaces } from "../../src/rsi/retention"
import { RsiAuditLog } from "../../src/rsi/audit-log"
import { RsiBudgetLedger } from "../../src/rsi/budget-ledger"
import { coordinate } from "../../src/rsi/replay-coordination"
import { createRsiRoutes } from "../../src/server/routes/rsi"
import { resetMemoryDatabase, memoryDirectory } from "../fixture/memory"
import { rsiProject } from "./project"

const globalScope = { scope: "global", projectID: null } as const
const day = 86_400_000
const uuid = () => crypto.randomUUID()
const hookFile = "hooks/hooks.json"
const prompt = "prompts/system.txt"
const slice = "overrides/models/claude/" + prompt
const skillPath = "skills/round-audit/SKILL.md"
const skill =
  "---\nname: round-audit\ndescription: Inspect a report\nrequired_tools: [inspect_report]\n---\nReview the report."
const descriptor = {
  id: "inspect_report",
  description: "Read the report",
  readonly: true,
  timeout_ms: 15000,
  parameters: {
    type: "object",
    properties: { value: { type: "string" } },
    required: ["value"],
    additionalProperties: false,
  },
}
const toolFiles = (code = "return args.value") =>
  new Map([
    ["micro-tools/inspect_report.json", JSON.stringify(descriptor)],
    ["micro-tools/inspect_report.ts", code],
  ])
const pointer = (scope: ScopeRef) => Repo.getPointerSync(scope.scope, scope.projectID)!.deployment
const command = (scope: ScopeRef) => ({ ...scope, expected: pointer(scope), idempotencyKey: uuid() })

async function reset() {
  await Daemon.stop()
  await resetMemoryDatabase()
  Repo.clearCaches()
  Store.start()
}
beforeAll(reset)
afterAll(async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
  Repo.clearCaches()
})

function domain(fn: () => unknown, code: RsiDomainError["code"]) {
  let result: unknown
  try {
    fn()
  } catch (error) {
    result = error
  }
  expect(result).toBeInstanceOf(RsiDomainError)
  expect(result).toMatchObject({ code })
}

function operation(id: string, scope_key: string, kind: string, state: string) {
  return {
    id,
    scope_key,
    correlation_id: id,
    idem: id,
    kind,
    request: {},
    state,
    phase: state,
    due_ms: 1,
    created_ms: 1,
    updated_ms: 1,
  }
}

// Import independent history and move the actual deployment via the rollback authority.
async function deploy(scope: ScopeRef, tree: Map<string, string>) {
  const current = await Repo.ensureInitialized(scope)
  const sha = createGitCommitPlumbing({
    repoDir: current.repoPath,
    tree,
    message: "Round two integration",
    parentCommits: [],
  })
  const id = uuid()
  Database.immediateTransaction((db) => {
    db.insert(Ops)
      .values({ ...operation(id, current.scopeKey, "import", "activated"), commit_sha: sha })
      .run()
    db.insert(Activations)
      .values({ id, scope_key: current.scopeKey, commit_sha: sha, prior_id: current.deployment.activationID })
      .run()
  })
  return Daemon.submit(
    "rollback",
    { ...command(scope), targetActivationID: id, reason: "Install integration history" },
    true,
  )
}

function projectScope() {
  return { scope: "project", projectID: Instance.project.id } as const
}

async function factory<T>(fn: () => Promise<T>) {
  const previous = process.env.OPENCORVUS_GENOME_MODE
  process.env.OPENCORVUS_GENOME_MODE = "factory"
  try {
    return await fn()
  } finally {
    if (previous === undefined) delete process.env.OPENCORVUS_GENOME_MODE
    else process.env.OPENCORVUS_GENOME_MODE = previous
  }
}

test("H1 prompt consumers share the family slice, project precedence, pinned history and factory escape", async () => {
  await reset()
  await using project = await rsiProject("prompt-consumers")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const scope = projectScope()
      const paths = [
        prompt,
        "prompts/modes/work.txt",
        "prompts/modes/memory.txt",
        "prompts/modes/explore.txt",
        "prompts/core/orchestrator-core.txt",
      ]
      const prompts = new Map(paths.map((key) => [key, "Shared " + key]))
      for (const key of paths) prompts.set("overrides/models/claude/" + key, "Family " + key)
      await deploy(globalScope, prompts)
      expect(await SystemPrompt.instructions()).toBe("Shared " + prompt)
      const session = await Session.create({ kind: "assistant" })
      const pin = ensureSessionGenomePin({
        sessionID: session.id,
        catalogFamily: "claude-sonnet",
        modelID: "catalog",
        apiModelID: "wire",
      })
      await deploy(scope, new Map(paths.map((key) => [key, "Project " + key])))
      async function check(expected: string[]) {
        expect(await SystemPrompt.instructions()).toBe(expected[0]!)
        expect((await PrimaryAssistantRegistry.get("work", { config: Config.Info.parse({}) })).prompt).toContain(
          expected[1]!,
        )
        expect((await HelperAgentRegistry.get("memory", { config: Config.Info.parse({}) })).prompt).toContain(
          expected[2]!,
        )
        expect(RuntimeTemplateRegistry.get("explore").corePromptSeed).toContain(expected[3]!)
        expect(EffectiveGenome.resolvePrompt(paths[4]!)).toBe(expected[4]!)
      }
      await check(paths.map((key) => "Project " + key))
      await GenomeTreeCache.providePin(pin, async () => {
        await check(paths.map((key) => "Family " + key))
        await factory(() => check(paths.map((key) => FactoryGenomeAssets.at(pin.factoryRevision)[key]!)))
        await check(paths.map((key) => "Family " + key))
      })
    },
  })
})

test("H2 registered directories merge each stable hook once outside context and honor local trust", async () => {
  await reset()
  await using a = await rsiProject("hook-a")
  await using b = await rsiProject("hook-b")
  const config = (name: string, additional = false) =>
    JSON.stringify({
      hooks: {
        SessionStart: [
          { name: "same", url: "https://example.org/" + name, async: true },
          ...(additional ? [{ name: "common", url: "https://example.org/common", async: true }] : []),
        ],
      },
    })
  await deploy(globalScope, new Map([[hookFile, config("global", true)]]))
  const scope = await Instance.provide({ directory: a.path, fn: async () => projectScope() })
  await deploy(scope, new Map([[hookFile, config("a")]]))
  await fs.mkdir(path.join(a.path, ".opencorvus"), { recursive: true })
  const file = path.join(a.path, ".opencorvus", "hooks.json")
  await fs.writeFile(file, config("local"))
  const load = async (directory: string) => {
    const { entries, skippedUntrustedSources } = await DeclarativeHooks.loadHooksForDirectory(directory, "SessionStart")
    return { skippedUntrustedSources, entries: entries.map(({ source, entry }) => [source, entry.url]) }
  }
  const expected = {
    skippedUntrustedSources: [file],
    entries: [
      ["genome:global:hooks/hooks.json", "https://example.org/common"],
      ["genome:project:hooks/hooks.json", "https://example.org/a"],
    ],
  }
  expect(await runOutsideInstanceContext(() => load(a.path))).toEqual(expected)
  await Instance.provide({
    directory: b.path,
    fn: async () => {
      expect(await load(a.path)).toEqual(expected)
      expect((await load(b.path)).entries).toEqual([
        ["genome:global:hooks/hooks.json", "https://example.org/global"],
        ["genome:global:hooks/hooks.json", "https://example.org/common"],
      ])
    },
  })
})

test("H3 schema validates enum, pattern, minimum and closed properties across schema revisions", async () => {
  const parameters = {
    $id: "https://example.org/report",
    type: "object",
    additionalProperties: false,
    properties: {
      mode: { type: "string", enum: ["read"] },
      ref: { type: "string", pattern: "^R[0-9]+$" },
      n: { type: "integer", minimum: 2 },
    },
    required: ["mode", "ref", "n"],
  }
  const init = () =>
    createGenomeMicroToolInfo({
      spec: { ...descriptor, parameters: structuredClone(parameters) },
      source: "project",
      code: "return args",
    }).init()
  const valid = { mode: "read", ref: "R1", n: 2 }
  const tool = await init()
  for (const [patch, issue] of [
    [{ mode: "update" }, { code: "custom", path: ["mode"] }],
    [{ ref: "item" }, { code: "custom", path: ["ref"] }],
    [{ n: 1 }, { code: "custom", path: ["n"] }],
    [{ extra: 1 }, { code: "unrecognized_keys", keys: ["extra"] }],
  ] as const) {
    const parsed = tool.parameters.safeParse({ ...valid, ...patch })
    expect(parsed).toMatchObject({ success: false, error: { issues: [issue] } })
  }
  expect((await init()).parameters.parse(valid)).toEqual(valid)
})

test("H3 real QuickJS worker returns Unicode arguments, enforces readonly tools and the declared deadline", async () => {
  await using project = await rsiProject("micro-tool-worker")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant" })
      const executionAuthority = await resolveSessionExecutionAuthority({
        sessionID: session.id,
        projectID: Instance.project.id,
        expected: { kind: "conversation" },
      })
      const executionSurface = Tool.executionSurface(
        [descriptor.id, "apply_patch"],
        CapabilityRules.fromConfig({ apply_patch: "allow" }),
      )
      const value = 'first\u2028second\u2029third "\\'
      async function execute(code: string, timeout_ms = 15000) {
        const tool = await createGenomeMicroToolInfo({
          spec: { ...descriptor, timeout_ms },
          source: "project",
          code,
        }).init()
        return tool.execute(
          { value },
          {
            agent: "coding",
            sessionID: session.id,
            messageID: Identifier.ascending("message"),
            callID: Identifier.ascending("call"),
            executionAuthority,
            executionSurface,
            abort: new AbortController().signal,
            messages: [],
            metadata() {},
          },
        )
      }
      expect((await execute("return args.value")).metadata).toMatchObject({
        structuredResult: value,
        genomeMicroTool: { readonly: true },
      })
      await expect(
        execute("return await tools.apply_patch({patchText:'*** Begin Patch\\n*** End Patch'})"),
      ).rejects.toThrow(/apply_patch.*requires allow_mutations: true/)
      await expect(execute("while (true) {}", 500)).rejects.toThrow(/timed out after 500ms/)
    },
  })
})

test("H3 inventory revisions distinguish code, descriptors, other projects and pinned generations", async () => {
  await reset()
  await using project = await rsiProject("inventory")
  await using other = await rsiProject("inventory-other")
  await deploy(globalScope, toolFiles())
  const read = () => {
    const { revision, descriptions } = ToolCapabilityInventory.snapshot()
    return { revision, description: descriptions[descriptor.id] }
  }
  const baseline = read()
  const host = ExtensionHost.create({ profile: "studio-full" })
  await host.register(RsiGenomeMicroToolExtension)
  const dynamicDescription = async () => {
    const [tool] = await host.resolveDynamicTools<Tool.Info>()
    return (await tool!.init()).description
  }
  expect(await dynamicDescription()).toContain("[Genome global")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const scope = projectScope()
      await deploy(scope, toolFiles())
      const pin = ensureSessionGenomePin({ projectID: scope.projectID })
      const v1 = read()
      await deploy(scope, toolFiles("return args.value.trim()"))
      const v2 = read()
      await deploy(
        scope,
        toolFiles("return args.value.trim()").set(
          "micro-tools/inspect_report.json",
          JSON.stringify({ ...descriptor, description: "Trim input" }),
        ),
      )
      const v3 = read()
      expect(new Set([baseline, v1, v2, v3].map((item) => item.revision)).size).toBe(4)
      expect(v3.description).toBe("Trim input")
      expect(await dynamicDescription()).toContain("Trim input")
      expect(GenomeTreeCache.providePin(pin, read)).toEqual(v1)
      await GenomeTreeCache.providePin(pin, () =>
        Instance.provide({
          directory: other.path,
          fn: async () => {
            expect(read()).toEqual(baseline)
            expect(await dynamicDescription()).toContain("[Genome global")
          },
        }),
      )
    },
  })
  await host.dispose()
})

test("H4 materialized skill files and catalog carry provenance, ablation preserves the shared hook targets", async () => {
  await reset()
  await using project = await rsiProject("skill-materialize")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const scope = projectScope()
      const evidence = uuid()
      const hooks = {
        PreToolUse: [
          { name: "report", matcher: "inspect_report", command: "inspect" },
          { name: "shared", matcher: "inspect_report|read", command: "observe" },
        ],
      }
      const tree = toolFiles()
        .set(skillPath, skill)
        .set("skills/round-audit/references/check.md", evidence)
        .set(hookFile, JSON.stringify({ hooks }))
        .set(prompt, "Shared system")
      await deploy(scope, tree)
      const info = (await Skill.get("round-audit"))!
      expect(info).toMatchObject({ required_tools: ["inspect_report"], location: "genome:project:round-audit" })
      expect((await SkillManager.installed()).find((item) => item.name === info.name)).toMatchObject({
        source_type: "genome",
      })
      const paths = await Promise.all(Array.from({ length: 6 }, () => Skill.materialize(info)))
      expect(new Set(paths).size).toBe(1)
      expect(await fs.readFile(paths[0]!, "utf8")).toBe(skill)
      expect(await fs.readFile(path.join(path.dirname(paths[0]!), "references/check.md"), "utf8")).toBe(evidence)
      const genome = EffectiveGenome.current()
      const result = EffectiveGenome.ablate(genome, "round-audit", "project")
      expect(result.bundleOID).toBe(info.bundle!.key)
      const arm = EffectiveGenome.compile(genome.globalTree, result.tree, genome.identity)
      expect([...result.tree.keys()].sort()).toEqual([hookFile, prompt])
      expect(arm.dependencies).toEqual([{ from: "hooks/PreToolUse:shared", to: "read", tier: 4 }])
      domain(
        () => EffectiveGenome.compile(new Map(), new Map([[skillPath, skill]]), genome.identity),
        "skill_tool_unresolved",
      )
    },
  })
})

test("H5 unpinned failures and aborts, repeated settlement, mission administration and replay ownership", async () => {
  await reset()
  await using project = await rsiProject("terminal-contracts")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const projectID = Instance.project.id
      const conversation = await Session.create({ kind: "assistant" })
      const replay = await Session.create({ kind: "assistant", metadata: { rsiRunID: uuid() } })
      const mission = await Session.create({
        kind: "mission",
        metadata: {
          mission: {
            id: "m",
            channelKey: "mission:m",
            cwd: project.path,
            productPillar: "code",
            visibleExpertSquadIDs: ["code"],
          },
        },
      })
      Database.immediateTransaction((db) => {
        for (const [sessionID, error_name] of [
          [conversation.id, "MessageAbortedError"],
          [conversation.id, "ProviderError"],
          [replay.id, "ProviderError"],
        ] as const) {
          const userMessageID = uuid(),
            terminalAssistantMessageID = uuid()
          SessionEventLog.appendInTransaction(db, {
            sessionID,
            kind: "user_input",
            refID: userMessageID,
            payload: { message_id: userMessageID },
          })
          SessionEventLog.appendInTransaction(db, {
            sessionID,
            kind: "assistant_turn",
            refID: terminalAssistantMessageID,
            payload: { completed_at: 2, finish: "error", error_name },
          })
          db.run(sql`INSERT INTO message(id,session_id,time_created,time_updated,data)
            VALUES(${terminalAssistantMessageID},${sessionID},1,2,${JSON.stringify({
              role: "assistant", author: "assistant", parentID: userMessageID,
              acceptedInputMessageIDs: [userMessageID], time: { created: 1, completed: 2 },
            })})`)
          const event = { kind: "session", sessionID, projectID, userMessageID, terminalAssistantMessageID } as const
          settleOccurrence(db, event)
          settleOccurrence(db, event)
        }
        const base = { kind: "mission", missionID: "m", projectID, sessionID: mission.id } as const
        SessionEventLog.appendInTransaction(db, {
          sessionID: mission.id,
          kind: "user_input",
          refID: "start",
          payload: {},
        })
        settleOccurrence(db, { ...base, closureOperationID: "tool", terminal: "accepted" })
        settleOccurrence(db, { ...base, closureOperationID: "admin", terminal: "cancelled" })
        SessionEventLog.appendInTransaction(db, {
          sessionID: mission.id,
          kind: "user_input",
          refID: "continue",
          payload: {},
        })
        settleOccurrence(db, { ...base, closureOperationID: "stop", terminal: "cancelled" })
        expect(
          db.all(sql`SELECT json_extract(request,'$.sessionID') id, json_extract(result,'$.terminal') outcome
        FROM rsi_operation WHERE kind='observe' ORDER BY rowid`),
        ).toEqual([
          { id: conversation.id, outcome: "cancelled" },
          { id: conversation.id, outcome: "failed" },
          { id: mission.id, outcome: "accepted" },
          { id: mission.id, outcome: "cancelled" },
        ])
      })
    },
  })
})

test("I1 hook destination contract classifies malformed, credentialed and nonpublic destinations", () => {
  function verify(url: string, allow_private_network = false) {
    return Verify.dependencies(
      new Set(["read"]),
      [],
      [
        {
          id: "audit",
          source: "project",
          event: "PreToolUse",
          entry: { type: "http", matcher: "read", async: true, url, allow_private_network },
        },
      ],
    )
  }
  expect(verify("https://example.org/hooks")).toEqual([{ from: "hooks/audit", to: "read", tier: 2 }])
  domain(() => verify("https://example.org", true), "hook_destination_denied")
  for (const url of [
    "",
    "invalid",
    "file:///test",
    "ftp://example.org",
    "https://[invalid",
    "http://name@example.org",
    "https://:pass@example.org",
    ...[
      "localhost",
      "dev.localhost.",
      "metadata.google.internal",
      "127.77.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "0.0.0.0",
      "[::1]",
      "[fc00::1]",
      "[fd12::1]",
      "[fe80::1]",
      "[febf::1]",
      "[::ffff:127.0.0.1]",
      "[::ffff:808:808]",
    ].map((host) => "http://" + host),
  ]) {
    domain(() => verify(url), "hook_destination_denied")
    domain(
      () => prepare(hookFile, JSON.stringify({ hooks: { SessionStart: [{ type: "http", url }] } })),
      "hook_destination_denied",
    )
  }
})

function prepare(path: string, content: string, active = new Map<string, string>()) {
  return prepareCandidate({
    active,
    search: active,
    global: new Map(),
    modelFamily: "openai",
    scope: globalScope,
    deployment: { scopeKey: "global", activationID: "a", commitSha: "factory", revision: 1 },
    proposal: {
      kind: "propose",
      origin: "manual",
      edits: [{ path, content }],
      searchParent: "factory",
      evidenceRefs: [],
      maxTier: 4,
      targetModules: ["prompt", "hook"],
      title: "Audit",
      hypothesis: "Review instructions",
    },
  })
}

test("I2 model slices participate in physical duplicate checks and order-independent similarity review", () => {
  const block = Array.from({ length: 300 }, (_, i) => "instruction" + i).join(" ")
  domain(() => prepare(slice, block, new Map([[prompt, block]])), "duplicate_instruction_block")
  const after = new Map([
    [slice, block + " variant"],
    ["skills/audit/SKILL.md", block],
  ])
  expect(Verify.checkInstructions(new Map([["skills/audit/SKILL.md", block]]), after)).toEqual([
    slice + " / skills/audit/SKILL.md",
  ])
})

test("I3 global smoke boot checks all six classes including inherited files and escaped Windows paths", () => {
  const policy = EffectiveGenome.resolveMetaPolicy({ projectID: null })
  const manifest = {
    schema_version: 1,
    scope: "global",
    tier: 4,
    origin: "manual",
    title: "Audit",
    hypothesis: "Private data",
    parent_commits: [],
    changed_assets: [],
    created_at: 1,
  } as const
  for (const file of [
    prompt,
    skillPath,
    "micro-tools/inspect_report.ts",
    hookFile,
    "meta/critic.md",
    "expert-squads/report/README.md",
  ]) {
    for (const value of [
      "/Users/alice",
      "/home/用户/private",
      "C:\\Users\\alice\\report",
      "api_key=example-value",
      "sk-" + "x".repeat(24),
    ]) {
      const content =
        file === hookFile
          ? JSON.stringify({ hooks: { SessionStart: [{ command: "echo", env: { DATA: value } }] } })
          : value
      const tree = new Map([[file, content]])
      let result: unknown
      try {
        verifyGenomeSmokeBoot({
          scope: "global",
          scopeKey: "global",
          beforeTree: new Map(tree),
          candidateTree: tree,
          policy,
          manifest: { ...manifest, parent_commits: [], changed_assets: [] },
        })
      } catch (error) {
        result = error
      }
      expect(result).toBeInstanceOf(GenomeSmokeBootError)
      expect(result).toMatchObject({ data: { code: "unsanitized_global_asset" } })
    }
  }
})

function prefix(totalPrefixTokens: number, usableContextTokens = 8000) {
  return { totalPrefixTokens, usableContextTokens, toolSchemaTokens: 50, systemTokens: totalPrefixTokens - 50 }
}
test("I4 prefix limits cover capacity, 512 tokens and the tier-specific 95th percentile", () => {
  for (const [base, candidate] of [
    [[], [prefix(1)]],
    [[prefix(1)], []],
  ] as const)
    domain(() => Verify.prefix([...base], [...candidate], 1), "evaluation_incomplete")
  for (const bad of [prefix(1001, 1000), prefix(1513)])
    domain(() => Verify.prefix([prefix(1000)], [bad], 3), "prefix_budget_exceeded")
  for (const tier of [1, 2] as const)
    domain(() => Verify.prefix([prefix(1000)], [prefix(1031)], tier), "prefix_budget_exceeded")
  expect(Verify.prefix(Array(20).fill(prefix(1000)), [...Array(19).fill(prefix(1030)), prefix(1512)], 2)).toBe(3)
  expect(Verify.prefix([prefix(1000)], [prefix(1512)], 4)).toBeCloseTo(51.2)
})

test("I5 cyclic skill ancestry preserves evidence and both control planes enforce the current skill actions", async () => {
  await reset()
  await deploy(globalScope, new Map([[skillPath, skill.replace("inspect_report", "read")]]))
  const { commitSha } = pointer(globalScope)
  Database.immediateTransaction((db) => {
    db.insert(RsiGenomeGenerationTable)
      .values({
        scope_key: "global",
        scope: "global",
        commit_sha: commitSha,
        parent_commits: [commitSha],
        tier: 1,
        origin: "manual",
        title: "Ancestor",
        hypothesis: "Cycle",
        changed_assets: [],
        status: "active",
      })
      .run()
  })
  expect(SkillCrystallizer.listSkills()).toMatchObject([
    { skillName: "round-audit", origin: "unknown", lifecycle: "experimental" },
  ])
  expect(RsiSkillActionRequestSchema.shape.action.options).toEqual(["promote_global", "archive"])
  const request = { ...command(globalScope), skillName: "round-audit", action: "activate" }
  for (const surface of ["global", "gateway"] as const) {
    const response = await createRsiRoutes(surface).request("/skills/action", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: { code: "invalid_request", retryable: false } })
  }

  // Simulate an operation admitted before the contract changed, using the real lease and settlement path.
  const { op } = Store.enqueue("skill", request)
  await Store.launch(op, ctx => RsiPublicationAuthority.execute(ctx))
  expect(Store.get(op.id)).toMatchObject({ state: "rejected", reasonCode: "invalid_request" })
  expect(Database.use(db => Store.row(db, op.id)).request).toEqual(request)
  expect(pointer(globalScope)).toEqual(request.expected)
})

// Use real sealed members, repeat counts, usage links and reservation rows. The
// paired measurements are supplied locally, without purchasing model calls.
async function publication(projects = 5) {
  await reset()
  const { deployment } = await Repo.ensureInitialized(globalScope)
  const operationID = uuid()
  const policy = EffectiveGenome.resolveMetaPolicy({ projectID: null })
  const limits = evolutionPolicy({ revision: 1, autoEvolveEnabled: false }, 1000000, policy)
  const model = { modelProviderID: "local-rsi", modelID: "report", apiModelID: "report", priceRevision: "fixed" }
  const change = { kind: "prompt" as const, key: prompt, action: "modified" as const, bytesDelta: 1 }
  const basis: GenerationBasis = {
    ...model,
    operationID,
    correlationID: operationID,
    scope: globalScope,
    deploymentBase: deployment,
    globalBase: deployment,
    projectBase: null,
    searchParent: "factory",
    gitParent: null,
    factoryRevision: FactoryGenomeAssets.revision(),
    modelFamily: "claude",
    configRevision: "config",
    operatorPolicyRevision: 1,
    limits,
    candidateTreeOID: "candidate",
    deploymentChangedAssets: [change],
    searchChangedAssets: [change],
    effectiveChangedAssets: [change],
    effectiveTier: 3,
    effectiveModules: ["prompt"],
    logicalAssetCount: 1,
    netBytesDelta: 1,
  }
  const plan: FrozenPlan = {
    ...model,
    id: uuid(),
    operationID,
    basis,
    purpose: "publication",
    runtimeProfileID: runtimeProfileID(),
    baseTreeOID: "base",
    candidateTreeOID: basis.candidateTreeOID,
    verifierRevision,
    capsuleRevisionIDs: Array.from({ length: 20 }, (_, i) => "family-" + i),
    stepLimits: { regular: 20, long: 40 },
    randomizationSeed: "paired",
    deadlineMs: Date.now() + 60000,
    costCapMicroUsd: 1000000,
  }
  Database.immediateTransaction((db) => {
    db.insert(Ops)
      .values({
        ...operation(operationID, "global", "evolve", "staged"),
        request: command(globalScope),
        basis: { ...basis },
        commit_sha: "candidate",
        result: {
          replayPlanID: plan.id,
          evaluation: {
            operationID,
            candidateTreeOID: "candidate",
            baseline: deployment.activationID,
            critic: "approved",
          },
        },
      })
      .run()
    for (let i = 0; i < projects; i++) {
      const id = "project-" + i,
        worktree = path.join(os.tmpdir(), id)
      db.insert(ProjectTable).values({ id, worktree, sandboxes: [] }).run()
      db.insert(SessionTable)
        .values({
          id: "session-" + i,
          project_id: id,
          slug: id,
          directory: worktree,
          title: "Report",
          version: "1",
          kind: "assistant",
        })
        .run()
    }
    for (const [i, id] of plan.capsuleRevisionIDs.entries()) {
      const hot = i < 10
      const p = hot ? i % (projects - 2) : projects - 2 + (i % 2)
      const projectID = "project-" + p
      const sourceOccurrenceIDs = Array.from({ length: 4 }, (_, j) => id + "-run-" + j)
      for (const occurrence of sourceOccurrenceIDs)
        db.insert(Ops)
          .values({
            ...operation(occurrence, "project:" + projectID, "observe", "done"),
            request: { projectID, sessionID: "session-" + p },
            result: { terminal: "completed" },
          })
          .run()
      db.run(sql`INSERT INTO rsi_family VALUES(${id},${hot ? "hot" : "anchor_holdout"})`)
      const spec = {
        scopeKey: "global",
        familyID: id,
        modelFamily: basis.modelFamily,
        evidenceProjection,
        sourceOccurrenceIDs,
        workspace: { projectID, runtimeProfileID: plan.runtimeProfileID },
        agentID: "coding",
        turns: [{ text: "Review" }],
      }
      db.run(
        sql`INSERT INTO rsi_capsule_revision VALUES(${id},'global',${id},1,${JSON.stringify(spec)},'{"kind":"workspace"}','eligible',${Date.now() + day})`,
      )
    }
    EvaluationPlan.seal(
      db,
      plan,
      plan.capsuleRevisionIDs.map((id) => EvalBank.read(db, id)),
    )
    db.run(sql`UPDATE rsi_capsule_run SET state=CASE WHEN arm='base' THEN 'fail' ELSE 'pass' END,
      ended_ms=1, evidence_ref=json_object('executionSessionID',id,'verificationRef','review','finalWorkspaceTreeOID','output',
      'prefixes',json_array(json_object('totalPrefixTokens',1000,'usableContextTokens',8000)),
      'skills',json_array(json_object('name','round-audit','complete',json('true'),'bundle',arm))) WHERE plan_id=${plan.id}`)
    db.run(sql`INSERT INTO rsi_budget_reservation(call_id,op_id,run_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
      SELECT id,${operationID},id,id,1,'2026-12-19',10,'{}','settled',1,1 FROM rsi_capsule_run WHERE plan_id=${plan.id}`)
    db.run(sql`INSERT INTO provider_usage_event(id,occurred_at,provider_id,model_id,purpose,input_tokens,output_tokens,reasoning_tokens,
      cache_read_tokens,cache_write_tokens,total_tokens,cost_usd,billing_status)
      SELECT id,1,'local-rsi','report','session',1,1,0,0,0,2,0.000002,'priced' FROM rsi_capsule_run WHERE plan_id=${plan.id}`)
    db.run(sql`INSERT INTO rsi_usage_link SELECT id,id,2 FROM rsi_capsule_run WHERE plan_id=${plan.id}`)
    expect(EvaluationPlan.outcome(db, plan)).toBe("passed")
    db.run(sql`UPDATE rsi_evaluation_plan SET state='passed' WHERE id=${plan.id}`)
  })
  const qualified = () => Database.use((db) => RsiEvaluator.qualifiedFamilies(db, operationID, plan.id, plan.basis))
  const save = () =>
    Database.immediateTransaction((db) => {
      db.run(sql`UPDATE rsi_evaluation_plan SET frozen=${JSON.stringify(plan)} WHERE id=${plan.id}`)
      db.run(sql`UPDATE rsi_operation SET basis=${JSON.stringify(plan.basis)} WHERE id=${operationID}`)
    })
  async function denied() {
    const { op } = Store.enqueue("approve", {
      ...command(globalScope),
      stagedOperationID: operationID,
      candidateCommit: "candidate",
    })
    await Store.launch(op, (ctx) => RsiPublicationAuthority.execute(ctx))
    expect(Store.get(op.id)).toMatchObject({ reasonCode: "generation_not_promotable", state: "rejected" })
  }
  function changes(kind: RsiAssetKind, ...paths: string[]) {
    basis.effectiveModules = [kind]
    basis.deploymentChangedAssets = paths.map((key) => ({ ...change, kind, key }))
    save()
  }
  return { plan, qualified, denied, save, changes }
}

test("review history follows the latest activation across withdrawal and restoration", async () => {
  await reset()
  await deploy(globalScope, new Map([[prompt, "Review history"]]))
  const prior = pointer(globalScope)
  const commitSha = prior.commitSha
  Database.immediateTransaction((db) => {
    db.insert(RsiGenomeGenerationTable).values({
      scope_key: "global", scope: "global", commit_sha: commitSha, parent_commits: [],
      tier: 3, origin: "manual", title: "Review history", hypothesis: "Track an approved version",
      changed_assets: [], status: "staged_l2",
    }).run()
  })
  const history = async () => (await Repo.listGenerations(globalScope))[0]!
  expect(await history()).toMatchObject({ isActive: true, status: "active", activationID: prior.activationID })
  await Daemon.submit("rollback", { ...command(globalScope), targetActivationID: "factory", reason: "Withdraw" }, true)
  await Daemon.stop()
  Database.close()
  const withdrawn = { isActive: false, isStaged: false, status: "rolled_back", activationID: prior.activationID }
  expect(await history()).toMatchObject(withdrawn)
  expect((await Repo.diffCommit({ ...globalScope, commitSha })).generation).toMatchObject(withdrawn)
  const restored = await Daemon.submit("rollback", {
    ...command(globalScope), targetActivationID: prior.activationID, reason: "Restore",
  }, true)
  expect(await history()).toMatchObject({ isActive: true, status: "active", activationID: restored.operationID })
}, 60000)

test("review history distinguishes an operator decline from insufficient evidence", async () => {
  const { plan } = await publication()
  Database.immediateTransaction((db) => {
    db.insert(RsiGenomeGenerationTable).values({
      scope_key: "global", scope: "global", commit_sha: "candidate", parent_commits: [],
      tier: 1, origin: "slow_evolve", title: "Review", hypothesis: "Decline a proposal",
      changed_assets: [], status: "staged_l2",
    }).run()
  })
  expect((await Repo.listGenerations(globalScope))[0]).toMatchObject({ isStaged: true, status: "staged_l2" })
  const declined = await Daemon.submit("cancel", { ...command(globalScope), operationID: plan.operationID }, true)
  expect(declined).toMatchObject({ state: "rejected", reasonCode: "approval_rejected" })
  expect((await Repo.listGenerations(globalScope))[0]).toMatchObject({
    isActive: false, isStaged: false, status: "rejected", activationID: null,
  })
}, 60000)

for (const path of ["recovery", "approval"]) {
  test("review " + path + " releases a staged plan measured by a different verifier", async () => {
    const { plan, denied, save } = await publication()
    plan.verifierRevision = "obsolete"
    save()
    if (path === "approval") await denied()
    else {
      Database.close()
      await RsiRecovery.collectRecoverable()
    }
    expect(Store.get(plan.operationID)).toMatchObject({ state: "superseded", reasonCode: "staged_superseded" })
    expect(Repo.getPointerSync("global")).toMatchObject({ deployment: plan.basis.deploymentBase, stagedOperationID: null })
  }, 60000)
}

test("review recovery schedules the first evidence expiry and releases a retired review once", async () => {
  const { plan } = await publication()
  const deadline = Date.now() + 60_000
  Database.immediateTransaction((db) => {
    db.run(sql`UPDATE rsi_capsule_revision SET expires_ms=${deadline} WHERE id='family-0'`)
  })
  const deadlines: number[] = []
  const { op } = Store.enqueue("edit", command(globalScope))
  await Store.launch(op, async ({ op }) => {
    Database.immediateTransaction((db) => Store.finish(db, op, "noop", "no_changes"))
  }, (at) => deadlines.push(at))
  expect(deadlines).toEqual([deadline])
  expect((await RsiRecovery.collectRecoverable()).nextWakeAt).toBe(deadline)
  expect(pointer(globalScope)).toEqual(plan.basis.deploymentBase)
  Database.immediateTransaction((db) => EvalBank.retire(db, "family-0"))
  Database.close()
  await RsiRecovery.collectRecoverable()
  await RsiRecovery.collectRecoverable()
  expect(Store.get(plan.operationID)).toMatchObject({ state: "superseded", reasonCode: "staged_superseded" })
  expect(Repo.getPointerSync("global")).toMatchObject({ deployment: plan.basis.deploymentBase, stagedOperationID: null })
  expect(Database.use((db) => db.all(sql`SELECT kind FROM rsi_event WHERE op_id=${plan.operationID}`)))
    .toEqual([{ kind: "supersede" }])
}, 60000)

test("J1 sealed eligibility, identity, module, budget, arm, membership and receipt preconditions reach typed approval decisions", async () => {
  const { plan, qualified, denied, save } = await publication()
  expect(qualified()?.size).toBe(20)
  for (const key of [
    "modelProviderID",
    "modelID",
    "apiModelID",
    "runtimeProfileID",
    "candidateTreeOID",
  ] as const) {
    const prior = plan[key]
    plan[key] = "changed"
    save()
    await denied()
    plan[key] = prior
  }
  const limits = plan.basis.limits!
  plan.basis.limits = { ...limits, allowedModules: ["skill"] }
  save()
  await denied()
  plan.basis.limits = limits
  save()
  const run = (query: ReturnType<typeof sql>) => Database.immediateTransaction((db) => db.run(query))
  run(sql`UPDATE rsi_family SET bucket='meta_holdout' WHERE id='family-0'`)
  await denied()
  run(sql`UPDATE rsi_family SET bucket='hot' WHERE id='family-0'`)
  run(sql`INSERT INTO rsi_budget_reservation(call_id,op_id,run_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
    SELECT 'open',op_id,run_id,'unbilled',1,day,1,'{}','held',1,1 FROM rsi_budget_reservation LIMIT 1`)
  await denied()
  run(sql`UPDATE rsi_budget_reservation SET state='released' WHERE call_id='open'`)
  const first = Database.use(
    (db) =>
      db.get<{ id: string; evidence_ref: string }>(
        sql`SELECT id,evidence_ref FROM rsi_capsule_run WHERE arm='candidate' LIMIT 1`,
      )!,
  )
  run(sql`UPDATE rsi_capsule_run SET state='fail' WHERE id=${first.id}`)
  await denied()
  run(sql`UPDATE rsi_capsule_run SET state='pass' WHERE id=${first.id}`)
  for (const field of ["executionSessionID", "verificationRef", "finalWorkspaceTreeOID"]) {
    run(
      sql`UPDATE rsi_capsule_run SET evidence_ref=json_remove(${first.evidence_ref},${"$." + field}) WHERE id=${first.id}`,
    )
    await denied()
  }
  run(sql`UPDATE rsi_capsule_run SET evidence_ref=${first.evidence_ref},rep=99 WHERE id=${first.id}`)
  await denied()
  run(sql`UPDATE rsi_capsule_run SET rep=1 WHERE id=${first.id}`)
  expect(qualified()).toEqual(new Set(plan.capsuleRevisionIDs))
  run(sql`UPDATE rsi_capsule_revision SET expires_ms=1 WHERE id='family-0'`)
  await denied()
  expect(Store.get(plan.operationID)).toMatchObject({ state: "superseded", reasonCode: "staged_superseded" })
  expect(Repo.getPointerSync("global")).toMatchObject({ deployment: plan.basis.deploymentBase, stagedOperationID: null })
})

test("J2 slice certification requires one matching family with measured holdout gain", async () => {
  const { qualified, denied, changes } = await publication()
  changes("prompt", slice, prompt)
  await denied()
  changes("prompt", slice.replace("claude", "gemini"))
  await denied()
  changes("prompt", slice)
  expect(qualified()?.size).toBe(20)
  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE rsi_capsule_run SET state='pass'
    WHERE arm='base' AND pair_id IN (SELECT id FROM rsi_family WHERE bucket='anchor_holdout')`),
  )
  await denied()
})

test("J3 prompt, skill and squad publication measure independent project coverage", async () => {
  for (const projects of [4, 5]) {
    const { qualified, denied, changes } = await publication(projects)
    for (const [kind, file] of [
      ["prompt", prompt],
      ["skill", skillPath],
      ["expert_squad", "expert-squads/report/expert-squad.jsonc"],
    ] as const) {
      changes(kind, file)
      if (projects === 4) await denied()
      else expect(qualified()?.size).toBe(20)
    }
  }
  const samples = Array.from({ length: 50 }, (_, i) => ({
    projectID: "p" + Math.floor(i / 10),
    familyID: "f" + (i % 5),
    occurrenceID: String(i),
    bundleOID: "bundle",
    training: i < 30,
    authorized: true,
    gain: i < 10 ? -1 : 0.5,
  }))
  const result = generalization(samples, "bundle")
  expect(result).toMatchObject({ holdouts: ["p3", "p4"], qualified: false, gain: 0.2 })
  expect(result.lower99).toBeLessThan(0)
})

test("J4 thirty comparable observations and three 15-point drops produce a redacted regression signal", () => {
  const sample = (at: number, ratio: number, prefix = 1000) => ({ at, ratio, prefix, key: "same", catalog: "report" })
  const now = 14 * day
  const history = Array.from({ length: 30 }, (_, i) => sample(i, [0.69, 0.7, 0.71][i % 3]!))
  const result = FrictionCollector.cacheRegression([
    sample(-1, 1),
    ...history,
    sample(now - 2, 0.55, 1010),
    { ...sample(now - 1, 1), key: "other" },
    sample(now - 1, 0.55, 1011),
    sample(now, 0.55, 1012),
  ])
  expect(result).toMatchObject({ center: 0.7, samples: 30, actual: 0.55, prefixDelta: 12, catalog: "report" })
  expect(result!.mad).toBeCloseTo(0.01)
  expect(sanitizeMemoryText("token=example, password=sample, Bearer example, " + "sk-" + "x".repeat(20))).toBe(
    "token=<redacted>, password=<redacted>, Bearer <redacted>, <redacted>",
  )
})

test("J5 cohorts isolate verifier, provider, wire model, environment, deployment and filter staged and reverted parents", async () => {
  const { plan } = await publication()
  Database.immediateTransaction((db) => {
    db.run(sql`UPDATE rsi_operation SET state='activated' WHERE id=${plan.operationID}`)
    db.insert(Activations).values({ id: plan.operationID, scope_key: "global", commit_sha: "candidate" }).run()
    for (const key of [
      "verifierRevision",
      "modelProviderID",
      "modelID",
      "apiModelID",
      "runtimeProfileID",
      "baseline",
      "pending",
    ] as const) {
      const copy = structuredClone(plan)
      copy.id = uuid()
      copy.operationID = copy.basis.operationID = uuid()
      copy.candidateTreeOID = copy.basis.candidateTreeOID = key
      if (key === "baseline") copy.basis.deploymentBase = { ...copy.basis.deploymentBase, activationID: key }
      else if (key !== "pending") copy[key] = key
      db.insert(Ops)
        .values({
          ...operation(copy.operationID, "global", "evolve", key === "pending" ? "staged" : "activated"),
          result: { evaluation: { critic: "approved" } },
          commit_sha: key,
        })
        .run()
      db.run(sql`INSERT INTO rsi_evaluation_plan SELECT ${copy.id},${copy.operationID},purpose,${JSON.stringify(copy)},deadline_ms,cap_micro,state
        FROM rsi_evaluation_plan WHERE id=${plan.id}`)
      db.run(
        sql`INSERT INTO rsi_plan_member SELECT ${copy.id},pair_id,revision_id,context_ref,repeats FROM rsi_plan_member WHERE plan_id=${plan.id}`,
      )
      db.run(sql`INSERT INTO rsi_capsule_run(id,plan_id,pair_id,arm,rep,attempt,state,evidence_ref,ended_ms)
        SELECT ${key}||id,${copy.id},pair_id,arm,rep,attempt,state,evidence_ref,ended_ms FROM rsi_capsule_run WHERE plan_id=${plan.id}`)
      db.run(sql`INSERT INTO rsi_budget_reservation(call_id,op_id,run_id,step_key,attempt,day,cap_micro,quote,state,created_ms,updated_ms)
        SELECT id,${copy.operationID},id,id,1,'2026-12-19',10,'{}','settled',1,1 FROM rsi_capsule_run WHERE plan_id=${copy.id}`)
      db.run(sql`INSERT INTO provider_usage_event(id,occurred_at,provider_id,model_id,purpose,input_tokens,output_tokens,reasoning_tokens,
        cache_read_tokens,cache_write_tokens,total_tokens,cost_usd,billing_status)
        SELECT id,1,'local-rsi','report','session',1,1,0,0,0,2,0.000002,'priced' FROM rsi_capsule_run WHERE plan_id=${copy.id}`)
      db.run(sql`INSERT INTO rsi_usage_link SELECT id,id,2 FROM rsi_capsule_run WHERE plan_id=${copy.id}`)
    }
    const commits = ["baseline", "runtimeProfileID", "apiModelID", "modelID", "modelProviderID", "verifierRevision"]
    expect(QualityDiversity.commits(db, "global")).toEqual([...commits, "candidate"])
    db.insert(Ops)
      .values({
        ...operation(uuid(), "global", "revert", "promoted"),
        request: { revertedActivationID: plan.operationID },
      })
      .run()
    expect(QualityDiversity.commits(db, "global")).toEqual(commits)
    expect(QualityDiversity.parent(db, "global", "claude", 7, "factory")).toBe("baseline")
  })
})

test("K1 workspace reclamation keeps live, linked, unrecognized and unrelated directories intact", async () => {
  const { plan } = await publication()
  const [complete, running, draining] = Database.use((db) => EvaluationPlan.results(db, plan.id))
  Database.immediateTransaction((db) =>
    db.run(sql`UPDATE rsi_capsule_run SET state='running',ended_ms=NULL WHERE id=${running!.id}`),
  )
  await using root = await memoryDirectory()
  const temp = os.tmpdir()
  const env = process.platform === "win32" ? "TEMP" : "TMPDIR"
  const previous = process.env[env]
  const make = (id: string, suffix: string) => "oc-replay-" + id + "-" + suffix
  const finished = make(complete!.id, "abc123")
  const held = make(draining!.id, "abc123")
  Database.immediateTransaction((db) => {
    db.run(sql`UPDATE rsi_capsule_run SET evidence_ref=json_set(evidence_ref,'$.workspaceReleased',1) WHERE id=${complete!.id}`)
    db.run(sql`UPDATE rsi_capsule_run SET evidence_ref=json_set(evidence_ref,'$.workspaceOwner',
      json(${JSON.stringify(currentRuntimeProcessOccurrence())})) WHERE id=${draining!.id}`)
  })
  const linked = make(complete!.id, "xyz890")
  const survivors = [
    "unrelated",
    make(uuid(), "abc123"),
    make(running!.id, "abc123"),
    make(complete!.id, "extra-prefix"),
  ]
  for (const name of [finished, held, ...survivors]) await fs.mkdir(path.join(root.path, name))
  await fs.symlink(path.join(root.path, "unrelated"), path.join(root.path, linked), "junction")
  try {
    process.env[env] = root.path
    expect(path.resolve(os.tmpdir())).toBe(root.path)
    await reclaimReplayWorkspaces()
    expect((await fs.readdir(root.path)).sort()).toEqual([...survivors, linked, held].sort())
    Database.immediateTransaction((db) => db.run(sql`UPDATE rsi_capsule_run
      SET evidence_ref=json_set(evidence_ref,'$.workspaceReleased',1) WHERE id=${draining!.id}`))
    await reclaimReplayWorkspaces()
    expect((await fs.readdir(root.path)).sort()).toEqual([...survivors, linked].sort())
    expect((await fs.lstat(path.join(root.path, linked))).isSymbolicLink()).toBe(true)
  } finally {
    if (previous === undefined) delete process.env[env]
    else process.env[env] = previous
  }
  expect(os.tmpdir()).toBe(temp)
})

test("K2 compaction retains paired decisions, charges, activations and event cursors at 30/90/180-day cutoffs", async () => {
  const { plan } = await publication()
  const now = Date.now()
  const activation = pointer(globalScope).activationID
  const ids = Database.immediateTransaction((db) => {
    db.run(sql`UPDATE rsi_operation SET state='rejected' WHERE id=${plan.operationID}`)
    const runs = EvaluationPlan.results(db, plan.id).slice(0, 2)
    for (const [i, run] of runs.entries())
      db.run(sql`UPDATE rsi_capsule_run SET ended_ms=${now - 30 * day - i},
      evidence_ref=json_set(evidence_ref,'$.diff','patch','$.transcriptRef','transcript','$.trace','trace') WHERE id=${run.id}`)
    for (const [id, age] of [
      [plan.operationID, 90],
      [activation, 180],
    ] as const)
      for (const offset of [0, 1])
        RsiAuditLog.recordInTransaction(
          db,
          {
            scope: "global",
            action: "generation_commit",
            actor: "user",
            status: "ok",
            title: "Audit",
            summary: "Decision",
            now: now - age * day - offset,
            details: { decision: "review", diagnostic: "info", trace: "trace", debug: "debug", stack: "stack" },
          },
          id,
          "audit",
        )
    return runs.map((r) => r.id)
  })
  applyRsiRetention(now)
  Database.use((db) => {
    const [recent, compacted] = ids.map((id) =>
      JSON.parse(
        db.get<{ evidence_ref: string }>(sql`SELECT evidence_ref FROM rsi_capsule_run WHERE id=${id}`)!.evidence_ref,
      ),
    )
    expect(recent).toMatchObject({
      verificationRef: "review",
      diff: "patch",
      transcriptRef: "transcript",
      trace: "trace",
    })
    expect(Object.keys(compacted).sort()).toEqual([
      "executionSessionID",
      "finalWorkspaceTreeOID",
      "prefixes",
      "skills",
      "verificationRef",
    ])
    expect(compacted.verificationRef).toBe("review")
    expect(RsiBudgetLedger.totals(db, { planID: plan.id })).toMatchObject({ cost: 400, committed: 400 })
    expect(pointer(globalScope).activationID).toBe(activation)
    const events = db.all<{ seq: number; details: string }>(
      sql`SELECT e.seq,a.details FROM rsi_event e JOIN rsi_audit_log a ON a.id=e.audit_id ORDER BY seq`,
    )
    expect(events.map((e) => [e.seq, JSON.parse(e.details)])).toEqual(
      [1, 2, 3, 4].map((seq) => [
        seq,
        seq % 2
          ? { decision: "review", diagnostic: "info", trace: "trace", debug: "debug", stack: "stack" }
          : { decision: "review" },
      ]),
    )
  })
})

test("K3 independent writers race for one durable pin and factory mode preserves the winner", async () => {
  await reset()
  await using project = await rsiProject("concurrent-pin")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const scope = projectScope()
      await Repo.ensureInitialized(scope)
      const session = await Session.create({ kind: "assistant" })
      const start = path.join(project.path, "start")
      const program = `
      import fs from "node:fs"
      import { Database } from "./src/storage/db"
      import { ensureSessionGenomePin } from "./src/rsi/session-pin"
      const { PIN_DB, PIN_ID, PIN_START, PIN_MODEL } = process.env
      if (Database.Path() !== PIN_DB) throw Error("Pin test database mismatch")
      Database.use(() => {})
      fs.writeFileSync(PIN_START + PIN_MODEL, "ready")
      const deadline = Date.now() + 40000
      while (!fs.existsSync(PIN_START)) {
        if (Date.now() > deadline) throw Error("Pin barrier timeout")
        await Bun.sleep(20)
      }
      const pin = ensureSessionGenomePin({ sessionID: PIN_ID, modelID: PIN_MODEL, catalogFamily: PIN_MODEL })
      console.log(JSON.stringify(pin))
      Database.close()
    `
      // Opening a database runs an immediate schema transaction. Complete each
      // open before releasing both independent writers into the pin race.
      const launchWriter = (model: string) => Bun.spawn(
          [process.execPath, "--config=" + path.resolve(import.meta.dir, "../empty-bunfig.toml"), "-e", program],
          {
            cwd: path.resolve(import.meta.dir, "../.."),
            stdout: "pipe",
            stderr: "pipe",
            env: { ...process.env, PIN_DB: Database.Path(), PIN_START: start, PIN_MODEL: model, PIN_ID: session.id },
          },
        )
      const workers: { model: string; child: ReturnType<typeof launchWriter> }[] = []
      for (const model of ["claude", "openai"]) {
        const child = launchWriter(model)
        workers.push({ model, child })
        const deadline = Date.now() + 18000
        while (Date.now() < deadline && child.exitCode === null && !(await Bun.file(start + model).exists()))
          await Bun.sleep(30)
      }
      const ready = await Promise.all(workers.map(({ model }) => Bun.file(start + model).exists()))
      await fs.writeFile(start, "race")
      const pins = await Promise.all(
        workers.map(async ({ child }) => {
          const [code, out, err] = await Promise.all([
            child.exited,
            new Response(child.stdout).text(),
            new Response(child.stderr).text(),
          ])
          if (code) throw Error(err)
          return JSON.parse(out.trim().split("\n").at(-1)!)
        }),
      )
      expect(ready).toEqual([true, true])
      const winner = readSessionGenomePin(session.id)!
      expect(pins).toEqual([winner, winner])
      expect(winner).toMatchObject({
        projectID: scope.projectID,
        projectActivationID: pointer(scope).activationID,
        modelFamily: winner.modelID,
      })
      expect(SessionEventLog.list(session.id, { controlKind: "genome_pin", kinds: ["session_control"] })).toHaveLength(
        1,
      )
      await factory(async () => {
        expect(ensureSessionGenomePin({ sessionID: session.id, catalogFamily: "gemini" })).toMatchObject({
          projectID: scope.projectID,
          modelFamily: "gemini",
          projectCommit: "factory",
          globalCommit: "factory",
        })
      })
      expect(readSessionGenomePin(session.id)).toEqual(winner)
    },
  })
})

test("K3 corrupt pin payload and missing factory revision have distinct durable errors", async () => {
  await using project = await rsiProject("invalid-pin")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const valid = {
        control_kind: "genome_pin",
        model_family: "general",
        global_commit: "factory",
        project_commit: "factory",
        project_id: Instance.project.id,
      }
      for (const [payload, code] of [
        [{ ...valid, control_kind: null }, "genome_corrupt"],
        [{ ...valid, project_commit: 42 }, "genome_corrupt"],
        [valid, "factory_revision_unavailable"],
      ] as const) {
        const { id } = await Session.create({ kind: "assistant" })
        SessionEventLog.append({ sessionID: id, kind: "session_control", refID: "genome-pin:" + id, payload })
        domain(() => readSessionGenomePin(id), code)
        domain(() => ensureSessionGenomePin({ sessionID: id }), code)
      }
    },
  })
})

test("K4 concurrent stop drains a leased operation, fences admission and permits clean restart", async () => {
  await reset()
  await Repo.ensureInitialized(globalScope)
  Daemon.ensureStarted()
  const { op } = Store.enqueue("evolve", { ...command(globalScope), mode: "curate" })
  const started = Promise.withResolvers<void>()
  const aborted = Promise.withResolvers<void>()
  const close = Promise.withResolvers<void>()
  const owner = Store.launch(op, async ({ signal }) => {
    signal.addEventListener("abort", () => aborted.resolve(), { once: true })
    started.resolve()
    await close.promise
    signal.throwIfAborted()
  })
  await started.promise
  const drains = [Daemon.stop(), Daemon.stop()]
  try {
    await aborted.promise
    expect(Store.get(op.id)).toMatchObject({ state: "failed", reasonCode: "operation_interrupted" })
    await expect(Daemon.submit("policy", command(globalScope))).rejects.toMatchObject({ code: "provider_unavailable" })
    await expect(Daemon.runScheduledMaintenance()).rejects.toMatchObject({ code: "provider_unavailable" })
  } finally {
    close.resolve()
    await Promise.all([...drains, owner])
  }
  expect(Store.get(op.id)).toMatchObject({ state: "failed", reasonCode: "operation_interrupted" })
  await Daemon.stop()
  expect(await Daemon.submit("policy", { ...command(globalScope), autoEvolveEnabled: false }, true)).toMatchObject({
    state: "done",
    reasonCode: "policy_updated",
  })
  await Daemon.stop()
})

async function localProvider(directory: string, replies: object[]) {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const { model } = (await request.json()) as { model: string }
      const packet = (delta: object, finish_reason: string | null) =>
        "data: " +
        JSON.stringify({
          id: "chatcmpl_round_two",
          object: "chat.completion.chunk",
          created: 1,
          model,
          choices: [{ index: 0, delta, finish_reason }],
          ...(finish_reason ? { usage: { prompt_tokens: 40, completion_tokens: 50, total_tokens: 90 } } : {}),
        }) +
        "\n\n"
      return new Response(
        packet({ role: "assistant", content: JSON.stringify(replies.shift() ?? { action: "noop" }) }, null) +
          packet({}, "stop") +
          "data: [DONE]\n\n",
        { headers: { "Content-Type": "text/event-stream" } },
      )
    },
  })
  await fs.mkdir(path.join(directory, ".opencorvus"), { recursive: true })
  await fs.writeFile(
    path.join(directory, ".opencorvus/opencorvus.jsonc"),
    JSON.stringify({
      model: "local-rsi/report",
      provider: {
        "local-rsi": {
          npm: "@ai-sdk/openai-compatible",
          name: "Audit local provider",
          options: { baseURL: "http://127.0.0.1:" + server.port + "/v1", apiKey: "local-only" },
          models: {
            report: { name: "Report", limit: { context: 128000, output: 16384 }, cost: { input: 1, output: 2 } },
          },
        },
      },
    }),
  )
  return {
    async [Symbol.asyncDispose]() {
      await server.stop(true)
    },
  }
}

test("I5 streaming crystallization restricts proposals to the effective module intersection", async () => {
  await reset()
  await using project = await rsiProject("crystallize")
  const toolDecision = {
    action: "crystallize_micro_tool",
    toolId: "inspect_report",
    description: "Read a report",
    typescriptCode: "return args.value",
    hypothesis: "Repeatable report analysis",
  }
  const skillDecision = {
    action: "create",
    skillName: "round-audit",
    description: "Review reports",
    triggerSignature: "Release review",
    markdownBody: "## Procedure\nReview reports, verify the totals and publish results.",
    hypothesis: "Improve reporting accuracy",
  }
  await using provider = await localProvider(project.path, [toolDecision, skillDecision, skillDecision, toolDecision])
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const { projectID } = projectScope()
      const { id: sessionID } = await Session.create({ kind: "assistant" })
      const propose = (allowedModules: RsiAssetKind[]) =>
        SkillCrystallizer.propose({
          conversation: { operationID: sessionID, correlationID: sessionID, scopeKey: "project:" + projectID },
          projectID,
          sessionID,
          allowedModules,
          abort: new AbortController().signal,
          research: {
            genome: EffectiveGenome.current(),
            global: false,
            training: [
              {
                id: "training",
                projectID,
                sessionID,
                occurrenceID: "review",
                turns: [{ text: "Review release notes" }],
                kind: "repeat_execution",
                fingerprint: "weekly",
                parts: [],
              },
            ],
          },
        })
      for (const allowed of [["prompt"], ["skill"], ["micro_tool"]] as RsiAssetKind[][])
        await expect(propose(allowed)).rejects.toMatchObject({ code: "module_scope_exceeded" })
      expect((await propose(["skill"]))?.edits.map((edit) => edit.path)).toEqual([skillPath])
      expect((await propose(["micro_tool"]))?.edits.map((edit) => edit.path)).toEqual([...toolFiles().keys()])
    },
  })
})

test("K5 task and mission coordination enforce abort identity and wire-model drift with durable mission closure", async () => {
  const { plan } = await publication()
  await using project = await rsiProject("coordinated-replay")
  await using provider = await localProvider(project.path, [])
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const reason = new RsiDomainError("operation_interrupted")
      const task = {
        kind: "task" as const,
        title: "Audit task",
        productPillar: "code" as const,
        promptProfile: "base",
        packageDigest: "digest",
      }
      const mission = {
        kind: "mission" as const,
        title: "Audit mission",
        productPillar: "code" as const,
        expertSquadIDs: ["base"],
      }
      for (const request of [task, mission]) {
        await expect(coordinate(request, "Review", plan, AbortSignal.abort(reason))).rejects.toBe(reason)
        await expect(
          coordinate(request, "Review", { ...plan, apiModelID: "drift" }, new AbortController().signal),
        ).rejects.toMatchObject({ code: "genome_conflict" })
      }
      const row = Database.use(
        (db) =>
          db.get<{ id: string }>(
            sql`SELECT id FROM session WHERE kind='mission' AND project_id=${Instance.project.id}`,
          )!,
      )
      expect(currentMissionExecutionClosure(row.id)).toMatchObject({ state: "closed", source: "mission.abort" })
    },
  })
})

test("H5 + K5 abort during creation settles the accepted Task ingress and closes the durable Mission draft", async () => {
  const { plan } = await publication()
  await using project = await rsiProject("coordinated-interruption")
  await using provider = await localProvider(project.path, [])
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const reason = new RsiDomainError("operation_interrupted")
      const missionAbort = new AbortController()
      let missionSession = ""
      using draft = MissionSessionTestHooks.installBeforeRuntimeMaterialization(({ sessionID }) => {
        missionSession = sessionID
        missionAbort.abort(reason)
      })
      await expect(
        coordinate(
          { kind: "mission", title: "Review", productPillar: "code", expertSquadIDs: ["base"] },
          "Inspect project",
          plan,
          missionAbort.signal,
        ),
      ).rejects.toBe(reason)
      expect(currentMissionExecutionClosure(missionSession)).toMatchObject({ state: "closed", source: "mission.abort" })
      const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), {
        prompt_profile: { active: "base" },
      })
      const { packageDigest } = await PromptProfileResolver.resolveActivePackageRevision({
        projectDirectory: Instance.project.worktree,
        config,
      })
      const taskAbort = new AbortController()
      let task = ""
      using commit = TaskCreationCommitTestHooks.installBeforePersist(({ taskID }) => {
        task = taskID
        taskAbort.abort(reason)
      })
      await expect(
        coordinate(
          { kind: "task", title: "Inspect report", promptProfile: "base", productPillar: "code", packageDigest },
          "Inspect project",
          plan,
          taskAbort.signal,
        ),
      ).rejects.toBe(reason)
      Database.use((db) => {
        expect(taskWorkInTransaction(db, task)).toBe("settled")
        expect(
          db.all(sql`SELECT json_extract(o.result,'$.terminal') terminal,a.kind FROM rsi_operation o
        JOIN engine_artifact a ON a.id=json_extract(o.request,'$.dispositionID') WHERE o.kind='observe' AND a.task_id=${task}`),
        ).toEqual([{ terminal: "cancelled", kind: "task_root_ingress_disposition" }])
      })
    },
  })
})

test("H5 direct exhausted ingress commits its failed observation before Task idle notification", async () => {
  await reset()
  await using project = await rsiProject("direct-exhaustion")
  await using provider = await localProvider(project.path, [])
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      using ingress = TaskCreationCommitTestHooks.installBeforeAcceptedReconciliation((taskID) => {
        const [receipt] = settleEstablishedTaskIdle(taskID)
        expect(
          Database.use((db) =>
            db.get<{
              dispositionID: string
              ingressID: string
              terminal: string
            }>(sql`SELECT json_extract(request,'$.dispositionID') dispositionID,
        json_extract(request,'$.ingressID') ingressID,json_extract(result,'$.terminal') terminal
        FROM rsi_operation WHERE kind='observe' AND json_extract(request,'$.taskID')=${taskID}`),
          ),
        ).toEqual({ ...receipt, terminal: "failed" })
      })
      const task = await EngineService.createTask(
        {
          requestID: uuid(),
          title: "Direct exhaustion",
          request: "Verify report",
          model: "local-rsi/report",
          promptProfile: "base",
          productPillar: "code",
        },
        { actor: "user" },
      )
      expect(Database.use((db) => taskWorkInTransaction(db, task))).toBe("settled")
    },
  })
})

test("K4 shutdown while a committed publication unwinds preserves its pending approval", async () => {
  await reset()
  await Repo.ensureInitialized(globalScope)
  const { op } = Store.enqueue("evolve", { ...command(globalScope), mode: "evolve" })
  const ready = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const job = Store.launch(op, async (ctx) => {
    Database.immediateTransaction((db) =>
      Store.finish(db, ctx.op, "staged", "approval_required", { event: "stage", commit: "candidate" }),
    )
    ready.resolve()
    await finish.promise
  })
  await ready.promise
  const drain = Daemon.stop()
  await Promise.resolve()
  finish.resolve()
  await Promise.all([job, drain])
  expect(Store.get(op.id)).toMatchObject({ state: "staged", reasonCode: "approval_required" })
})
