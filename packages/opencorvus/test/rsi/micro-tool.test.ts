import { canonicalToolInputSchema } from "@/provider/tool-execution-input"
import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { CapabilityRules } from "@/capability/rules"
import { resolveSessionExecutionAuthority } from "@/engine/task-session-lineage"
import { Identifier } from "@/id/id"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Session } from "@/session"
import { Snapshot } from "@/snapshot"
import { Tool } from "@/tool/tool"
import { Message } from "@/session/message"
import { createGenomeMicroToolInfo } from "@/rsi/micro-tool-provider"
import { EvalBank, type VerifierSpec } from "@/rsi/eval-bank"
import { verifyMicroTool } from "@/rsi/verifiers/micro-tool"
import { rsiProject } from "./project"

type MicroCheck = Extract<VerifierSpec, { kind: "micro_tool" }>
const categories = ["normal", "normal", "boundary", "domain_error", "holdout"] as const

async function executeCases(check: MicroCheck, code: string, readonly: boolean) {
  const session = await Session.create({ kind: "assistant" })
  const tool = await createGenomeMicroToolInfo({
    spec: {
      id: check.toolID,
      description: "Process a structured value",
      readonly,
      timeout_ms: 15000,
      parameters: { type: "object", required: ["value"], properties: { value: {} } },
    },
    source: "project",
    code,
  }).init()
  const executionAuthority = await resolveSessionExecutionAuthority({
    sessionID: session.id,
    projectID: Instance.project.id,
    expected: { kind: "conversation" },
  })
  const parts: Message.ToolPart[] = []
  const executionSurface = Tool.executionSurface(
    readonly ? [check.toolID] : [check.toolID, "apply_patch"],
    CapabilityRules.fromConfig({ apply_patch: "allow" }),
  )
  for (const { input } of check.cases) {
    const messageID = Identifier.ascending("message")
    const callID = Identifier.ascending("call")
    const result = await tool.execute(input, {
      agent: "coding",
      sessionID: session.id,
      messageID,
      callID,
      executionAuthority,
      executionSurface,
      abort: new AbortController().signal,
      messages: [],
      metadata() {},
    })
    parts.push(
      Message.ToolPart.parse({
        id: Identifier.ascending("part"),
        messageID,
        sessionID: session.id,
        type: "tool",
        tool: check.toolID,
        callID,
        state: { ...result, input, status: "completed", time: { start: 1, end: 2 } },
      }),
    )
  }
  return parts
}

test("a compiled micro tool preserves independent typed receipts through the script worker", async () => {
  await using project = await rsiProject("typed-receipts")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const toolID = "measure_value"
      const cases = [{ value: 4 }, { value: 4 }, false, { error: "outside" }, "42"].map((value, index) => ({
        input: { value },
        expectedOutput: value,
        category: categories[index]!,
        expectedEffects: [],
      }))
      const check: MicroCheck = { kind: "micro_tool", toolID, cases }
      const parts = await executeCases(check, "return args.value", true)
      const receipt = verifyMicroTool(check, parts, [], project.path)
      expect(receipt.pass).toBe(true)
      expect(receipt.cases.map((c) => c.part)).toEqual(parts.map((p) => p.id))
    },
  })
}, 30000)

async function checkPatches(patches: string[], effects: string[][], prepare?: (root: string) => Promise<void>) {
  await using project = await rsiProject("file-effects")
  const workspace = await Instance.provide({
    directory: project.path,
    fn: async () => {
      await fs.writeFile(path.join(project.path, "note.txt"), "initial\n")
      const snapshot = await Snapshot.captureRequired("before")
      return Snapshot.materialize(snapshot, "effects", new AbortController().signal)
    },
  })
  try {
    const check: MicroCheck = {
      kind: "micro_tool",
      toolID: "write_note",
      cases: categories.map((category, value) => ({
        input: { value },
        category,
        expectedOutput: value,
        expectedEffects: effects[value] ?? [],
      })),
    }
    await prepare?.(workspace.root)
    const script = `const patchText = ${JSON.stringify(patches)}[args.value]
      if (patchText) await tools.apply_patch({patchText})
      return args.value`
    const parts = await runOutsideInstanceContext(() =>
      Instance.provide({
        directory: workspace.root,
        fn: () => executeCases(check, script, false),
      }),
    )
    const { diff } = await workspace.finish()
    return { diff, result: verifyMicroTool(check, parts, diff.split("\n"), workspace.root) }
  } finally {
    await workspace.dispose()
  }
}

test("script effects must agree with the final change kind as well as the file name", async () => {
  const { diff, result } = await checkPatches(
    ["*** Begin Patch\n*** Add File: note.txt\n+edited\n*** End Patch"],
    [["A\tnote.txt"]],
    (root) => fs.unlink(path.join(root, "note.txt")),
  )
  expect(diff).toBe("M\tnote.txt")
  expect(result.cases[0]).toMatchObject({ pass: true, observed: ["A\tnote.txt"] })
  expect(result).toMatchObject({ pass: false, workspaceMatches: false })
}, 30000)

test("the frozen diff agrees with a move and a subsequent edit to the new path", async () => {
  const { diff, result } = await checkPatches(
    [
      "*** Begin Patch\n*** Update File: note.txt\n*** Move to: 笔记.txt\n@@\n-initial\n+first\n*** End Patch",
      "*** Begin Patch\n*** Update File: 笔记.txt\n@@\n-first\n+initial\n*** End Patch",
    ],
    [["D\tnote.txt", "A\t笔记.txt"], ["M\t笔记.txt"]],
  )
  expect(diff).toBe("D\tnote.txt\nA\t笔记.txt")
  expect(result).toMatchObject({ pass: true, workspaceMatches: true })
}, 30000)

test("micro-tool registration reports invalid effect records as invalid oracles", () => {
  for (const effect of ["note.txt", "X\tnote.txt", "D\t../note.txt", "A\t/other", "M\ta\nb"]) {
    const cases = categories.map((category, value) => ({
      category,
      input: { value },
      expectedOutput: value,
      expectedEffects: [effect],
    }))
    expect(() => EvalBank.validate({ kind: "micro_tool", toolID: "write_note", cases })).toThrow("invalid_oracle")
  }
})

test("micro-tool provider and executor share nested constraints", async () => {
  const parameters = {
    type: "object",
    additionalProperties: false,
    required: ["mode", "steps", "target"],
    properties: {
      mode: { type: "string", enum: ["plan", "run"] },
      steps: { type: "array", minItems: 1, maxItems: 3, items: { type: "integer", minimum: 2, maximum: 5 } },
      target: {
        type: "object",
        required: ["name"],
        properties: {
          name: { type: "string", minLength: 2, maxLength: 10, pattern: "^[A-Z]+$" },
        },
      },
    },
  }
  const tool = await createGenomeMicroToolInfo({
    spec: { id: "check_run", description: "Check", timeout_ms: 5000, readonly: true, parameters },
    code: "return args",
    source: "project",
  }).init()
  const binding = canonicalToolInputSchema(tool.parameters)
  expect(binding.jsonSchema).toMatchObject(parameters)
  const valid = { mode: "plan", steps: [2, 5], target: { name: "OK" } }
  expect(await binding.validate!(valid)).toMatchObject({ success: true, value: valid })
  const missing = tool.parameters.safeParse({ mode: "run", steps: [3], target: {} })
  expect(missing.error?.issues[0]?.path).toEqual(["target", "name"])
  const parsed = tool.parameters.safeParse({ mode: "other", steps: [1], target: { name: "a" } })
  expect(parsed.error?.issues.map((issue) => issue.path.join("."))).toEqual([
    "mode",
    "steps.0",
    "target.name",
    "target.name",
  ])
})
