import { ProviderLLM } from "@/provider/llm"
import { afterAll, describe, expect, test } from "bun:test"
import path from "node:path"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { Identifier } from "../src/id/id"
import { Instance } from "../src/project/instance"
import { Session } from "../src/session"
import { ProviderTransform } from "../src/provider/transform"
import { Database, eq, sql } from "../src/storage/db"
import { EngineTaskTable } from "../src/engine/engine.sql"
import { EngineMetricResultTable, EngineMetricSpecTable } from "../src/metrics/metrics.sql"
import { persistEstablishedTask as persistTask } from "./fixture/engine-task"
import { prepareTaskProcessBinding } from "../src/engine/task-execution-capsule-binding"
import { createTaskArtifactStoreExecution } from "../src/task-artifact/store"
import { ProjectRuntimePaths } from "../src/project/runtime-paths"
import type { TaskToolExecutionScope } from "../src/tool/task-tool-execution-scope"
import { readTaskArtifact } from "../src/artifact-catalog"
import { exactEngineArtifactLocator } from "../src/artifact-catalog"
import { recordEngineArtifact } from "../src/engine/artifact"
import {
  executeMetrics,
  MetricJudgeInactivityError,
  MetricJudgeInputError,
  MetricJudgeParseError,
  type JudgeRequest,
} from "../src/metrics/executor"
import { readResultsForIteration, registerBaselineSpec } from "../src/metrics/store"
import { MetricExecutionEvidence } from "../src/metrics/types"
import { canonicalMetricJSON } from "../src/metrics/canonical-json"
import { runHostCommandWithInactivity } from "../src/shell/command-inactivity"
import { abortableIterable } from "../src/util/stream-activity"
import {
  createMetricJudgeRunnerWithDependencies,
  metricJudgeMessages,
  parseMetricJudgeFinalScore,
  type MetricJudgeRuntimeDependencies,
} from "../src/tool/metric-judge-runner"
import { VISUAL_FEEDBACK_VERIFICATION_ARTIFACT_LABEL } from "../src/acceptance/visual-feedback-verification"
import { memoryProject, resetMemoryDatabase } from "./fixture/memory"
import { streamingModelMetadata, streamingTextModel } from "./fixture/streaming-language"
import { streamText } from "../src/llm/api"

let project: Awaited<ReturnType<typeof memoryProject>> | undefined

afterAll(async () => {
  if (project) await project[Symbol.asyncDispose]()
  await resetMemoryDatabase()
})

describe("Metric scorer exact evidence runtime", () => {
  const judgeRequest = (overrides: Partial<JudgeRequest> = {}): JudgeRequest => ({
    spec: {
      id: "metric-production-judge",
      task_id: "task-production-judge",
      scope: "global",
      goal_id: null,
      name: "production-judge",
      description: "Exercise the exact production streaming judge contract",
      unit: "ordinal",
      direction: "higher_better",
      target: 1,
      floor: 0,
      weight: 1,
      observation_class: "quality",
      evaluator_kind: "judge",
      evaluator_config: {
        scorer_revision: "d".repeat(64),
        provider_id: "exact-provider",
        model_id: "exact-model",
        inactivity_timeout_ms: 50,
        max_evidence_bytes: 1_024,
        criteria: "Evaluate the exact selected evidence",
        rubric: [{ score: 1, label: "complete", anchor: "Evidence is complete", passes: true }],
      },
      source: "baseline",
      frozen_at: 1,
      created_by: "architect",
    },
    criteria: "Evaluate the exact selected evidence",
    rubric: [{ score: 1, label: "complete", anchor: "Evidence is complete", passes: true }],
    selectedEvidence: [
      {
        locator: {
          source: "engine_artifact",
          task_id: "task-production-judge",
          artifact_id: "artifact-production-judge",
        },
        mediaType: "application/json",
        bytes: new TextEncoder().encode('{"accepted":true}'),
        sha256: "e".repeat(64),
      },
    ],
    ...overrides,
  })

  test("passes the exact provider, model, messages and activity signal to the production judge", async () => {
    const calls: Array<{ name: string; input: unknown }> = []
    const config = { marker: "effective-config" } as never
    const model = { ...streamingModelMetadata, providerID: "exact-provider", id: "exact-model" }
    const language = { marker: "wrapped-language" } as never
    let streamInput: Record<string, unknown> | undefined
    const dependencies: MetricJudgeRuntimeDependencies = {
      effectiveConfig: (async (input) => {
        calls.push({ name: "effectiveConfig", input })
        return config
      }) as MetricJudgeRuntimeDependencies["effectiveConfig"],
      getModel: (async (providerID, modelID, options) => {
        calls.push({ name: "getModel", input: { providerID, modelID, options } })
        return model
      }) as MetricJudgeRuntimeDependencies["getModel"],
      getProvider: (async (providerID, options) => {
        calls.push({ name: "getProvider", input: { providerID, options } })
        return { options: {} }
      }) as MetricJudgeRuntimeDependencies["getProvider"],
      getAuth: (async (providerID) => {
        calls.push({ name: "getAuth", input: providerID })
        return undefined
      }) as MetricJudgeRuntimeDependencies["getAuth"],
      getLanguage: (async (inputModel, options) => {
        calls.push({ name: "getLanguage", input: { model: inputModel, options } })
        return language
      }) as MetricJudgeRuntimeDependencies["getLanguage"],
      wrapModel: ((inputLanguage, inputModel) => {
        calls.push({ name: "wrapModel", input: { language: inputLanguage, model: inputModel } })
        return language
      }) as MetricJudgeRuntimeDependencies["wrapModel"],
      streamText: ((input: Record<string, unknown>) => {
        streamInput = input
        return {
          textStream: (async function* () {
            yield ""
            yield "The immutable evidence satisfies the criterion.\nFINAL_SCORE=1"
          })(),
        }
      }) as MetricJudgeRuntimeDependencies["streamText"],
    }
    const runner = createMetricJudgeRunnerWithDependencies(
      { taskID: "task-production-judge", sessionID: "session-production-judge", owner: { agentID: "reviewer" } } as TaskToolExecutionScope,
      dependencies,
    )
    const events = []
    for await (const event of runner(judgeRequest())) events.push(event)

    expect(calls).toEqual([
      {
        name: "effectiveConfig",
        input: { taskID: "task-production-judge", sessionID: "session-production-judge" },
      },
      {
        name: "getModel",
        input: { providerID: "exact-provider", modelID: "exact-model", options: { config } },
      },
      { name: "getLanguage", input: { model, options: { config } } },
      { name: "getProvider", input: { providerID: "exact-provider", options: { config } } },
      { name: "getAuth", input: "exact-provider" },
      { name: "wrapModel", input: { language, model } },
    ])
    expect(streamInput).toMatchObject({
      model: language,
      abortSignal: expect.any(AbortSignal),
      usageAttribution: { sessionID: "session-production-judge", agentID: "reviewer" },
      instructions: expect.stringContaining("Evaluate only the immutable data in the user message"),
      messages: [{ role: "user" }],
      providerOptions: { openai: { store: false } },
    })
    expect(events).toEqual([
      { type: "rationale_delta", text: "The immutable evidence satisfies the criterion.\nFINAL_SCORE=1" },
      { type: "result", score: 1 },
    ])
  })

  test("the streaming judge writes provider usage for the issuing session and projected agent", async () => {
    const sessionID = Identifier.ascending("session")
    const runner = createMetricJudgeRunnerWithDependencies(
      { taskID: "task-production-judge", sessionID, owner: { agentID: "evidence-reviewer" } } as TaskToolExecutionScope,
      {
        effectiveConfig: async () => ({}),
        getModel: async () => streamingModelMetadata,
        getProvider: (async () => ({ options: {} })) as MetricJudgeRuntimeDependencies["getProvider"],
        getAuth: async () => undefined,
        getLanguage: (async () =>
          streamingTextModel(["Complete.\nFINAL_SCORE=1"])) as MetricJudgeRuntimeDependencies["getLanguage"],
        wrapModel: ProviderLLM.wrapModel,
        streamText,
      },
    )
    const events = []
    const request = judgeRequest()
    request.spec.evaluator_config.inactivity_timeout_ms = 10_000
    for await (const event of runner(request)) events.push(event)
    expect(events.at(-1)).toEqual({ type: "result", score: 1 })
    expect(
      Database.use((db) =>
        db.all(sql`SELECT agent_id,purpose,input_tokens,output_tokens
      FROM provider_usage_event WHERE session_id=${sessionID}`),
      ),
    ).toEqual([{ agent_id: "evidence-reviewer", purpose: "metric-judge", input_tokens: 1, output_tokens: 1 }])
  })

  test("external cancellation reaches the live judge stream with its original reason", async () => {
    const controller = new AbortController()
    const started = Promise.withResolvers<AbortSignal>()
    const runner = createMetricJudgeRunnerWithDependencies(
      {
        taskID: "task-production-judge",
        sessionID: "session-production-judge",
        owner: { agentID: "reviewer" },
      } as TaskToolExecutionScope,
      {
        effectiveConfig: async () => ({}),
        getModel: async () => streamingModelMetadata,
        getProvider: (async () => ({ options: {} })) as MetricJudgeRuntimeDependencies["getProvider"],
        getAuth: async () => undefined,
        getLanguage: (async () => streamingTextModel([])) as MetricJudgeRuntimeDependencies["getLanguage"],
        wrapModel: (model) => model,
        streamText: ((input: { abortSignal: AbortSignal }) => ({
          textStream: (async function* () {
            started.resolve(input.abortSignal)
            await new Promise<void>((resolve) =>
              input.abortSignal.addEventListener("abort", () => resolve(), { once: true }),
            )
            throw new Error("provider closed")
          })(),
        })) as MetricJudgeRuntimeDependencies["streamText"],
      },
    )
    const pending = runner(judgeRequest({ signal: controller.signal }))
      [Symbol.asyncIterator]()
      .next()
    const active = await started.promise
    const reason = new Error("Review cancelled by caller")
    controller.abort(reason)
    expect(active.reason).toBe(reason)
    await expect(pending).rejects.toBe(reason)
  })

  for (const oauth of [false, true])
    test(`streams an evidence-grounded judge result through SDK and ${oauth ? "OAuth" : "API"} provider options`, async () => {
      const language = streamingTextModel(["The immutable evidence satisfies the criterion.\n", "FINAL_SCORE=1"])
      const request = judgeRequest()
      const runner = createMetricJudgeRunnerWithDependencies(
        { taskID: "task-production-judge", sessionID: "session-production-judge", owner: { agentID: "reviewer" } } as TaskToolExecutionScope,
        {
          effectiveConfig: (async () => ({})) as MetricJudgeRuntimeDependencies["effectiveConfig"],
          getModel: async () => ({ ...streamingModelMetadata, options: { reasoningEffort: "low" } }),
          getProvider: (async () => ({ options: {} })) as MetricJudgeRuntimeDependencies["getProvider"],
          getAuth: (async () => (oauth ? { type: "oauth" } : undefined)) as MetricJudgeRuntimeDependencies["getAuth"],
          getLanguage: (async () => language) as MetricJudgeRuntimeDependencies["getLanguage"],
          wrapModel: (model) => model,
          streamText,
        },
      )
      const events = []
      for await (const event of runner(request)) events.push(event)
      expect(events).toEqual([
        { type: "rationale_delta", text: "The immutable evidence satisfies the criterion.\n" },
        { type: "rationale_delta", text: "FINAL_SCORE=1" },
        { type: "result", score: 1 },
      ])
      const instructions = expect.stringContaining("Evaluate only the immutable data in the user message")
      expect(language.doStreamCalls[0]!.prompt).toEqual([
        { role: "system", content: instructions },
        {
          role: "user",
          content: [{ type: "text", text: expect.stringContaining('"content":"{\\"accepted\\":true}"') }],
        },
      ])
      expect(language.doStreamCalls[0]!.providerOptions).toEqual({
        openai: {
          store: false,
          promptCacheKey: "session-production-judge",
          reasoningEffort: "low",
          ...(oauth ? { instructions: ProviderTransform.OPENAI_OAUTH_BASE_INSTRUCTIONS } : {}),
        },
      })
    })

  test("treats an empty-only production judge stream as real-output inactivity", async () => {
    const language = {} as never
    const dependencies = {
      effectiveConfig: (async () => ({}) as never) as MetricJudgeRuntimeDependencies["effectiveConfig"],
      getModel: async () => streamingModelMetadata,
      getProvider: (async () => ({ options: {} })) as MetricJudgeRuntimeDependencies["getProvider"],
      getAuth: async () => undefined,
      getLanguage: (async () => language) as MetricJudgeRuntimeDependencies["getLanguage"],
      wrapModel: (() => language) as MetricJudgeRuntimeDependencies["wrapModel"],
      streamText: ((input: { abortSignal: AbortSignal }) => {
        const textStream = (async function* () {
          while (true) {
            yield ""
            await Bun.sleep(1)
          }
        })()
        return { textStream: abortableIterable(textStream, input.abortSignal) }
      }) as MetricJudgeRuntimeDependencies["streamText"],
    }
    const runner = createMetricJudgeRunnerWithDependencies(
      { taskID: "task-production-judge", sessionID: "session-production-judge", owner: { agentID: "reviewer" } } as TaskToolExecutionScope,
      dependencies,
    )
    let outcome: unknown
    try {
      for await (const event of runner(
        judgeRequest({
          spec: {
            ...judgeRequest().spec,
            evaluator_config: { ...judgeRequest().spec.evaluator_config, inactivity_timeout_ms: 25 },
          },
        }),
      )) {
        outcome = event
      }
    } catch (error) {
      outcome = error
    }
    expect(outcome).toBeInstanceOf(MetricJudgeInactivityError)
  })

  test("parses one evidence-grounded streaming judge score from the frozen rubric", () => {
    expect(parseMetricJudgeFinalScore("The selected evidence satisfies every criterion.\nFINAL_SCORE=1", [0, 1])).toBe(
      1,
    )
    expect(() => parseMetricJudgeFinalScore("FINAL_SCORE=1", [0, 1])).toThrow(MetricJudgeParseError)
  })

  test("maps unreadable judge media, encoding, and JSON to typed input errors", () => {
    const evidence = judgeRequest().selectedEvidence[0]!
    for (const selectedEvidence of [
      [{ ...evidence, mediaType: "image/png" }],
      [{ ...evidence, mediaType: "text/plain", bytes: new Uint8Array([0xff]) }],
      [{ ...evidence, mediaType: "application/json", bytes: new TextEncoder().encode("not-json") }],
    ]) {
      expect(() => metricJudgeMessages(judgeRequest({ selectedEvidence }))).toThrow(MetricJudgeInputError)
    }
  })

  test("publishes measured and unavailable attempts with inactivity and complete selected evidence", async () => {
    project ??= await memoryProject()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const session = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "Metric evidence runtime",
        })
        const taskID = Identifier.ascending("task")
        const started = Date.now()
        const metricPackageRevision = {
          scope: "built_in" as const,
          projectID: null,
          namespace: "builtin",
          id: "data-analysis",
          version: "2026.08.06.1",
          packageDigest: "a".repeat(64),
        }
        persistTask({
          taskID,
          rootSession: session,
          now: started,
          title: "Metric evidence runtime",
          request: "Measure exact scorer evidence",
          productPillar: "code",
          source: "test",
          priority: "normal",
          metadata: {},
          projectID: Instance.project.id,
          packageRevision: metricPackageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: Instance.directory,
            packageRevisionSHA256: metricPackageRevision.packageDigest,
            timeCreated: started,
          }),
        })
        // `time_started` is projected from the Task lifecycle (`store.ts` reads
        // it off `lifecycle.openedAt`), not a column on `engine_task`. Setting
        // it here produced an empty SQL `SET` clause and a syntax error; the
        // lifecycle open above already establishes the start time.
        const execution = createTaskArtifactStoreExecution({
          packageToolRef: null,
          kind: "task",
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(project.path, taskID),
          sessionID: session.id,
          messageID: "message-metric-evaluator",
          toolCallID: "call-metric-evaluator",
          toolPartID: "part-metric-evaluator",
          executionSurface: {},
          owner: {
            kind: "projected-worker",
            expertSquadID: "data-analysis",
            packageRevision: {
              scope: "built_in",
              projectID: null,
              namespace: "builtin",
              id: "data-analysis",
              version: "2026.08.06.1",
              packageDigest: "a".repeat(64),
            },
            agentID: "evaluator",
            projectionHash: "b".repeat(64),
            workerTurnDescriptorID: "descriptor-metric-evaluator",
            workerTurnDescriptorHash: "c".repeat(64),
          },
        } as unknown as TaskToolExecutionScope)

        const sourceText = `selected evidence:${"证据".repeat(300)}`
        const sourceStage = await execution.stage({ trees: ["judge-input"] })
        await writeFile(path.join(sourceStage.treeDirectories["judge-input"]!, "source.txt"), sourceText)
        const sourcePublication = await execution.publish(sourceStage, {
          snapshot_kind: "catalog",
          files: [{ tree: "judge-input", path: "source.txt", media_type: "text/plain" }],
        })
        const sourceLocator = { source: "task_artifact_resource" as const, ref: sourcePublication.artifacts[0]! }
        // Every script below is addressed absolutely; the subject workspace is
        // only the directory the shell scorers run in.
        const runtimeSubjectIdentity = {
          resource: sourcePublication.artifacts[0]!,
          trial_task_id: taskID,
          canonical_sha256: "f".repeat(64),
          result: { kind: "terminal_git" as const, commit: "1".repeat(40), tree: "2".repeat(40) },
        }
        const runtimeSubject = {
          identity: runtimeSubjectIdentity,
          workspace: async () => ({ status: "available" as const, directory: project!.path }),
        }
        const materializedSource = await readTaskArtifact({
          authority: { projectID: Instance.project.id, projectDirectory: project.path, taskID },
          read: { locator: sourceLocator, byte_offset: 0, max_bytes: 1, delivery: "materialized_file" },
        })
        expect(path.dirname(materializedSource.chunk.materialized_path!)).toBe(
          ProjectRuntimePaths.taskArtifactReadMaterializationRoot(project.path, taskID),
        )
        expect(await readFile(materializedSource.chunk.materialized_path!, "utf8")).toBe(sourceText)

        const digest = "d".repeat(64)
        const executable = Bun.which("node")!
        const measuredScript = path.join(project.path, "metric-measured.js")
        const parseUnavailableScript = path.join(project.path, "metric-parse-unavailable.js")
        const inactivityScript = path.join(project.path, "metric-inactivity.js")
        await writeFile(
          measuredScript,
          "process.stdout.write('x'.repeat(700));process.stderr.write('y'.repeat(650));let n=0;const t=setInterval(()=>{process.stderr.write('.');if(++n===4){process.stdout.write('7');clearInterval(t)}},40)",
        )
        await writeFile(parseUnavailableScript, "process.stdout.write('not-a-number')")
        await writeFile(inactivityScript, "process.stdout.write('ready');setInterval(()=>{},1000)")
        const common = {
          task_id: taskID,
          scope: "global" as const,
          goal_id: null,
          description: "Frozen scorer observation",
          unit: "ratio",
          direction: "higher_better" as const,
          target: 1,
          floor: 0,
          weight: 1,
          observation_class: "quality" as const,
        }
        const inactivitySpec = registerBaselineSpec({
          ...common,
          name: "inactivity-unavailable",
          evaluator_kind: "shell",
          evaluator_config: {
            scorer_revision: digest,
            workspace_digest: digest,
            executable,
            args: [inactivityScript],
            parse: "exit_code",
            inactivity_timeout_ms: 1_000,
          },
        })
        const measuredSpec = registerBaselineSpec({
          ...common,
          name: "periodic-shell",
          evaluator_kind: "shell",
          evaluator_config: {
            scorer_revision: digest,
            workspace_digest: digest,
            executable,
            args: [measuredScript],
            parse: "stdout_number",
            inactivity_timeout_ms: 3_000,
          },
        })
        const parseUnavailableSpec = registerBaselineSpec({
          ...common,
          name: "parse-unavailable",
          evaluator_kind: "shell",
          evaluator_config: {
            scorer_revision: digest,
            workspace_digest: digest,
            executable,
            args: [parseUnavailableScript],
            parse: "stdout_number",
            inactivity_timeout_ms: 3_000,
          },
        })
        const judgeSpec = registerBaselineSpec({
          ...common,
          name: "streaming-judge",
          evaluator_kind: "judge",
          evaluator_config: {
            scorer_revision: digest,
            provider_id: "test-provider",
            model_id: "test-model",
            inactivity_timeout_ms: 5_000,
            max_evidence_bytes: 65_536,
            criteria: "Score the complete selected evidence",
            rubric: [{ score: 1, label: "complete", anchor: "All evidence is present", passes: true }],
          },
        })
        const invalidJudgeSpec = registerBaselineSpec({
          ...common,
          name: "invalid-streaming-judge",
          evaluator_kind: "judge",
          evaluator_config: {
            scorer_revision: digest,
            provider_id: "test-provider",
            model_id: "test-model",
            inactivity_timeout_ms: 5_000,
            max_evidence_bytes: 65_536,
            criteria: "Reject a non-finite provider response",
            rubric: [{ score: 1, label: "complete", anchor: "All evidence is present", passes: true }],
          },
        })
        const judgeFailureSpec = (name: string) =>
          registerBaselineSpec({
            ...common,
            name,
            evaluator_kind: "judge",
            evaluator_config: {
              scorer_revision: digest,
              provider_id: "test-provider",
              model_id: "test-model",
              inactivity_timeout_ms: 5_000,
              max_evidence_bytes: 65_536,
              criteria: `Record the ${name} typed outcome`,
              rubric: [{ score: 1, label: "complete", anchor: "All evidence is present", passes: true }],
            },
          })
        const inputUnavailableJudgeSpec = judgeFailureSpec("input-unavailable-streaming-judge")
        const inactiveJudgeSpec = judgeFailureSpec("inactive-streaming-judge")
        const providerUnavailableJudgeSpec = judgeFailureSpec("provider-unavailable-streaming-judge")
        const judgeMessages = metricJudgeMessages({
          spec: judgeSpec,
          criteria: "Score the complete selected evidence",
          rubric: [{ score: 1, label: "complete", anchor: "All evidence is present", passes: true }],
          selectedEvidence: [
            {
              locator: sourceLocator,
              mediaType: "text/plain",
              bytes: new TextEncoder().encode(sourceText),
              sha256: sourcePublication.artifacts[0]!.sha256,
            },
          ],
        })
        expect(judgeMessages.map((message) => message.role)).toEqual(["user"])
        expect(JSON.parse(judgeMessages[0]!.content)).toEqual({
          criteria: "Score the complete selected evidence",
          rubric: [{ score: 1, label: "complete", anchor: "All evidence is present", passes: true }],
          selected_evidence: [
            {
              locator: sourceLocator,
              media_type: "text/plain",
              bytes: new TextEncoder().encode(sourceText).byteLength,
              sha256: sourcePublication.artifacts[0]!.sha256,
              content: sourceText,
            },
          ],
        })
        expect(() =>
          metricJudgeMessages({
            spec: { ...judgeSpec, evaluator_config: { ...judgeSpec.evaluator_config, max_evidence_bytes: 1 } },
            criteria: "Score the complete selected evidence",
            rubric: [{ score: 1, label: "complete", anchor: "All evidence is present", passes: true }],
            selectedEvidence: [
              {
                locator: sourceLocator,
                mediaType: "text/plain",
                bytes: new TextEncoder().encode(sourceText),
                sha256: sourcePublication.artifacts[0]!.sha256,
              },
            ],
          }),
        ).toThrow(MetricJudgeInputError)
        const zeroQuerySpec = registerBaselineSpec({
          ...common,
          name: "measured-zero-query",
          evaluator_kind: "query",
          evaluator_config: {
            scorer_revision: digest,
            query: "constant_value",
            value: 0,
          },
        })
        const metricResultQuerySpec = registerBaselineSpec({
          ...common,
          name: "measured-metric-result-query",
          evaluator_kind: "query",
          evaluator_config: {
            scorer_revision: digest,
            query: "metric_result_value",
            metric_spec_id: measuredSpec.id,
            iteration_offset: 0,
            result_column: "raw_value",
          },
        })
        const emptyQuerySpec = registerBaselineSpec({
          ...common,
          name: "unavailable-empty-query",
          evaluator_kind: "query",
          evaluator_config: {
            scorer_revision: digest,
            query: "metric_result_value",
            metric_spec_id: "missing-metric-result",
            iteration_offset: 0,
            result_column: "raw_value",
          },
        })
        const aggregatorSpec = registerBaselineSpec({
          ...common,
          name: "measured-mean-aggregator",
          evaluator_kind: "aggregator",
          evaluator_config: {
            scorer_revision: digest,
            of: [measuredSpec.id, zeroQuerySpec.id],
            op: "mean",
            iteration_offset: 0,
          },
        })
        const cycleSpecIDs = ["metric-cycle-a", "metric-cycle-b"] as const
        const outOfOrderSpecIDs = {
          dependent: "metric-a-out-of-order-dependent",
          source: "metric-z-out-of-order-source",
        } as const
        Database.use((db) =>
          db
            .insert(EngineMetricSpecTable)
            .values(
              [
                {
                  id: outOfOrderSpecIDs.dependent,
                  evaluator_config: {
                    scorer_revision: digest,
                    query: "metric_result_value",
                    metric_spec_id: outOfOrderSpecIDs.source,
                    iteration_offset: 0,
                    result_column: "raw_value",
                  },
                },
                {
                  id: outOfOrderSpecIDs.source,
                  evaluator_config: { scorer_revision: digest, query: "constant_value", value: 0.25 },
                },
                ...cycleSpecIDs.map((id, index) => ({
                  id,
                  evaluator_config: {
                    scorer_revision: digest,
                    query: "metric_result_value",
                    metric_spec_id: cycleSpecIDs[1 - index]!,
                    iteration_offset: 0,
                    result_column: "raw_value",
                  },
                })),
              ].map(({ id, evaluator_config }) => ({
                ...common,
                id,
                name: id,
                evaluator_kind: "query" as const,
                evaluator_config,
                source: "baseline" as const,
                frozen_at: Date.now(),
                created_by: "architect" as const,
              })),
            )
            .run(),
        )

        const dummyVisualReviewID = recordEngineArtifact({
          taskID,
          kind: "expert_output",
          label: "dummy-visual-review-target",
          payload: { seed: true },
        })
        const dummyVisualReviewLocator = exactEngineArtifactLocator({ taskID, artifactID: dummyVisualReviewID })
        const verificationPayload = {
          id: "verification-metric-runtime",
          taskID,
          visualQaSessionID: session.id,
          finalMessageID: "missing-final-message",
          visualReviewLocator: dummyVisualReviewLocator,
          projectRoot: project.path,
          status: "failed" as const,
          summary: "Contract-shaped failed verification",
          requiredReferenceRegions: [],
          referenceComparisonEvidence: [],
          productionBlockerIDs: [],
          contractIssues: ["expected contract issue"],
        }
        const wrongIdentityID = recordEngineArtifact({
          taskID,
          kind: "expert_output",
          label: "same-shaped-visual-payload",
          payload: verificationPayload,
        })
        const wrongIdentityLocator = exactEngineArtifactLocator({ taskID, artifactID: wrongIdentityID })
        const verificationArtifactID = recordEngineArtifact({
          taskID,
          kind: "visual_feedback_verification",
          label: VISUAL_FEEDBACK_VERIFICATION_ARTIFACT_LABEL,
          payload: verificationPayload,
        })
        const verificationLocator = exactEngineArtifactLocator({ taskID, artifactID: verificationArtifactID })
        const prebuiltSpec = registerBaselineSpec({
          ...common,
          name: "exact-prebuilt-identity",
          evaluator_kind: "prebuilt",
          evaluator_config: {
            name: "visual-feedback-verification",
            scorer_revision: digest,
          },
        })

        let judgeSawExactBytes = false
        const outcome = await executeMetrics(
          {
            task_id: taskID,
            iteration: 0,
            selected_evidence_locators: [sourceLocator],
            visual_feedback_verification_artifact_locators: [verificationLocator],
          },
          {
            subject: runtimeSubject,
            taskArtifacts: execution,
            evidenceReader: {
              read: (read) =>
                readTaskArtifact({
                  authority: { projectID: Instance.project.id, projectDirectory: project.path, taskID },
                  read,
                }),
            },
            judge: async function* (request) {
              if (request.spec.id === inputUnavailableJudgeSpec.id)
                throw new MetricJudgeInputError("Selected judge evidence is not readable")
              if (request.spec.id === inactiveJudgeSpec.id)
                throw new MetricJudgeInactivityError("Streaming judge produced no real output")
              if (request.spec.id === providerUnavailableJudgeSpec.id)
                throw new Error("Configured judge provider is unavailable")
              judgeSawExactBytes =
                new TextDecoder("utf-8", { fatal: true }).decode(request.selectedEvidence[0]!.bytes) === sourceText
              yield { type: "rationale_delta", text: "完整证据" }
              yield { type: "rationale_delta", text: "已核验" }
              yield { type: "result", score: request.spec.id === invalidJudgeSpec.id ? Number.NaN : 1 }
            },
          },
        )

        const bySpec = new Map(outcome.results.map((result) => [result.metric_spec_id, result]))
        const measuredAttempt = MetricExecutionEvidence.parse(
          JSON.parse(new TextDecoder().decode(await execution.read(bySpec.get(measuredSpec.id)!.evidence_ref))),
        )
        expect(measuredAttempt).toMatchObject({ schema_version: 2, status: "measured", raw_value: 7 })
        expect(measuredAttempt.subject).toEqual(runtimeSubjectIdentity)
        expect(bySpec.get(measuredSpec.id)).toMatchObject({ raw_value: 7, evidence_fresh: true })
        expect(bySpec.get(parseUnavailableSpec.id)).toMatchObject({
          raw_value: null,
          normalized_value: null,
          met_target: null,
          met_floor: null,
          evidence_fresh: false,
        })
        expect(bySpec.get(inactivitySpec.id)).toMatchObject({ evidence_fresh: false })
        expect(bySpec.get(judgeSpec.id)).toMatchObject({ raw_value: 1, evidence_fresh: true })
        expect(bySpec.get(invalidJudgeSpec.id)).toMatchObject({ raw_value: null, evidence_fresh: false })
        expect(bySpec.get(zeroQuerySpec.id)).toMatchObject({ raw_value: 0, evidence_fresh: true })
        expect(bySpec.get(metricResultQuerySpec.id)).toMatchObject({ raw_value: 7, evidence_fresh: true })
        expect(bySpec.get(emptyQuerySpec.id)).toMatchObject({ raw_value: null, evidence_fresh: false })
        expect(bySpec.get(aggregatorSpec.id)).toMatchObject({ raw_value: 0.5, evidence_fresh: true })
        expect(bySpec.get(outOfOrderSpecIDs.source)).toMatchObject({ raw_value: 0.25, evidence_fresh: true })
        expect(bySpec.get(outOfOrderSpecIDs.dependent)).toMatchObject({ raw_value: 0.25, evidence_fresh: true })
        expect(outcome.results.map((result) => result.metric_spec_id)).toEqual(
          expect.arrayContaining([outOfOrderSpecIDs.source, outOfOrderSpecIDs.dependent]),
        )
        expect(outcome.results.findIndex((result) => result.metric_spec_id === outOfOrderSpecIDs.source)).toBeLessThan(
          outcome.results.findIndex((result) => result.metric_spec_id === outOfOrderSpecIDs.dependent),
        )
        expect(bySpec.get(cycleSpecIDs[0])).toMatchObject({ raw_value: null, evidence_fresh: false })
        expect(bySpec.get(cycleSpecIDs[1])).toMatchObject({ raw_value: null, evidence_fresh: false })
        expect(bySpec.get(prebuiltSpec.id)).toMatchObject({ raw_value: 0, evidence_fresh: true })
        expect(judgeSawExactBytes).toBe(true)
        expect(outcome.unavailable.map((item) => item.reason_code).sort()).toEqual([
          "inactivity_timeout",
          "inactivity_timeout",
          "input_unavailable",
          "input_unavailable",
          "input_unavailable",
          "input_unavailable",
          "parse_failed",
          "parse_failed",
          "provider_unavailable",
        ])

        const measuredResult = bySpec.get(measuredSpec.id)!
        const measuredEvidence = measuredAttempt
        expect(measuredEvidence).toMatchObject({
          status: "measured",
          raw_value: 7,
          selected_evidence: [{ locator: sourceLocator }],
          execution: {
            stdout: { bytes: 701 },
            stderr: { bytes: 654 },
          },
        })
        const measuredResources = await execution.resources({
          snapshot: measuredResult.evidence_ref.snapshot,
          tree: measuredResult.evidence_ref.tree,
        })
        const stdoutRef = measuredResources.find((resource) => resource.path.endsWith("/stdout.bin"))!
        const stderrRef = measuredResources.find((resource) => resource.path.endsWith("/stderr.bin"))!
        expect(new TextDecoder().decode(await execution.read(stdoutRef))).toBe(`${"x".repeat(700)}7`)
        expect(new TextDecoder().decode(await execution.read(stderrRef))).toBe(`${"y".repeat(650)}....`)

        const unavailableEvidence = await Promise.all(
          outcome.unavailable.map(async (item) =>
            MetricExecutionEvidence.parse(
              JSON.parse(new TextDecoder().decode(await execution.read(item.evidence_ref))),
            ),
          ),
        )
        expect(unavailableEvidence.map((item) => item.status)).toEqual([
          "unavailable",
          "unavailable",
          "unavailable",
          "unavailable",
          "unavailable",
          "unavailable",
          "unavailable",
          "unavailable",
          "unavailable",
        ])
        expect(readResultsForIteration(taskID, 0)).toEqual(outcome.results)
        const persistedMeasured = Database.use((db) =>
          db
            .select({ evidence_ref: EngineMetricResultTable.evidence_ref })
            .from(EngineMetricResultTable)
            .where(eq(EngineMetricResultTable.id, measuredResult.id))
            .get(),
        )!
        expect(persistedMeasured.evidence_ref).toBe(canonicalMetricJSON(measuredResult.evidence_ref))

        const wrongIdentityOutcome = await executeMetrics(
          {
            task_id: taskID,
            iteration: 1,
            selected_evidence_locators: [sourceLocator],
            visual_feedback_verification_artifact_locators: [wrongIdentityLocator],
          },
          {
            subject: runtimeSubject,
            taskArtifacts: execution,
            evidenceReader: {
              read: (read) =>
                readTaskArtifact({
                  authority: { projectID: Instance.project.id, projectDirectory: project.path, taskID },
                  read,
                }),
            },
            judge: async function* () {
              yield { type: "rationale_delta", text: "完整证据已核验" }
              yield { type: "result", score: 1 }
            },
          },
        )
        expect(wrongIdentityOutcome.unavailable.find((item) => item.spec_id === prebuiltSpec.id)?.reason_code).toBe(
          "input_unavailable",
        )

        const corruptSourceLocator = {
          source: "task_artifact_resource" as const,
          ref: { ...sourcePublication.artifacts[0]!, sha256: "e".repeat(64) },
        }
        const corruptSelectionOutcome = await executeMetrics(
          {
            task_id: taskID,
            iteration: 2,
            selected_evidence_locators: [corruptSourceLocator],
            visual_feedback_verification_artifact_locators: [verificationLocator],
          },
          {
            subject: runtimeSubject,
            taskArtifacts: execution,
            evidenceReader: {
              read: (read) =>
                readTaskArtifact({
                  authority: { projectID: Instance.project.id, projectDirectory: project.path, taskID },
                  read,
                }),
            },
            judge: async function* () {
              yield { type: "rationale_delta", text: "不应读取损坏证据" }
              yield { type: "result", score: 1 }
            },
          },
        )
        expect(corruptSelectionOutcome.unavailable.map((item) => item.reason_code)).toEqual(
          corruptSelectionOutcome.results.map(() => "selected_evidence_unavailable"),
        )
        const callbackFailure = await runHostCommandWithInactivity({
          executable,
          args: [inactivityScript],
          cwd: project.path,
          inactivityTimeoutMs: 1_000,
          onStdout: () => {
            throw new Error("observer failed")
          },
        })
        expect(callbackFailure.failure).toEqual({
          kind: "output",
          message: "Process output observer failed: observer failed",
        })
        await execution.close()
      },
    })
  }, 120_000)

  test("runs shell scorers only inside the measured subject workspace", async () => {
    project ??= await memoryProject()
    const projectPath = project.path
    await Instance.provide({
      directory: projectPath,
      fn: async () => {
        const session = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "Metric subject",
        })
        const taskID = Identifier.ascending("task")
        const started = Date.now()
        const packageRevision = {
          scope: "built_in" as const,
          projectID: null,
          namespace: "builtin",
          id: "data-analysis",
          version: "2026.08.06.1",
          packageDigest: "a".repeat(64),
        }
        persistTask({
          taskID,
          rootSession: session,
          now: started,
          title: "Metric subject",
          request: "Measure only the subject workspace",
          productPillar: "code",
          source: "test",
          priority: "normal",
          metadata: {},
          projectID: Instance.project.id,
          packageRevision,
          executionCapsuleBinding: await prepareTaskProcessBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: Instance.directory,
            packageRevisionSHA256: packageRevision.packageDigest,
            timeCreated: started,
          }),
        })
        const execution = createTaskArtifactStoreExecution({
          packageToolRef: null,
          kind: "task",
          projectID: Instance.project.id,
          projectDirectory: projectPath,
          taskID,
          taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(projectPath, taskID),
          sessionID: session.id,
          messageID: "message-metric-subject",
          toolCallID: "call-metric-subject",
          toolPartID: "part-metric-subject",
          executionSurface: {},
          owner: {
            kind: "projected-worker",
            expertSquadID: "data-analysis",
            packageRevision,
            agentID: "evaluator",
            projectionHash: "b".repeat(64),
            workerTurnDescriptorID: "descriptor-metric-subject",
            workerTurnDescriptorHash: "c".repeat(64),
          },
        } as unknown as TaskToolExecutionScope)
        const subjectRoot = path.join(projectPath, "measured-subject")
        await mkdir(path.join(subjectRoot, "nested"), { recursive: true })
        await writeFile(path.join(subjectRoot, "subject-marker.txt"), "3")
        await writeFile(path.join(subjectRoot, "nested", "subject-marker.txt"), "5")
        // The evaluating Task's own directory holds a different marker that no
        // scorer may observe.
        await writeFile(path.join(projectPath, "subject-marker.txt"), "9")
        const digest = "d".repeat(64)
        const readMarker = {
          scorer_revision: digest,
          workspace_digest: digest,
          executable: Bun.which("node")!,
          args: ["-e", "process.stdout.write(require('node:fs').readFileSync('subject-marker.txt', 'utf8'))"],
          parse: "stdout_number",
          inactivity_timeout_ms: 30_000,
        }
        const common = {
          task_id: taskID,
          scope: "global" as const,
          goal_id: null,
          description: "Subject marker observation",
          unit: "count",
          direction: "higher_better" as const,
          target: 1,
          floor: 0,
          weight: 1,
          observation_class: "quality" as const,
          evaluator_kind: "shell" as const,
        }
        const rootSpec = registerBaselineSpec({ ...common, name: "subject-root", evaluator_config: readMarker })
        const nestedSpec = registerBaselineSpec({
          ...common,
          name: "subject-nested",
          evaluator_config: { ...readMarker, cwd: "nested" },
        })
        const escapingSpec = registerBaselineSpec({
          ...common,
          name: "subject-absolute-cwd",
          evaluator_config: { ...readMarker, cwd: projectPath },
        })
        const stage = await execution.stage({ trees: ["run-evidence"] })
        await writeFile(path.join(stage.treeDirectories["run-evidence"]!, "run-evidence.json"), "{}")
        const identityResource = (
          await execution.publish(stage, {
            snapshot_kind: "catalog",
            files: [{ tree: "run-evidence", path: "run-evidence.json", media_type: "application/json" }],
          })
        ).artifacts[0]!
        const identity = {
          resource: identityResource,
          trial_task_id: "task-measured-trial",
          canonical_sha256: "f".repeat(64),
          result: { kind: "terminal_git" as const, commit: "1".repeat(40), tree: "2".repeat(40) },
        }
        const evidenceReader = {
          read: (read: Parameters<typeof readTaskArtifact>[0]["read"]) =>
            readTaskArtifact({
              authority: { projectID: Instance.project.id, projectDirectory: projectPath, taskID },
              read,
            }),
        }
        const attempt = async (ref: Parameters<typeof execution.read>[0]) =>
          MetricExecutionEvidence.parse(JSON.parse(new TextDecoder().decode(await execution.read(ref))))

        const available = await executeMetrics(
          { task_id: taskID, iteration: 0, selected_evidence_locators: [] },
          {
            subject: { identity, workspace: async () => ({ status: "available", directory: subjectRoot }) },
            taskArtifacts: execution,
            evidenceReader,
          },
        )
        const measured = new Map(available.results.map((result) => [result.metric_spec_id, result]))
        expect(measured.get(rootSpec.id)).toMatchObject({ raw_value: 3, evidence_fresh: true })
        expect(measured.get(nestedSpec.id)).toMatchObject({ raw_value: 5, evidence_fresh: true })
        expect(measured.get(escapingSpec.id)).toMatchObject({ raw_value: null, evidence_fresh: false })
        expect(available.unavailable.map((item) => [item.spec_id, item.reason_code])).toEqual([
          [escapingSpec.id, "configuration_invalid"],
        ])
        const rootAttempt = await attempt(measured.get(rootSpec.id)!.evidence_ref)
        expect(rootAttempt.subject).toEqual(identity)
        expect(rootAttempt.execution).toMatchObject({ cwd: subjectRoot })
        expect((await attempt(measured.get(nestedSpec.id)!.evidence_ref)).execution).toMatchObject({
          cwd: path.join(subjectRoot, "nested"),
        })
        expect(await attempt(available.unavailable[0]!.evidence_ref)).toMatchObject({
          status: "unavailable",
          reason_code: "configuration_invalid",
          message: `Shell scorer cwd must be a canonical path inside the measured subject workspace, or omitted for its root; received ${JSON.stringify(projectPath)}`,
        })

        const missing = await executeMetrics(
          { task_id: taskID, iteration: 1, selected_evidence_locators: [] },
          {
            subject: {
              identity,
              workspace: async () => ({ status: "unavailable", message: "Subject has no terminal Git result" }),
            },
            taskArtifacts: execution,
            evidenceReader,
          },
        )
        expect(Object.fromEntries(missing.unavailable.map((item) => [item.spec_id, item.reason_code]))).toEqual({
          [rootSpec.id]: "input_unavailable",
          [nestedSpec.id]: "input_unavailable",
          [escapingSpec.id]: "configuration_invalid",
        })
        const missingRoot = missing.unavailable.find((item) => item.spec_id === rootSpec.id)!
        expect(await attempt(missingRoot.evidence_ref)).toMatchObject({
          subject: identity,
          message: "Subject has no terminal Git result",
        })
        await execution.close()
      },
    })
  }, 60_000)
})
