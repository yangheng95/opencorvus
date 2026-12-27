import { expect, test } from "bun:test"
import { MetricScorerAuthoringSpecSchema, ShellMetricEvaluatorConfigSchema } from "../src/metric-evaluation.js"

const config = {
  workspace_digest: "b".repeat(64),
  executable: process.execPath,
  args: ["-e", "console.log('score=17')"],
  inactivity_timeout_ms: 5000,
}
const author = {
  schema_version: 1, scorer_id: "score", evaluator_kind: "shell", description: "Score", unit: "points",
  direction: "higher_better", target: 20, floor: 0, weight: 1, observation_class: "quality",
}

test("shell scorers parse exit, numeric and capture strategies at both boundaries", async () => {
  for (const parse of ["exit_code", "stdout_number", "stdout_pattern"] as const) {
    const input = { ...config, parse, ...(parse === "stdout_pattern" ? { pattern: "score=(\\d+)" } : {}) }
    const frozen = { ...input, scorer_revision: "a".repeat(64) }
    expect(ShellMetricEvaluatorConfigSchema.parse(frozen)).toEqual(frozen)
    expect(MetricScorerAuthoringSpecSchema.parse({ ...author, evaluator_config: input }).evaluator_config).toEqual(input)
    if (input.pattern) {
      const result = Bun.spawn([input.executable, ...input.args], { stdout: "pipe" })
      const text = await new Response(result.stdout).text()
      expect(await result.exited).toBe(0)
      expect(Number(new RegExp(input.pattern).exec(text)?.[1])).toBe(17)
    }
  }
})

test("invalid capture expressions identify the pattern field", () => {
  for (const pattern of [undefined, "", "("]) {
    const input = { ...config, parse: "stdout_pattern", pattern }
    const frozen = ShellMetricEvaluatorConfigSchema.safeParse({ ...input, scorer_revision: "a".repeat(64) })
    const authored = MetricScorerAuthoringSpecSchema.safeParse({ ...author, evaluator_config: input })
    expect(frozen.error?.issues[0]?.path).toEqual(["pattern"])
    expect(authored.error?.issues[0]?.path).toEqual(["evaluator_config", "pattern"])
  }
})
