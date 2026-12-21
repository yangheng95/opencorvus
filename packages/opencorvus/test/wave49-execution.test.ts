import { expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import { DIRECTORY_REFERENCE_MIME } from "@opencorvus-ai/transport-protocol"
import { tmpdir } from "./fixture/fixture"
import { Session } from "@/session"
import { getUsage } from "@/session/usage-cost"
import { AttachmentStore } from "@/storage/attachment-store"
import { parseAttachmentName } from "@/storage/attachment-names"
import { TASK_INFRASTRUCTURE_INGRESS_BUDGET } from "@/engine/task-root-ingress-delivery"
import { TASK_INFRASTRUCTURE_INGRESS_BUDGET as recoveryBudget } from "@/engine/task-ingress-budget"
import { builtInGlobalTools } from "@/tool/global-tools"
import { RunScriptTool } from "@/tool/registry"
import { PanelLeafTools } from "@/tool/panel"
import { DelegateAgentTool } from "@/tool/delegate-agent"
import { ContinuousGoalTools } from "@/tool/continuous-goal"
import { BashTool } from "@/tool/bash"
import { ProcessTool } from "@/tool/process"
import { MemoryTool } from "@/tool/memory"
import { SchedulerMessageTool } from "@/tool/scheduler-message"
import { BrowserPreviewTool } from "@/tool/browser-preview"

// A regular Bun process deliberately starts outside the test preload.
async function cold(args: string[], directory: string) {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: import.meta.dir + "/..",
    env: { ...process.env, OPENCORVUS_RUNTIME_PROFILE: "cli-minimal", WAVE49_PROJECT: directory },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [code, out, error] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  if (code !== 0) throw new Error(`Cold execution failed (${code}): ${error}`)
  return JSON.parse(out.trim())
}

test("a fresh configuration command validates the selected project", async () => {
  await using project = await tmpdir({ git: true })
  expect(
    await cold(["src/index.ts", "config", "validate", "--dir", project.path, "--json"], project.path),
  ).toMatchObject({ valid: true, scope: "effective" })
}, 120_000)

test("a fresh server serves global health and prepares its execution dependencies", async () => {
  const result = await cold(
    [
      "--eval",
      `
    const { Server } = await import("./src/server/server")
    const { sessionExecution } = await import("./src/application/execution")
    const driver = await sessionExecution.get().harness()
    const response = await Server.App().request("/global/health")
    console.log(JSON.stringify({ health: await response.json(), harness: typeof driver.open }))
  `,
    ],
    "",
  )
  expect(result).toMatchObject({ health: { healthy: true }, harness: "function" })
}, 120_000)

test("independent execution initializes an isolated project and commits a fork", async () => {
  await using project = await tmpdir({ git: true })
  const result = await cold(
    [
      "--eval",
      `
    const { runWithInitializedIndependentProject } = await import("./src/project/independent-project-owner")
    const { Instance } = await import("./src/project/instance")
    const { Session } = await import("./src/session")
    const { Database } = await import("./src/storage/db")
    try {
      await runWithInitializedIndependentProject({ directory: process.env.WAVE49_PROJECT, fn: async () => {
        const source = await Session.create({ kind: "assistant", title: "Original" })
        const copy = await Session.fork({ sessionID: source.id, title: "Branch" })
        const persisted = await Session.get(copy.id)
        console.log(JSON.stringify({ title: persisted.title, project: persisted.projectID === Instance.project.id,
          source: Session.forkLineage(persisted.metadata)?.sourceSessionID === source.id }))
      } })
    } finally {
      await Instance.disposeAll()
      Database.close()
    }
  `,
    ],
    project.path,
  )
  expect(result).toMatchObject({ title: "Branch", project: true, source: true })
}, 120_000)

test("the global surface directly supplies the composed definitions and panel leaves", async () => {
  const tools = await builtInGlobalTools(RunScriptTool)
  for (const definition of [
    DelegateAgentTool,
    BashTool,
    ProcessTool,
    MemoryTool,
    BrowserPreviewTool,
    SchedulerMessageTool,
    ...ContinuousGoalTools,
    ...PanelLeafTools,
  ]) {
    expect(tools.find((tool) => tool.id === definition.id)).toBe(definition)
  }
}, 60_000)

test("published and staged compound names identify the original resource", () => {
  for (const [mime, suffix] of [
    [DIRECTORY_REFERENCE_MIME, "directory.json"],
    ["application/vnd.opencorvus.work-artifact-validation-receipt+json", "work-artifact-receipt.json"],
  ] as const) {
    const { name, reference } = AttachmentStore.describe("project", Buffer.from("resource"), mime)
    expect(name).toBe(`${reference.sha}.${suffix}`)
    expect(parseAttachmentName(name)).toEqual({ canonical: name, sha: reference.sha, staging: false })
    expect(parseAttachmentName(`.${name}.staging-${randomUUID()}.metadata.json`)).toEqual({
      canonical: name,
      sha: reference.sha,
      staging: true,
    })
  }
})

test("Session billing and dispatch recovery use the extracted owners", () => {
  expect(Session.getUsage).toBe(getUsage)
  expect(TASK_INFRASTRUCTURE_INGRESS_BUDGET).toBe(recoveryBudget)
})
