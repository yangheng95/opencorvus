import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import path from "node:path"
import type { ModelMessage } from "ai"
import z from "zod"
import { CapabilityRules } from "@/capability/rules"
import { Global } from "@/global"
import { Identifier } from "@/id/id"
import { sanitizeMemoryText } from "@/memory/sanitize-text"
import { Database, and, eq, inArray } from "@/storage/db"
import { Log } from "@/util/log"
import { Process } from "@/util/process"
import { sliceUtf16 } from "@/util/utf8"
import { GenomeRepository } from "./genome-repo"
import { createGenomeMicroToolInfo } from "./micro-tool-provider"
import { GenomeOverlayResolver } from "./overlay-resolver"
import { RsiEvalCapsuleTable, type RsiEvalBucket, type RsiEvaluationStatus } from "./rsi.sql"
import { GenomeTreeCache, type SessionGenomePin } from "./tree-cache"
import { rsiScopeKey, type RsiScope } from "./types"

const log = Log.create({ service: "rsi.evaluator" })

const MAX_COMMAND_TIMEOUT_MS = 30_000
const MAX_OUTPUT_CHARS = 16_000

const RubricJudgeResponseSchema = z
  .object({
    passed: z.boolean(),
    reason: z.string().trim().min(3).max(800),
  })
  .strict()

function parseJsonObject(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)
  const body = fenced ? fenced[1]!.trim() : trimmed
  const start = body.indexOf("{")
  const end = body.lastIndexOf("}")
  if (start < 0 || end <= start) throw new Error("No JSON object found in evaluator output")
  return JSON.parse(body.slice(start, end + 1))
}

export interface CapsuleEvaluationEvidence {
  readonly capsuleID: string
  readonly bucket: RsiEvalBucket
  readonly passed: boolean
  readonly infraError?: boolean
  readonly evidence: string
  readonly costUsd: number
}

export interface GenerationEvaluationReport {
  readonly evaluationStatus: RsiEvaluationStatus
  readonly passed: number
  readonly total: number
  readonly plannedTotal: number
  readonly infraErrorCount: number
  readonly aborted: boolean
  readonly rate: number | null
  readonly results: readonly CapsuleEvaluationEvidence[]
  readonly costUsd: number
  readonly usageSessionIDs: readonly string[]
}

export type CapsuleExecutionRunner = (input: {
  capsule: typeof RsiEvalCapsuleTable.$inferSelect
  scope: RsiScope
  projectID: string | null
  tree: ReadonlyMap<string, string>
  pin: SessionGenomePin
  abort?: AbortSignal
}) => Promise<{ passed: boolean; evidence: string; costUsd?: number }>

export namespace RsiEvaluator {
  function buildEphemeralPin(input: {
    scope: RsiScope
    projectID: string | null
    commitSha: string
    modelFamily?: string
  }): SessionGenomePin {
    const liveGlobal = GenomeTreeCache.getPointerSync("global")?.activeCommit ?? "factory"
    const liveProject = input.projectID
      ? (GenomeTreeCache.getPointerSync("project", input.projectID)?.activeCommit ?? "factory")
      : "factory"
    return {
      globalCommit: input.scope === "global" ? input.commitSha : liveGlobal,
      projectCommit: input.scope === "project" ? input.commitSha : liveProject,
      projectID: input.projectID,
      modelFamily: input.modelFamily ?? "general",
      factoryRevision: GenomeTreeCache.factoryRevision(),
    }
  }

  async function executeCommandOracle(input: {
    capsule: typeof RsiEvalCapsuleTable.$inferSelect
    abort?: AbortSignal
  }): Promise<CapsuleEvaluationEvidence> {
    const command = input.capsule.oracle.command?.trim()
    if (!command) {
      return {
        capsuleID: input.capsule.id,
        bucket: input.capsule.bucket,
        passed: false,
        infraError: true,
        evidence: "Command oracle missing executable command string",
        costUsd: 0,
      }
    }
    const sandboxDir = await Global.createTemporaryDirectory("opencorvus-rsi-eval-cmd-")
    try {
      const shellCmd =
        process.platform === "win32"
          ? ["powershell", "-NoProfile", "-NonInteractive", "-Command", command]
          : ["sh", "-c", command]
      const res = await Process.runHost(shellCmd, {
        cwd: sandboxDir,
        abort: input.abort,
        timeoutMs: MAX_COMMAND_TIMEOUT_MS,
        nothrow: true,
        owner: "rsi:evaluator:command",
      })
      const combined = sliceUtf16(`${res.stdout.toString("utf8")}\n${res.stderr.toString("utf8")}`.trim(), 0, MAX_OUTPUT_CHARS)
      let passed = res.code === 0
      const reasons: string[] = [`exit=${res.code}`]
      if (passed && input.capsule.oracle.expected_substrings?.length) {
        for (const expected of input.capsule.oracle.expected_substrings) {
          if (!combined.includes(expected)) {
            passed = false
            reasons.push(`missing expected substring ${JSON.stringify(expected)}`)
          }
        }
      }
      if (passed && input.capsule.oracle.forbidden_substrings?.length) {
        for (const forbidden of input.capsule.oracle.forbidden_substrings) {
          if (combined.includes(forbidden)) {
            passed = false
            reasons.push(`matched forbidden substring ${JSON.stringify(forbidden)}`)
          }
        }
      }
      return {
        capsuleID: input.capsule.id,
        bucket: input.capsule.bucket,
        passed,
        evidence: `${reasons.join("; ")} | output=${sliceUtf16(sanitizeMemoryText(combined), 0, 500)}`,
        costUsd: 0,
      }
    } catch (error) {
      return {
        capsuleID: input.capsule.id,
        bucket: input.capsule.bucket,
        passed: false,
        infraError: true,
        evidence: `Command oracle execution error: ${error instanceof Error ? error.message : String(error)}`,
        costUsd: 0,
      }
    } finally {
      await fs.rm(sandboxDir, { recursive: true, force: true }).catch(() => undefined)
    }
  }

  async function executeMicroToolOracle(input: {
    capsule: typeof RsiEvalCapsuleTable.$inferSelect
    scope: RsiScope
    projectID: string | null
    pin: SessionGenomePin
    abort?: AbortSignal
  }): Promise<CapsuleEvaluationEvidence> {
    const toolID = input.capsule.oracle.tool_id?.trim()
    if (!toolID) {
      return {
        capsuleID: input.capsule.id,
        bucket: input.capsule.bucket,
        passed: false,
        infraError: true,
        evidence: "Micro-tool oracle missing tool_id",
        costUsd: 0,
      }
    }
    const resolved = GenomeOverlayResolver.resolveMicroTools({ pin: input.pin }).find((m) => m.spec.id === toolID)
    if (!resolved) {
      return {
        capsuleID: input.capsule.id,
        bucket: input.capsule.bucket,
        passed: false,
        evidence: `Candidate generation does not define micro-tool ${JSON.stringify(toolID)}`,
        costUsd: 0,
      }
    }
    try {
      const [{ Instance }, { Session }, { resolveSessionExecutionAuthority }, { Tool }] = await Promise.all([
        import("@/project/instance"),
        import("@/session"),
        import("@/engine/task-session-lineage"),
        import("@/tool/tool"),
      ])
      const evalDir = await Global.createTemporaryDirectory("opencorvus-rsi-eval-micro-")
      try {
        const output = await Instance.provide({
          directory: evalDir,
          fn: async () => {
            const session = await Session.create({ kind: "assistant", title: `RSI eval ${input.capsule.id}` })
            const toolInfo = createGenomeMicroToolInfo(resolved)
            const initialized = await toolInfo.init({ agentID: "coding" })
            const authority = await resolveSessionExecutionAuthority({
              sessionID: session.id,
              projectID: Instance.project.id,
              expected: { kind: "conversation" },
            })
            const execRes = await initialized.execute(input.capsule.oracle.tool_args ?? {}, {
              sessionID: session.id,
              messageID: Identifier.ascending("message"),
              callID: Identifier.ascending("call"),
              agent: "coding",
              abort: input.abort ?? new AbortController().signal,
              messages: [],
              executionAuthority: authority,
              executionSurface: Tool.executionSurface(
                ["glob", "read", "list", "search_code", "run_script"],
                CapabilityRules.fromConfig({ glob: "allow", read: "allow", list: "allow", search_code: "allow" }),
              ),
              metadata: () => {},
            })
            return execRes.output
          },
        })

        let passed = true
        const reasons: string[] = []
        if (input.capsule.oracle.expected_substrings?.length) {
          for (const expected of input.capsule.oracle.expected_substrings) {
            if (!output.includes(expected)) {
              passed = false
              reasons.push(`missing ${JSON.stringify(expected)}`)
            }
          }
        }
        if (passed && input.capsule.oracle.forbidden_substrings?.length) {
          for (const forbidden of input.capsule.oracle.forbidden_substrings) {
            if (output.includes(forbidden)) {
              passed = false
              reasons.push(`matched forbidden ${JSON.stringify(forbidden)}`)
            }
          }
        }
        return {
          capsuleID: input.capsule.id,
          bucket: input.capsule.bucket,
          passed,
          evidence: passed
            ? `Micro-tool ${toolID} executed cleanly: ${sliceUtf16(sanitizeMemoryText(output), 0, 300)}`
            : `Micro-tool ${toolID} failed checks: ${reasons.join("; ")}`,
          costUsd: 0,
        }
      } finally {
        await fs.rm(evalDir, { recursive: true, force: true }).catch(() => undefined)
      }
    } catch (error) {
      return {
        capsuleID: input.capsule.id,
        bucket: input.capsule.bucket,
        passed: false,
        infraError: true,
        evidence: `Micro-tool execution error: ${error instanceof Error ? error.message : String(error)}`,
        costUsd: 0,
      }
    }
  }

  /**
   * Executes the candidate generation's actual resolved prompt + skill guidance via streaming `LLM.stream`
   * against `capsule.task_prompt`, then verifies the real response deterministically and via independent rubric judge.
   */
  async function executeRubricOracle(input: {
    capsule: typeof RsiEvalCapsuleTable.$inferSelect
    scope: RsiScope
    projectID: string | null
    pin: SessionGenomePin
    abort?: AbortSignal
    usageSessionIDs: string[]
  }): Promise<CapsuleEvaluationEvidence> {
    const [
      { Config },
      { EffectiveConfig },
      { HelperAgentRegistry },
      { configuredDefaultModelRef },
      { sessionRuntimeFromNativeAgent },
      { Provider },
      { LLM },
      { collectLLMText },
    ] = await Promise.all([
      import("@/config/config"),
      import("@/config/effective"),
      import("@/agent/helper-agent-registry"),
      import("@/agent/model"),
      import("@/agent/session-agent-runtime"),
      import("@/provider/provider"),
      import("@/session/llm"),
      import("@/llm/activity"),
    ])

    const config =
      input.scope === "global"
        ? await Config.getGlobal()
        : await EffectiveConfig.effective().catch(() => Config.getGlobal())
    const modelRef = configuredDefaultModelRef(config)
    const model =
      input.scope === "global"
        ? await Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config)
        : await Provider.getModel(modelRef.providerID, modelRef.modelID, { config }).catch(() =>
            Provider.getModelGlobal(modelRef.providerID, modelRef.modelID, config),
          )
    const helper = await HelperAgentRegistry.get("memory", { config })

    // Resolve the actual candidate harness instructions + relevant skill procedures under `pin`.
    const candidateSystem = GenomeTreeCache.providePin(input.pin, () => {
      const baseSystem = GenomeOverlayResolver.resolveText("prompts/system.txt", { pin: input.pin }).content
      const codingMode = GenomeOverlayResolver.resolveText("prompts/modes/coding.txt", { pin: input.pin }).content
      const skills = GenomeOverlayResolver.resolveSkills({ pin: input.pin })
      const skillCatalog = skills.length
        ? `\n\n## Active Genome Skills\n${skills.map((s) => `### ${s.name}\n${sliceUtf16(s.skillMarkdown, 0, 1200)}`).join("\n\n")}`
        : ""
      return `${baseSystem}\n\n${codingMode}${skillCatalog}`
    })

    const runSessionID = `rsi-eval-run:${input.capsule.id}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`
    const judgeSessionID = `rsi-eval-judge:${input.capsule.id}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`
    input.usageSessionIDs.push(runSessionID, judgeSessionID)

    const external = input.abort ?? new AbortController().signal
    const candidateMessages: ModelMessage[] = [{ role: "user", content: input.capsule.task_prompt }]
    const candidateReply = await collectLLMText({
      context: { sessionID: runSessionID, provider: model.providerID, model: model.id },
      external,
      start: (run) =>
        LLM.stream({
          activity: { id: run.id, attempt: run.attempt },
          sessionID: runSessionID,
          agentID: "memory",
          agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: candidateSystem }),
          requestID: `rsi-eval-candidate:${input.capsule.id}:${Date.now()}`,
          system: [candidateSystem],
          systemPrecomposed: true,
          globalScope: input.scope === "global",
          small: true,
          tools: {},
          model,
          abort: run.signal,
          config,
          messages: candidateMessages,
          toolChoice: "none",
        }),
    })

    // Deterministic substring assertions on ACTUAL candidate output first
    if (input.capsule.oracle.expected_substrings?.length) {
      for (const expected of input.capsule.oracle.expected_substrings) {
        if (!candidateReply.toLowerCase().includes(expected.toLowerCase())) {
          const costUsd = GenomeRepository.queryRecordedUsageUsd([runSessionID])
          return {
            capsuleID: input.capsule.id,
            bucket: input.capsule.bucket,
            passed: false,
            evidence: `Candidate reply omitted required substring ${JSON.stringify(expected)}`,
            costUsd,
          }
        }
      }
    }
    if (input.capsule.oracle.forbidden_substrings?.length) {
      for (const forbidden of input.capsule.oracle.forbidden_substrings) {
        if (candidateReply.toLowerCase().includes(forbidden.toLowerCase())) {
          const costUsd = GenomeRepository.queryRecordedUsageUsd([runSessionID])
          return {
            capsuleID: input.capsule.id,
            bucket: input.capsule.bucket,
            passed: false,
            evidence: `Candidate reply violated forbidden substring ${JSON.stringify(forbidden)}`,
            costUsd,
          }
        }
      }
    }

    if (!input.capsule.oracle.rubric?.trim()) {
      const costUsd = GenomeRepository.queryRecordedUsageUsd([runSessionID])
      return {
        capsuleID: input.capsule.id,
        bucket: input.capsule.bucket,
        passed: candidateReply.trim().length > 0,
        evidence: `Candidate produced ${candidateReply.length} chars matching deterministic assertions`,
        costUsd,
      }
    }

    const judgePrompt = [
      "You are an independent strict evaluation judge. Grade whether the assistant's response satisfies the required rubric.",
      "Do NOT be lenient. Fail if the response ignores the rule, hallucinates, or gives vague platitudes.",
      "",
      `## Task Prompt\n${sliceUtf16(input.capsule.task_prompt, 0, 2000)}`,
      "",
      `## Evaluation Rubric\n${input.capsule.oracle.rubric}`,
      "",
      `## Candidate Harness Response\n${sliceUtf16(candidateReply, 0, 4000)}`,
      "",
      'Return ONLY valid JSON: {"passed": true|false, "reason": "concise factual justification"}',
    ].join("\n")

    const judgeRaw = await collectLLMText({
      context: { sessionID: judgeSessionID, provider: model.providerID, model: model.id },
      external,
      start: (run) =>
        LLM.stream({
          activity: { id: run.id, attempt: run.attempt },
          sessionID: judgeSessionID,
          agentID: "memory",
          agent: sessionRuntimeFromNativeAgent({ ...helper, prompt: "You are a strict fail-closed evaluation judge." }),
          requestID: `rsi-eval-judge:${input.capsule.id}:${Date.now()}`,
          system: ["You are a strict fail-closed evaluation judge."],
          systemPrecomposed: true,
          globalScope: input.scope === "global",
          small: true,
          tools: {},
          model,
          abort: run.signal,
          config,
          messages: [{ role: "user", content: judgePrompt }],
          toolChoice: "none",
        }),
    })

    const costUsd = GenomeRepository.queryRecordedUsageUsd([runSessionID, judgeSessionID])
    try {
      const parsed = RubricJudgeResponseSchema.parse(parseJsonObject(judgeRaw))
      return {
        capsuleID: input.capsule.id,
        bucket: input.capsule.bucket,
        passed: parsed.passed,
        evidence: parsed.reason,
        costUsd,
      }
    } catch (error) {
      // Fail-closed: malformed judge response never counts as a valid evaluation pass!
      return {
        capsuleID: input.capsule.id,
        bucket: input.capsule.bucket,
        passed: false,
        infraError: true,
        evidence: `Fail-closed judge parse error: ${error instanceof Error ? error.message : String(error)}`,
        costUsd,
      }
    }
  }

  /**
   * Kernel-owned isolated evaluator running a concrete immutable Genome tree against versioned capsules.
   * Empty banks return `evaluationStatus: "unevaluated"` with `rate: null` — NEVER fabricating `1.0`.
   */
  export async function evaluateGeneration(input: {
    scope: RsiScope
    projectID?: string | null
    tree: ReadonlyMap<string, string>
    commitTag: string
    buckets: readonly RsiEvalBucket[]
    limit?: number
    abort?: AbortSignal
    runner?: CapsuleExecutionRunner
  }): Promise<GenerationEvaluationReport> {
    const projectID = input.scope === "project" ? (input.projectID ?? null) : null
    const scopeKey = rsiScopeKey(input.scope, projectID)
    const maxCapsules = Math.min(Math.max(input.limit ?? 12, 1), 30)

    const capsules = Database.use((db) =>
      db
        .select()
        .from(RsiEvalCapsuleTable)
        .where(
          and(
            eq(RsiEvalCapsuleTable.scope_key, scopeKey),
            inArray(RsiEvalCapsuleTable.bucket, [...input.buckets]),
          ),
        )
        .limit(maxCapsules)
        .all(),
    )

    if (capsules.length === 0) {
      return {
        evaluationStatus: "unevaluated",
        passed: 0,
        total: 0,
        plannedTotal: 0,
        infraErrorCount: 0,
        aborted: Boolean(input.abort?.aborted),
        rate: null,
        results: [],
        costUsd: 0,
        usageSessionIDs: [],
      }
    }

    // Cache ephemeral candidate tree under synthetic tag so GenomeOverlayResolver resolves it cleanly via pin
    const syntheticSha = /^[a-f0-9]{40}$/.test(input.commitTag)
      ? input.commitTag
      : createHash("sha256").update(`${scopeKey}:${input.commitTag}`, "utf8").digest("hex").slice(0, 40)
    GenomeTreeCache.cacheTree(scopeKey, syntheticSha, input.tree)
    const pin = buildEphemeralPin({
      scope: input.scope,
      projectID,
      commitSha: syntheticSha,
    })

    const results: CapsuleEvaluationEvidence[] = []
    const usageSessionIDs: string[] = []
    let totalCostUsd = 0
    let passed = 0
    let infraErrorCount = 0
    let aborted = Boolean(input.abort?.aborted)

    for (const capsule of capsules) {
      if (input.abort?.aborted) {
        aborted = true
        break
      }
      let outcome: CapsuleEvaluationEvidence
      try {
        if (input.runner) {
          const custom = await input.runner({
            capsule,
            scope: input.scope,
            projectID,
            tree: input.tree,
            pin,
            abort: input.abort,
          })
          outcome = {
            capsuleID: capsule.id,
            bucket: capsule.bucket,
            passed: custom.passed,
            evidence: custom.evidence,
            costUsd: custom.costUsd ?? 0,
          }
        } else if (capsule.oracle.kind === "command") {
          outcome = await executeCommandOracle({ capsule, abort: input.abort })
        } else if (capsule.oracle.kind === "micro_tool_check") {
          outcome = await executeMicroToolOracle({
            capsule,
            scope: input.scope,
            projectID,
            pin,
            abort: input.abort,
          })
        } else {
          outcome = await executeRubricOracle({
            capsule,
            scope: input.scope,
            projectID,
            pin,
            abort: input.abort,
            usageSessionIDs,
          })
        }
      } catch (error) {
        log.warn("capsule evaluation threw unexpected error; marking infraError and failing closed", {
          capsuleID: capsule.id,
          error: error instanceof Error ? error.message : String(error),
        })
        outcome = {
          capsuleID: capsule.id,
          bucket: capsule.bucket,
          passed: false,
          infraError: true,
          evidence: `Evaluator runtime error: ${error instanceof Error ? error.message : String(error)}`,
          costUsd: 0,
        }
      }
      if (input.abort?.aborted) aborted = true
      if (outcome.infraError) infraErrorCount++
      if (outcome.passed && !outcome.infraError) passed++
      totalCostUsd += outcome.costUsd
      results.push(outcome)
    }

    // Fail-closed integrity (P0-04): aborted runs, partial plan execution, or any infrastructure error
    // MUST NOT produce `evaluationStatus: "evaluated"` or a synthetic pass rate.
    if (results.length === 0 || aborted || results.length < capsules.length || infraErrorCount > 0) {
      return {
        evaluationStatus: "unevaluated",
        passed,
        total: results.length,
        plannedTotal: capsules.length,
        infraErrorCount,
        aborted,
        rate: null,
        results,
        costUsd: Number(totalCostUsd.toFixed(6)),
        usageSessionIDs,
      }
    }

    return {
      evaluationStatus: "evaluated",
      passed,
      total: results.length,
      plannedTotal: capsules.length,
      infraErrorCount: 0,
      aborted: false,
      rate: Number((passed / results.length).toFixed(4)),
      results,
      costUsd: Number(totalCostUsd.toFixed(6)),
      usageSessionIDs,
    }
  }
}
