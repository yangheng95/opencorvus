import { describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import type { Tool } from "ai"
import { Hono } from "hono"
import { generateSpecs } from "hono-openapi"
import { z } from "zod"
import { tmpdir } from "./fixture/fixture"
import { Instance } from "@/project/instance"
import { Database, eq } from "@/storage/db"
import { Identifier } from "@/id/id"
import { Bus } from "@/bus"
import { serverErrorResponse } from "@/server/error-handler"

// Phase 2 — RSI, Fact-Check, Architect, Intent-Analysis, Requirements, Decision-Log, Research, Visual-QA, Acceptance, Export
import { canonicalAllowedModules, evolutionLimits, updatePolicy } from "@/rsi/operator-policy"
import { RsiAuditLogTable, RsiGenomePointerTable } from "@/rsi/rsi.sql"
import { GenomeRepository } from "@/rsi/genome-repo"
import { RsiAuditLog } from "@/rsi/audit-log"
import {
  DeploymentRefSchema,
  RsiPolicyUpdateRequestSchema,
  RsiRevertRequestSchema,
  RsiRollbackRequestSchema,
} from "@/rsi/types"
import { createRsiRoutes } from "@/server/routes/rsi"
import { ExportRoutes } from "@/server/routes/export"
import {
  FactCheckItemSchema,
  validateFactCheckReviewSemantics,
  validateFactCheckReviewTargetMatch,
} from "@/fact-check/schema"
import { recordFactCheckReview } from "@/fact-check/persist"
import { ArchitectContractGraphSchema, ArchitectContractRefSchema } from "@/architect/contract-graph"
import { GoalContractFieldsSchema, GoalContractUpdateSchema } from "@/architect/goal-contract"
import { createArchitectOutputTools } from "@/architect/output-tools"
import { ContractAuditScorerSchema, LlmJudgeScorerSchema } from "@/acceptance/types"
import { validateVisualFeedbackVerification } from "@/acceptance/visual-feedback-verification"
import { IntentAnalysisArtifactPayloadSchema } from "@/intent-analysis/artifact"
import { createIntentOutputTools } from "@/intent-analysis/output-tools"
import { RequirementsDecisionSchema } from "@/requirements/types"
import { createDecisionLog } from "@/decision-log"
import {
  ResearchBriefSchema,
  researchSourceDigest,
  validateResearchBriefIntegrity,
  type ResearchEvidenceRef,
} from "@/research/schema"
import {
  VisualQaProblemDomRegionInputSchema,
  type VisualReview,
} from "@/visual-qa/schema"
import {
  visualQaReferenceParityBlockerIssues,
  visualReviewConsistencyFindings,
} from "@/visual-qa/acceptance-semantics"
import { createVisualQaOutputTools } from "@/visual-qa/output-tools"
import { ProjectRuntimePaths } from "@/project/runtime-paths"

// Phase 3 — Usage, Trace, Installation, Timeline, PTY, Patch, Format, Skill, Routes, Title
import { UsageStats } from "@/usage"
import { readSessionStats } from "@/usage/session-stats"
import { ProviderUsageEventTable } from "@/usage/usage.sql"
import { SessionTable } from "@/session/session.sql"
import { AgentTrace } from "@/trace"
import { Installation } from "@/installation"
import {
  compareTimelineOrderKeys,
  requireTimelineEntityOrderKey,
  requireTimelineOrderKeyDomain,
  timelineOrderKey,
  timelineOrderKeyDomain,
} from "@/timeline/order"
import { Pty } from "@/pty"
import { PtyRoutes } from "@/server/routes/pty"
import { TerminalProfile } from "@/system-terminal/profile"
import { Patch } from "@/patch"
import { Format } from "@/format"
import { Skill } from "@/skill/skill"
import { SkillManager } from "@/skill/manager"
import { RightSidebarConversationRoutes } from "@/server/routes/right-sidebar-conversation"
import { deriveFileTitle, deriveTitle } from "@/title/derive"
import { Project } from "@/project/project"
import { Session } from "@/session"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { persistEstablishedTask } from "./fixture/engine-task"

async function executeOutputTool(tool: Tool | undefined, input: unknown, toolCallId: string) {
  if (!tool?.execute || !(tool.inputSchema instanceof z.ZodType)) {
    throw new Error(`Expected an executable tool with a Zod schema for ${toolCallId}`)
  }
  const receipt = await tool.execute(tool.inputSchema.parse(input), { toolCallId, messages: [], context: {} })
  if (typeof receipt !== "string") throw new Error(`Expected a text receipt for ${toolCallId}`)
  return receipt
}

function issuePaths(schema: z.ZodType, input: unknown) {
  return schema.safeParse(input).error?.issues.map((issue) => issue.path.join(".")).sort()
}

const testPackageRevision = {
  scope: "built_in" as const,
  projectID: null,
  namespace: "builtin",
  id: "research-studio",
  version: "2026.08.13.1",
  packageDigest: "f".repeat(64),
}

const validEngineArtifactLocator = (id: string) => ({
  source: "engine_artifact" as const,
  artifact_id: id,
  catalog_revision: 1,
  expected_sha256: "a".repeat(64),
})

const validAcceptanceSpec = {
  id: "acc_round14_1",
  title: "Primary dashboard layout check",
  severity: "essential" as const,
  scorers: [
    {
      type: "heuristic" as const,
      name: "shell_ok",
      spec: {
        kind: "shell" as const,
        cmd: "echo ok",
      },
      expect: {
        exit_code: 0,
      },
    },
  ],
}

describe("Round 14 (18321-18325) Astra real-machine remediation contracts", () => {
  test("BE-01: canonicalAllowedModules orders in catalog sequence and updatePolicy treats reordered duplicates as idempotent noop", async () => {
    expect(canonicalAllowedModules(["skill", "prompt", "skill"])).toEqual(["prompt", "skill"])

    const dir = await mkdtemp(path.join(os.tmpdir(), "r14-be01-"))
    try {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const projectID = Instance.project.id
          const scopeKey = `project:${projectID}`
          await GenomeRepository.ensureInitialized({ scope: "project", projectID })
          const initial = GenomeRepository.getDeploymentSync("project", projectID)!.deployment
          const first = Database.transaction((db) =>
            updatePolicy(db, {
              scope: "project",
              projectID,
              expected: initial,
              idempotencyKey: "be01-initial-policy",
              allowedModules: ["skill", "prompt", "skill"],
            }),
          )
          expect(first.after.allowedModules).toEqual(["prompt", "skill"])
          expect(first.after.revision).toBe(first.before.revision + 1)

          const afterFirst = GenomeRepository.getDeploymentSync("project", projectID)!.deployment
          const second = Database.transaction((db) =>
            updatePolicy(db, {
              scope: "project",
              projectID,
              expected: afterFirst,
              idempotencyKey: "be01-reordered-policy",
              allowedModules: ["prompt", "skill", "prompt"],
            }),
          )
          expect(second.after.revision).toBe(second.before.revision)

          const row = Database.use((db) =>
            db.select().from(RsiGenomePointerTable).where(eq(RsiGenomePointerTable.scope_key, scopeKey)).get(),
          )
          expect((row?.policy as { allowedModules?: string[] }).allowedModules).toEqual(["prompt", "skill"])
        },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("BE-02: GenomeRepository pointer projection exposes persisted operatorPolicy controls via RSI overview", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "r14-be02-"))
    try {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const projectID = Instance.project.id
          await GenomeRepository.ensureInitialized({ scope: "project", projectID })
          const initial = GenomeRepository.getDeploymentSync("project", projectID)!.deployment
          Database.transaction((db) =>
            updatePolicy(db, {
              scope: "project",
              projectID,
              expected: initial,
              idempotencyKey: "be02-overview-policy",
              allowedModules: ["prompt", "skill"],
              minEvidence: 25,
              operationLimitUsd: 1.5,
              planLimitUsd: 4.25,
            }),
          )
          const app = new Hono().route("/rsi", createRsiRoutes("global")).onError(serverErrorResponse)
          const res = await app.request(`/rsi/overview?scope=project&projectID=${encodeURIComponent(projectID)}`)
          expect(res.status).toBe(200)
          const body = (await res.json()) as {
            project?: { operatorPolicy?: Record<string, unknown> }
          }
          expect(body.project?.operatorPolicy).toEqual({
            allowedModules: ["prompt", "skill"],
            minEvidence: 25,
            operationLimitUsd: 1.5,
            planLimitUsd: 4.25,
            gatewayDailyLimitUsd: null,
          })
          expect(evolutionLimits.allowedModules.includes("prompt")).toBe(true)
        },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("BE-03 & BE-04: RSI mutation contracts reject blank opaque refs and RSI read routes enforce strict queries and HttpQueryBoolean", async () => {
    const blankDeployment = DeploymentRefSchema.safeParse({
      scopeKey: "   ",
      activationID: "   ",
      commitSha: "   ",
      revision: 1,
    })
    expect(blankDeployment.success).toBe(false)
    if (!blankDeployment.success) {
      const fields = blankDeployment.error.issues.map((i) => i.path.join(".")).sort()
      expect(fields).toEqual(["activationID", "commitSha", "scopeKey"])
    }

    const validDeployment = {
      scopeKey: "global",
      activationID: "act_1",
      commitSha: "sha_1",
      revision: 1,
    }
    const policy = {
      scope: "project",
      projectID: "prj_be03",
      expected: { ...validDeployment, scopeKey: "project:prj_be03" },
      idempotencyKey: "be03-update",
      minEvidence: 25,
    } satisfies z.infer<typeof RsiPolicyUpdateRequestSchema>
    expect(RsiPolicyUpdateRequestSchema.parse(policy)).toEqual(policy)
    expect(issuePaths(RsiPolicyUpdateRequestSchema, { ...policy, projectID: "   " })).toEqual(["projectID"])

    const mutation = { scope: "global", projectID: null, expected: validDeployment, reason: "Restore deployment" }
    const rollback = { ...mutation, idempotencyKey: "be03-rollback", targetActivationID: "  " }
    const revert = { ...mutation, idempotencyKey: "be03-revert", revertedActivationID: "\t" }
    expect(issuePaths(RsiRollbackRequestSchema, rollback)).toEqual(["targetActivationID"])
    expect(issuePaths(RsiRevertRequestSchema, revert)).toEqual(["revertedActivationID"])

    const app = new Hono().route("/rsi", createRsiRoutes("global")).onError(serverErrorResponse)
    const unknownOverview = await app.request("/rsi/overview?scope=global&bogus=1")
    expect(unknownOverview.status).toBe(400)
    const unknownGenerations = await app.request("/rsi/generations?scope=global&extra=2")
    expect(unknownGenerations.status).toBe(400)
    const unknownSkills = await app.request("/rsi/skills?scope=global&unknown=3")
    expect(unknownSkills.status).toBe(400)
    const unknownConversations = await app.request("/rsi/conversations?scope=global&extra=4")
    expect(unknownConversations.status).toBe(400)
    const badRecover = await app.request("/rsi/events?scope=global&recover=maybe")
    expect(badRecover.status).toBe(400)
    const blankOpParam = await app.request("/rsi/operations/%20%20")
    expect(blankOpParam.status).toBe(400)
  })

  test("BE-05 & BE-06: FactCheckItem enforces non-whitespace lengths, case-preserving identity, and review target-scope parity", () => {
    const paddedShort = FactCheckItemSchema.safeParse({
      claim: "   short claim   ".padEnd(25, " "),
      confidence: "high",
      category: "api",
      source: "   ",
    })
    expect(paddedShort.success).toBe(false)
    if (!paddedShort.success) {
      expect(paddedShort.error.issues.map((i) => i.path[0]).sort()).toEqual(["claim", "source"])
    }

    const valid = FactCheckItemSchema.parse({
      claim: "POST /v1/orders returns HTTP 201 with an order_id field.",
      confidence: "medium",
      category: "api",
      source: "src/routes/orders.ts:42",
    })
    expect(valid.source).toBe("src/routes/orders.ts:42")

    const matchingScope = {
      target_session_id: "ses_target_1",
      target_agent: "coder",
      target_message_id: "msg_target_1",
      target_message_content_hash: "hash_expected_1",
      items_total: 2,
      items_inspected: 2,
    }
    const evidence = [{ kind: "code" as const, pointer: "src/routes/orders.ts:1", excerpt: "GET /API/V1" }]
    expect(
      validateFactCheckReviewSemantics({
        scope: matchingScope,
        verified: [
          { claim: "GET /API/V1 returns 200", evidence },
          { claim: "get /api/v1 returns 200", evidence },
        ],
        corrected: [],
        unresolved: [],
        overall_verdict: "clean",
      }),
    ).toBeUndefined()
    expect(
      validateFactCheckReviewSemantics({
        scope: matchingScope,
        verified: [
          { claim: "GET   /API/V1 returns 200", evidence },
          { claim: "  GET /API/V1 returns 200  ", evidence },
        ],
        corrected: [],
        unresolved: [],
        overall_verdict: "clean",
      }),
    ).toContain("duplicate claim")

    const target = {
      target_session_id: "ses_target_1",
      target_agent: "coder",
      target_message_id: "msg_target_1",
      target_message_content_hash: "hash_expected_1",
    }
    expect(validateFactCheckReviewTargetMatch(target, matchingScope)).toBeUndefined()

    const mismatch = validateFactCheckReviewTargetMatch(target, {
      ...matchingScope,
      target_message_content_hash: "hash_other_2",
    })
    expect(mismatch).toContain("target_message_content_hash")

    expect(() =>
      recordFactCheckReview({
        taskID: "tsk_be05",
        targetSessionID: "ses_target_1",
        targetAgent: "coder",
        targetMessageID: "msg_target_1",
        targetMessageContentHash: "hash_expected_1",
        invokedByOrchestratorSessionID: "ses_orch_1",
        factCheckSessionID: "ses_fc_1",
        observedArtifactLocators: [],
        sourceArtifactLocators: [],
        review: {
          scope: { ...matchingScope, items_total: 0, items_inspected: 0, target_agent: "architect" },
          verified: [],
          corrected: [],
          unresolved: [],
          overall_verdict: "clean",
        },
      }),
    ).toThrow(/FactCheckReview failed target validation/)
  })

  test("BE-07, BE-08 & BE-18: Contract graph shares trimmed IDs, enforces route/component discriminants, and rejects duplicate rubric scores", () => {
    const dupTrimmed = ArchitectContractGraphSchema.safeParse({
      contracts: [
        {
          id: "  ctr_orders  ",
          kind: "route",
          name: "OrdersRoute",
          producer_goal_id: "g1",
          summary: "Orders API route",
          route: { method: "GET", path: "/orders" },
        },
        {
          id: "ctr_orders",
          kind: "route",
          name: "OrdersRouteDup",
          producer_goal_id: "g1",
          summary: "Duplicate after trim",
          route: { method: "POST", path: "/orders" },
        },
      ],
    })
    expect(dupTrimmed.success).toBe(false)
    if (!dupTrimmed.success) {
      expect(dupTrimmed.error.issues[0]?.path).toEqual(["contracts", 1, "id"])
    }

    const parsedScorer = ContractAuditScorerSchema.parse({
      type: "contract_audit",
      name: "orders_contract_audit",
      spec: { kind: "contract_graph", contract_ids: ["  ctr_orders  "] },
      expect: { status: "passed" },
    })
    expect(parsedScorer.spec.contract_ids).toEqual(["ctr_orders"])
    expect(
      ContractAuditScorerSchema.safeParse({
        type: "contract_audit",
        name: "blank_audit",
        spec: { kind: "contract_graph", contract_ids: ["   "] },
        expect: { status: "passed" },
      }).success,
    ).toBe(false)

    const mismatchedRoute = ArchitectContractRefSchema.safeParse({
      id: "ctr_comp_bad",
      kind: "component",
      name: "Header",
      producer_goal_id: "g1",
      summary: "Header component",
      route: { method: "GET", path: "/bad" },
    })
    expect(mismatchedRoute.success).toBe(false)
    if (!mismatchedRoute.success) {
      expect(mismatchedRoute.error.issues[0]?.path).toEqual(["route"])
    }

    const mismatchedComp = ArchitectContractRefSchema.safeParse({
      id: "ctr_route_bad",
      kind: "route",
      name: "Health",
      producer_goal_id: "g1",
      summary: "Health route",
      component: { props: "title" },
    })
    expect(mismatchedComp.success).toBe(false)
    if (!mismatchedComp.success) {
      expect(mismatchedComp.error.issues[0]?.path).toEqual(["component"])
    }

    const dupRubric = LlmJudgeScorerSchema.safeParse({
      type: "llm_judge",
      name: "quality_judge",
      criteria: "Evaluate quality.",
      rubric: [
        { score: 1, label: "weak", anchor: "Weak output", passes: false },
        { score: 1, label: "dup", anchor: "Duplicate score", passes: true },
      ],
    })
    expect(dupRubric.success).toBe(false)
    if (!dupRubric.success) {
      expect(dupRubric.error.issues[0]?.path).toEqual(["rubric", 1, "score"])
    }
  })

  test("BE-09 & BE-10: Goal contracts enforce non-blank fields and Architect output receipts preserve valid UTF-16 surrogate pairs", async () => {
    const blankGoal = GoalContractFieldsSchema.safeParse({
      id: "   ",
      title: "   ",
      objective: "   short objective   ".padEnd(60, " "),
      acceptance_specs: [validAcceptanceSpec],
      owned_paths: ["   "],
    })
    expect(blankGoal.success).toBe(false)
    if (!blankGoal.success) {
      expect(blankGoal.error.issues.map((i) => i.path.join(".")).sort()).toEqual([
        "id",
        "objective",
        "owned_paths.0",
        "title",
      ])
    }

    const blankUpdate = GoalContractUpdateSchema.safeParse({
      title: "   ",
      objective: "   too short   ".padEnd(55, " "),
      owned_paths: ["  "],
    })
    expect(blankUpdate.success).toBe(false)
    if (!blankUpdate.success) {
      expect(blankUpdate.error.issues.map((i) => i.path.join(".")).sort()).toEqual([
        "objective",
        "owned_paths.0",
        "title",
      ])
    }

    const dir = await mkdtemp(path.join(os.tmpdir(), "r14-be09-"))
    try {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const architect = createArchitectOutputTools({ workDir: dir })
          const cmdWithSurrogates = `${"a".repeat(44)}🚀🚀🚀🚀`
          const receipt = await executeOutputTool(
            architect.materializeExact("manage_goal"),
            {
              action: "register_goal",
              id: "goal_utf16",
              title: "Surrogate safety goal",
              objective:
                "Verify that Architect tool receipt previews truncate UTF-16 surrogate pairs without emitting lone surrogates.",
              acceptance_specs: [
                {
                  id: "acc_utf16",
                  title: "Command preview stays valid UTF-16",
                  severity: "essential",
                  source: { kind: "requirement", id: "REQ-1" },
                  scorers: [
                    {
                      type: "heuristic",
                      name: "utf16_shell",
                      spec: { kind: "shell", cmd: cmdWithSurrogates },
                      expect: { exit_code: 0 },
                    },
                  ],
                },
              ],
              owned_paths: ["src/app.ts"],
              priority: "blocking",
              kind: "feature",
            },
            "tc_be09",
          )
          expect(receipt).toContain("heuristic:shell:" + "a".repeat(44) + "...")
          expect(receipt.isWellFormed()).toBe(true)
        },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("BE-11 & BE-12: Intent analysis, RequirementsDecision, and DecisionLog reject whitespace-only authored values", async () => {
    const clarification = {
      header: "Format",
      question: "Which format should the report use?",
      why_needed: "The format determines the exporter.",
      priority: "blocker" as const,
      multiple: false,
      custom: true,
      options: [{ value: "csv", label: "CSV", description: "Export rows for a spreadsheet." }],
    }
    const payload = {
      schema_version: 1,
      observed_artifact_locators: [],
      source_artifact_locators: [],
      producer: { session_id: "ses_be11", final_message_id: "msg_be11" },
      judgment: {
        intent_class: "feature",
        complexity: "small",
        confidence: 0.9,
        summary: "Export the report",
        fact_check_items: [],
      },
      slots: [{ key: "action_verb", value: "export", confidence: 0.8 }],
      missing_info: ["format"],
      clarifications: [clarification],
      clarification_outcome: {
        status: "answered",
        answers: [{ header: "Format", answers: ["csv"] }],
        clarified_user_request: "Export the report as CSV",
      },
    } satisfies z.infer<typeof IntentAnalysisArtifactPayloadSchema>
    expect(IntentAnalysisArtifactPayloadSchema.parse(payload)).toEqual(payload)
    expect(
      issuePaths(IntentAnalysisArtifactPayloadSchema, {
        ...payload,
        judgment: { ...payload.judgment, intent_class: " ", complexity: " " },
      }),
    ).toEqual(["judgment.complexity", "judgment.intent_class"])
    expect(
      issuePaths(IntentAnalysisArtifactPayloadSchema, {
        ...payload,
        producer: { session_id: "   ", final_message_id: "   " },
        judgment: { ...payload.judgment, summary: "   " },
        slots: [{ key: "   ", value: "   ", confidence: 0.8 }],
        missing_info: ["   "],
        clarifications: [
          {
            ...clarification,
            header: "   ",
            question: "   ",
            why_needed: "   ",
            options: [{ value: "  ", label: "  ", description: "  " }],
          },
        ],
        clarification_outcome: { ...payload.clarification_outcome, clarified_user_request: "   " },
      }),
    ).toEqual([
      "clarification_outcome.clarified_user_request",
      "clarifications.0.header",
      "clarifications.0.options.0.description",
      "clarifications.0.options.0.label",
      "clarifications.0.options.0.value",
      "clarifications.0.question",
      "clarifications.0.why_needed",
      "judgment.summary",
      "missing_info.0",
      "producer.final_message_id",
      "producer.session_id",
      "slots.0.key",
      "slots.0.value",
    ])

    const intent = createIntentOutputTools()
    const slotSchema = intent.materializeExact("extract_slot")?.inputSchema
    const missingSchema = intent.materializeExact("flag_missing_info")?.inputSchema
    if (!(slotSchema instanceof z.ZodType) || !(missingSchema instanceof z.ZodType)) {
      throw new Error("Expected Zod input schemas for intent tools")
    }
    expect(slotSchema.parse(payload.slots[0])).toEqual(payload.slots[0])
    expect(missingSchema.parse({ key: "format" })).toEqual({ key: "format" })
    expect(issuePaths(slotSchema, { key: "  ", value: "ok", confidence: 0.9 })).toEqual(["key"])
    expect(issuePaths(missingSchema, { key: "  " })).toEqual(["key"])

    const decision = { key: "runtime", value: "bun", reason: "Repo uses Bun workspace" }
    expect(RequirementsDecisionSchema.parse(decision)).toEqual(decision)
    expect(issuePaths(RequirementsDecisionSchema, { ...decision, reason: "   " })).toEqual(["reason"])

    await using tmp = await tmpdir({ git: true })
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const taskID = Identifier.ascending("task")
        const now = Date.now()
        const root = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "BE-12" })
        persistEstablishedTask({
          taskID,
          rootSession: root,
          now,
          title: "BE-12",
          request: "Round 14 BE-12 decision log contract test",
          productPillar: "work",
          source: "test",
          priority: "normal",
          metadata: {},
          projectID: Instance.project.id,
          packageRevision: testPackageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: Instance.directory,
            packageRevisionSHA256: testPackageRevision.packageDigest,
            timeCreated: now,
          }),
        })
        const log = createDecisionLog(taskID)
        expect(() => log.append({ phase: "requirements", key: "  ", value: "v", reason: "r" })).toThrow(/non-blank key/)
        expect(() => log.append({ phase: "requirements", key: "k", value: "  ", reason: "r" })).toThrow(/non-blank value/)
        expect(() => log.append({ phase: "requirements", key: "k", value: "v", reason: "  " })).toThrow(/non-blank reason/)
        expect(() =>
          log.append({ phase: "requirements", key: "k", value: "v", reason: "r", occurrenceKey: "   " }),
        ).toThrow(/occurrenceKey must be non-blank/)

        const first = log.append({
          phase: "requirements",
          key: "runtime",
          value: "bun",
          reason: "Repo uses Bun workspace",
          occurrenceKey: "occ_be12_1",
        })
        const replay = log.append({
          phase: "requirements",
          key: "runtime",
          value: "bun",
          reason: "Repo uses Bun workspace",
          occurrenceKey: "occ_be12_1",
        })
        expect(replay.id).toBe(first.id)
      },
    })
  })

  test("BE-13 & BE-14: researchSourceDigest is invariant across canonical Unicode orderings and bundle paths allow double-dot filenames while blocking traversal", () => {
    const base: Omit<ResearchEvidenceRef, "id"> = {
      kind: "code",
      pointer: "src/index.ts:1",
      title: "Entry",
      retrieved_at: "2026-12-27T00:00:00Z",
      reliability: "primary",
      excerpt: "export const ok = true",
      bundle_ref: "research-bundle.md#ev",
      volatile: false,
    }
    const evNfc: ResearchEvidenceRef = { ...base, id: "ev-\u00e9" }
    const evNfd: ResearchEvidenceRef = { ...base, id: "ev-e\u0301" }
    expect(researchSourceDigest([evNfc, evNfd])).toBe(researchSourceDigest([evNfd, evNfc]))

    const root = ProjectRuntimePaths.relativeRuntimeRoot()
    const makeBrief = (fullPath: string) => {
      const evidence = [evNfc]
      return ResearchBriefSchema.parse({
        metadata: {
          research_session_id: "ses_res_1",
          created_for_message_id: "msg_res_1",
          request_hash: "a".repeat(64),
          source_digest: researchSourceDigest(evidence),
          created_at: "2026-12-27T00:00:00Z",
        },
        scope: {
          user_goal: "Verify research brief bundle path validation",
          deliverable_type: "spec",
          audience: "engineers",
        },
        bundle: {
          full_markdown_path: fullPath,
          evidence_json_path: `${root}/tasks/t1/research/deep/evidence..v2.json`,
          citation_map_path: `${root}/tasks/t1/research/deep/citation..v2.json`,
        },
        summary: "Summary",
        evidence_index: evidence,
        facts: [{ id: "F1", statement: "Entry exists", evidence_ids: [evNfc.id] }],
        inferences: [],
        problem_statements: [],
        user_needs: [],
        constraints: [],
        document_outline: [],
        open_questions: [],
      })
    }

    expect(
      validateResearchBriefIntegrity(makeBrief(`${root}/tasks/t1/research/deep/report..v2.md`)),
    ).toBeUndefined()
    expect(
      validateResearchBriefIntegrity(makeBrief(`${root}/tasks/t1/research/deep/../escape.md`)),
    ).toContain("outside the task research runtime boundary")
    expect(
      validateResearchBriefIntegrity(makeBrief(`${root}/tasks/t1/research/deep/./report.md`)),
    ).toContain("outside the task research runtime boundary")
  })

  test("BE-15, BE-16 & BE-17: Visual QA DOM input schema, unconditional parity blocker checks, and non-duplicated check-item findings", async () => {
    const missingBbox = VisualQaProblemDomRegionInputSchema.safeParse({
      id: "dom_1",
      check_ids: ["chk_1"],
      blocker_ids: ["blk_1"],
      region: "header",
      locator: "header.main",
      outer_html_excerpt: "<header class='main'></header>",
      evidence_refs: [],
      notes: "Overlap",
    })
    expect(missingBbox.success).toBe(false)
    if (!missingBbox.success) {
      expect(missingBbox.error.issues.map((i) => i.path[0]).sort()).toEqual(["bbox", "evidence_refs"])
    }

    const shotLocator = validEngineArtifactLocator("art_shot_1")
    const region = VisualQaProblemDomRegionInputSchema.parse({
      id: "dom_1",
      check_ids: ["chk_1"],
      blocker_ids: ["blk_1"],
      region: "header",
      locator: "header.main",
      outer_html_excerpt: "<header class='main'></header>",
      bbox: { x: 0, y: 0, width: 100, height: 40 },
      evidence_refs: [shotLocator],
      notes: "Overlap",
    })
    expect(region.evidence_refs).toEqual([shotLocator])
    const withHostAnnotated = VisualQaProblemDomRegionInputSchema.safeParse({
      ...region,
      annotated_evidence_refs: [validEngineArtifactLocator("art_shot_2")],
    })
    expect(withHostAnnotated.error?.issues).toEqual([
      expect.objectContaining({ code: "unrecognized_keys", path: [], keys: ["annotated_evidence_refs"] }),
    ])

    const baseReport: VisualReview = {
      accepted: true,
      summary: "Accepted with contradiction",
      evidence: [
        {
          check_ids: ["chk_1"],
          type: "screenshot",
          ref: shotLocator,
          note: "Desktop screenshot",
        },
      ],
      coverage: [
        {
          check_ids: ["chk_1"],
          region: "hero",
          viewports: [{ width: 1280, height: 720 }],
          states: ["default"],
          source_refs: [],
          evidence_refs: [shotLocator],
          notes: "Checked hero",
        },
      ],
      check_items: [
        {
          id: "chk_1",
          category: "component-truth",
          question: "Hero aligns cleanly?",
          region: "hero",
          status: "failed",
          expected: "Aligned",
          observed: "Shifted",
          viewports: [{ width: 1280, height: 720 }],
          states: ["default"],
          source_refs: [],
          evidence_refs: [shotLocator],
          required_correction: "Align hero container",
        },
      ],
      findings: [],
      production_blockers: [],
      unresolved_code_module_problems: [],
      problem_dom_regions: [],
      reference_parity: {
        required: false,
        required_regions: [],
        reference_comparison_evidence_refs: [],
        missing_regions: [],
        blocker_ids: ["blk_unknown"],
      },
      open_questions: [],
      fact_check_items: [],
    }

    const parityIssues = visualQaReferenceParityBlockerIssues(baseReport)
    expect(parityIssues.length).toBe(2)
    expect(parityIssues[0]).toContain("accepted=true was recorded with reference_parity.blocker_ids")
    expect(parityIssues[1]).toContain("unknown production blockers: blk_unknown")

    const verified = await validateVisualFeedbackVerification({
      artifact: {
        id: "art_vr_be16",
        taskID: "tsk_round14_18321",
        timeCreated: Date.now(),
        payload: {
          goal_ids: [],
          evidence_artifact_locators: [shotLocator],
          session_id: "ses_vqa_1",
          final_message_id: "msg_vqa_1",
          observed_artifact_locators: [],
          source_artifact_locators: [],
          completeness_findings: [],
          judgment_tool: {
            message_id: "msg_vqa_1",
            part_id: "prt_vqa_1",
            call_id: "call_vqa_1",
          },
          review: baseReport,
        },
      },
      projectRoot: process.cwd(),
      expectedTaskID: "tsk_round14_18321",
      reader: {
        engineArtifactByLocator: () => {
          throw new Error("not needed")
        },
        sessionMessages: async () => [
          {
            info: { id: "msg_vqa_1" },
            parts: [
              {
                id: "prt_vqa_1",
                type: "tool",
                tool: "update_visual_qa_judgment",
                callID: "call_vqa_1",
                state: {
                  status: "completed",
                  input: { accepted: true, summary: "Accepted with contradiction" },
                },
              },
            ],
          },
        ],
        browserPreviewEvidence: async () => {
          throw new Error("not needed")
        },
      },
    })
    expect(verified.passing).toBe(false)
    expect(
      verified.issues.some(
        (issue) =>
          issue.code === "contract_failed" &&
          issue.detail.includes("unknown production blockers: blk_unknown"),
      ),
    ).toBe(true)

    expect(visualReviewConsistencyFindings(baseReport)).toEqual([])

    const vqa = createVisualQaOutputTools({
      taskID: "tsk_round14_18321",
      referenceParityRequired: false,
      requiredReferenceRegions: [],
    })
    const collector = vqa.getCollector()
    collector.evidence.push(...baseReport.evidence)
    collector.check_items.push(...baseReport.check_items)
    collector.coverage.push(...baseReport.coverage)
    const judgmentReceipt = await executeOutputTool(
      vqa.materializeExact("update_visual_qa_judgment"),
      { accepted: true, summary: "Attempted accept" },
      "tc_judg",
    )
    const failedMentions = judgmentReceipt.match(/failed\/inconclusive check_items/g) ?? []
    expect(failedMentions.length).toBe(1)
    const snap = await vqa.snapshotReview()
    expect(snap.completenessFindings.filter((item) => item.includes("failed/inconclusive")).length).toBe(1)
  })

  test("BE-19 & BE-20: RsiAuditLog preserves non-finite diagnostics and ExportRoutes publishes typed session/messages OpenAPI schema", async () => {
    await GenomeRepository.ensureInitialized({ scope: "global" })
    const opID = GenomeRepository.getDeploymentSync("global")!.deployment.activationID
    const { auditID } = Database.transaction((db) =>
      RsiAuditLog.recordInTransaction(
        db,
        {
          scope: "global",
          action: "evolution_cycle",
          actor: "user",
          status: "ok",
          title: "BE-19 non-finite audit test",
          summary: "Verify non-finite encoding",
          details: {
            nanVal: Number.NaN,
            posInf: Number.POSITIVE_INFINITY,
            negInf: Number.NEGATIVE_INFINITY,
            finite: 42.5,
          },
        },
        opID,
        "audit",
      ),
    )
    const saved = Database.use((db) =>
      db.select().from(RsiAuditLogTable).where(eq(RsiAuditLogTable.id, auditID)).get(),
    )
    expect(saved?.details).toEqual({
      nanVal: "[non-finite:NaN]",
      posInf: "[non-finite:Infinity]",
      negInf: "[non-finite:-Infinity]",
      finite: 42.5,
    })

    const exportApp = new Hono().route("/export", ExportRoutes())
    const spec = await generateSpecs(exportApp, { documentation: { info: { title: "t", version: "1" } } })
    const response = spec.paths["/export/session/{sessionID}"]?.get?.responses?.["200"]
    const respSchema = response && "content" in response ? response.content?.["application/json"]?.schema : undefined
    expect(respSchema).toBeDefined()
    const exportDef =
      (spec.components?.schemas?.ExportSessionResponse as { properties?: Record<string, unknown> } | undefined) ??
      (respSchema as { properties?: Record<string, unknown> })
    expect(Object.keys(exportDef.properties ?? {}).sort()).toEqual(["messages", "session"])
  })

  test("BF-01, BF-02 & BF-03: UsageStats computes exact multi-row decimals, raises typed AggregationRangeError on overflow, and normalizes session-stats rows", async () => {
    const mkRow = (costUSD: number, total: number, input = total) => ({
      id: Identifier.ascending("provider_usage"),
      occurredAt: 1_700_000_000_000,
      providerID: "openai",
      modelID: "gpt-5",
      purpose: "session" as const,
      tokens: { input, output: 0, reasoning: 0, cache: { read: 0, write: 0 }, total },
      costUSD,
      billing: { status: "priced" as const },
    })

    const precise = UsageStats.summarize([mkRow(0.1, 100), mkRow(0.2, 200)])
    expect(precise.summary.costUSD).toBe(0.3)
    expect(precise.summary.tokens.total).toBe(300)

    const thousandSmall = UsageStats.summarize(Array.from({ length: 1000 }, () => mkRow(0.000001, 1)))
    expect(thousandSmall.summary.costUSD).toBe(0.001)
    expect(thousandSmall.summary.tokens.total).toBe(1000)

    let tokenOverflowErr: unknown
    try {
      UsageStats.summarize([mkRow(0, Number.MAX_SAFE_INTEGER), mkRow(0, 1)])
    } catch (error) {
      tokenOverflowErr = error
    }
    expect(UsageStats.AggregationRangeError.isInstance(tokenOverflowErr)).toBe(true)

    let costOverflowErr: unknown
    try {
      UsageStats.summarize([mkRow(Number.MAX_VALUE, 1), mkRow(Number.MAX_VALUE, 1)])
    } catch (error) {
      costOverflowErr = error
    }
    expect(UsageStats.AggregationRangeError.isInstance(costOverflowErr)).toBe(true)

    const dir = await mkdtemp(path.join(os.tmpdir(), "r14-bf03-"))
    try {
      const { project } = await Project.fromDirectory(dir)
      const projectID = project.id
      const sessionID = Identifier.ascending("session")
      const now = Date.now()
      Database.transaction((db) => {
        db.insert(SessionTable)
          .values({
            id: sessionID,
            project_id: projectID,
            kind: "assistant",
            slug: `bf03-${sessionID}`,
            directory: dir,
            title: "BF-03 median session",
            version: "1",
            time_created: now - 1000,
            time_updated: now,
          })
          .run()
        db.insert(ProviderUsageEventTable)
          .values([
            {
              id: Identifier.ascending("provider_usage"),
              occurred_at: now - 500,
              provider_id: "openai",
              model_id: "gpt-5",
              purpose: "session",
              input_tokens: -10,
              output_tokens: 0,
              reasoning_tokens: 0,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              total_tokens: -50,
              cost_usd: 0,
              billing_status: "priced",
              session_id: sessionID,
            },
            {
              id: Identifier.ascending("provider_usage"),
              occurred_at: now - 400,
              provider_id: "openai",
              model_id: "gpt-5",
              purpose: "session",
              input_tokens: 100,
              output_tokens: 0,
              reasoning_tokens: 0,
              cache_read_tokens: 0,
              cache_write_tokens: 0,
              total_tokens: 100.9,
              cost_usd: 0.05,
              billing_status: "priced",
              session_id: sessionID,
            },
          ])
          .run()
      })
      const stats = readSessionStats({ projectID, now })
      expect(stats.summary.tokens.total).toBe(100)
      expect(stats.medianTokensPerSession).toBe(100)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("BF-04: AgentTrace tail reader preserves exact newline-aligned first event and skips only true mid-line prefix", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "r14-bf04-"))
    const prevTraceDir = process.env.OPENCORVUS_AGENT_TRACE_DIR
    try {
      process.env.OPENCORVUS_AGENT_TRACE_DIR = dir
      const taskID = `tsk_bf04_${crypto.randomUUID().slice(0, 8)}`
      const tracePath = ProjectRuntimePaths.taskAbsoluteFromRuntimeRoot(dir, taskID, "trace.jsonl")
      await mkdir(path.dirname(tracePath), { recursive: true })

      const TAIL_BYTES = 2 * 1024 * 1024
      const event1 = JSON.stringify({
        ts: 1,
        kind: "agent_turn",
        domain: "test",
        taskID,
        agentName: "coder",
        payload: { marker: "before-tail-window", pad: "p".repeat(1024) },
      })
      const event2 = JSON.stringify({
        ts: 2,
        kind: "agent_turn",
        domain: "test",
        taskID,
        agentName: "coder",
        payload: { marker: "boundary-aligned-first" },
      })
      const exactPad =
        TAIL_BYTES -
        Buffer.byteLength(`${event2}\n`) -
        Buffer.byteLength(
          JSON.stringify({
            ts: 3,
            kind: "agent_turn",
            domain: "test",
            taskID,
            agentName: "coder",
            payload: { marker: "final-tail-event", pad: "" },
          }) + "\n",
        )
      const event3 = JSON.stringify({
        ts: 3,
        kind: "agent_turn",
        domain: "test",
        taskID,
        agentName: "coder",
        payload: { marker: "final-tail-event", pad: "x".repeat(exactPad) },
      })
      expect(Buffer.byteLength(`${event2}\n${event3}\n`)).toBe(TAIL_BYTES)
      await writeFile(tracePath, `${event1}\n${event2}\n${event3}\n`, "utf8")

      const alignedEvents = AgentTrace.readTaskEvents(taskID)
      expect(alignedEvents.map((e) => (e.payload as { marker?: string }).marker)).toEqual([
        "boundary-aligned-first",
        "final-tail-event",
      ])
      expect(fs.statSync(tracePath).size).toBeGreaterThan(TAIL_BYTES)

      // Shifting by +1 byte places `start` mid-line inside event2 so only event3 is returned cleanly
      await writeFile(tracePath, `${event1}\n${event2}\n${event3} \n`, "utf8")
      const unalignedEvents = AgentTrace.readTaskEvents(taskID)
      expect(unalignedEvents.map((e) => (e.payload as { marker?: string }).marker)).toEqual(["final-tail-event"])
    } finally {
      if (prevTraceDir === undefined) delete process.env.OPENCORVUS_AGENT_TRACE_DIR
      else process.env.OPENCORVUS_AGENT_TRACE_DIR = prevTraceDir
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("BF-09 & BF-10: Installation.parseTargetVersion enforces strict single-v semver and timeline order helpers agree on canonical keys", () => {
    expect(Installation.parseTargetVersion("1.2.3")).toBe("1.2.3")
    expect(Installation.parseTargetVersion("v1.2.3")).toBe("1.2.3")
    expect(Installation.parseTargetVersion("v1.2.3-beta.1")).toBe("1.2.3-beta.1")
    expect(Installation.parseTargetVersion("vv1.2.3")).toBeUndefined()
    expect(Installation.parseTargetVersion("1.2.3+build.9")).toBeUndefined()

    const canonical = timelineOrderKey({ domain: "message", time: 1_700_000_000_000, id: "msg_1" })
    expect(timelineOrderKeyDomain(canonical)).toBe("message")
    expect(requireTimelineOrderKeyDomain(canonical, "test", "message")).toBe(canonical)
    expect(compareTimelineOrderKeys(canonical, canonical)).toBe(0)
    expect(requireTimelineEntityOrderKey(canonical, "message", "msg_1").id).toBe("msg_1")

    const paddedInside = canonical.replace(":msg_1", ": msg_1")
    const paddedTrailing = `${canonical} `
    for (const malformed of [paddedInside, paddedTrailing]) {
      expect(() => timelineOrderKeyDomain(malformed)).toThrow()
      expect(() => requireTimelineOrderKeyDomain(malformed, "test", "message")).toThrow()
      expect(() => compareTimelineOrderKeys(malformed, canonical)).toThrow()
      expect(() => requireTimelineEntityOrderKey(malformed, "message", null)).toThrow()
    }
  })

  test("BG-01: Concurrent DELETE /pty/:id elects one 200 winner, returns 404 to loser, and emits one pty.deleted event", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const deletedIDs: string[] = []
        const unsub = Bus.subscribe(Pty.Event.Deleted, (evt) => {
          deletedIDs.push(evt.properties.id)
        })
        try {
          const profiles = await TerminalProfile.list()
          const profileID = profiles.defaultProfileID ?? profiles.profiles[0]!.id
          const info = await Pty.create({ title: "bg01-race", profileID })
          const app = new Hono().route("/pty", PtyRoutes()).onError(serverErrorResponse)
          const [r1, r2] = await Promise.all([
            app.request(`/pty/${info.id}`, { method: "DELETE" }),
            app.request(`/pty/${info.id}`, { method: "DELETE" }),
          ])
          const statuses = [r1.status, r2.status].sort((a, b) => a - b)
          expect(statuses).toEqual([200, 404])
          expect(deletedIDs.filter((id) => id === info.id)).toEqual([info.id])
        } finally {
          unsub()
        }
      },
    })
  })

  test("BG-02: Patch.deriveNewContentsFromContent preserves identical CRLF/LF endings for combined and split hunks", () => {
    const source = "alpha\r\nbeta\ngamma\r\ndelta\n"
    const combinedPatch = [
      "*** Begin Patch",
      "*** Update File: mixed.txt",
      "@@",
      "-alpha",
      "+ALPHA",
      " beta",
      "-gamma",
      "+GAMMA",
      " delta",
      "*** End Patch",
    ].join("\n")
    const splitPatch = [
      "*** Begin Patch",
      "*** Update File: mixed.txt",
      "@@",
      "-alpha",
      "+ALPHA",
      "@@",
      "-gamma",
      "+GAMMA",
      " delta",
      "*** End Patch",
    ].join("\n")

    const combinedHunk = Patch.parsePatch(combinedPatch).hunks[0]
    const splitHunk = Patch.parsePatch(splitPatch).hunks[0]
    expect(combinedHunk?.type).toBe("update")
    expect(splitHunk?.type).toBe("update")
    if (combinedHunk?.type !== "update" || splitHunk?.type !== "update") throw new Error("expected update hunks")

    const combinedOut = Patch.deriveNewContentsFromContent("mixed.txt", source, combinedHunk.chunks)
    const splitOut = Patch.deriveNewContentsFromContent("mixed.txt", source, splitHunk.chunks)
    expect(combinedOut).toBe("ALPHA\r\nbeta\nGAMMA\r\ndelta\n")
    expect(splitOut).toBe(combinedOut)
  })

  test("BG-03: Format executes a case-variant extension formatter once per matching file", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "r14-bg03-"))
    try {
      const counterScript = path.join(dir, "count-format.mjs")
      const counterFile = path.join(dir, "hits.txt")
      const targetFile = path.join(dir, "sample.c")
      await writeFile(
        counterScript,
        `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(counterFile)}, "1\\n");\n`,
        "utf8",
      )
      await writeFile(targetFile, "int main(void) { return 0; }\n", "utf8")
      await mkdir(path.join(dir, ".opencorvus"), { recursive: true })
      await writeFile(
        path.join(dir, ".opencorvus", "opencorvus.jsonc"),
        JSON.stringify({
          formatter: {
            "r14-case-dedup": {
              command: [process.execPath, counterScript, "$FILE"],
              extensions: [".c", ".C", ".h", ".H"],
            },
          },
        }),
        "utf8",
      )
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const ok = await Format.file(targetFile, { kind: "host", cwd: dir })
          expect(ok).toBe(true)
          const hits = fs.readFileSync(counterFile, "utf8").trim().split(/\r?\n/)
          expect(hits).toEqual(["1"])
        },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("BG-04: Skill.all and SkillManager.installed refresh automatically on local SKILL.md add, same-length edit, and delete", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "r14-bg04-"))
    try {
      await Instance.provide({
        directory: dir,
        fn: async () => {
          const skillName = `r14-live-skill-${crypto.randomUUID().slice(0, 8)}`
          const skillDir = path.join(dir, ".opencorvus", "skill", skillName)
          const skillFile = path.join(skillDir, "SKILL.md")

          expect(await Skill.get(skillName)).toBeUndefined()

          await mkdir(skillDir, { recursive: true })
          await writeFile(
            skillFile,
            `---\nname: ${skillName}\ndescription: Version 11111\n---\n\n# Body v1\n`,
            "utf8",
          )
          const added = (await SkillManager.installed()).find((s) => s.name === skillName)
          expect(added?.description).toBe("Version 11111")

          await writeFile(
            skillFile,
            `---\nname: ${skillName}\ndescription: Version 22222\n---\n\n# Body v2\n`,
            "utf8",
          )
          const edited = (await SkillManager.installed()).find((s) => s.name === skillName)
          expect(edited?.description).toBe("Version 22222")

          await rm(skillDir, { recursive: true, force: true })
          expect(await Skill.get(skillName)).toBeUndefined()
        },
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("BG-05 & BG-06: RightSidebarConversationRoutes enforces task ID schema and title derivation splits CR and Unicode line separators", async () => {
    expect(deriveTitle("First line\rSecond line")).toBe("First line")
    expect(deriveTitle("Line one\u2028Line two")).toBe("Line one")
    expect(deriveTitle("Paragraph one\u2029Paragraph two")).toBe("Paragraph one")
    expect(deriveFileTitle("folder/hello\u2028world\u2029.txt")).toBe("hello world .txt")

    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        await Project.fromDirectory(tmp.path)
        const app = new Hono()
          .route("/chat", RightSidebarConversationRoutes("chat"))
          .onError(serverErrorResponse)

        const createdRes = await app.request("/chat/session", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({}),
        })
        expect(createdRes.status).toBe(201)
        const created = (await createdRes.json()) as { session: { id: string } }

        const badTask = await app.request(`/chat/session/${created.session.id}/selection`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ taskID: "not-a-task-id" }),
        })
        expect(badTask.status).toBe(400)

        const clearTask = await app.request(`/chat/session/${created.session.id}/selection`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ taskID: null }),
        })
        expect(clearTask.status).toBe(200)
      },
    })
  })
})
