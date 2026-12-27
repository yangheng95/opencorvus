import { charter, dossier, values, workflowID } from "./tax-compliance-samples"
import { sourcePackageVersion } from "./capability-grant-fixture"
import { afterAll, describe, expect, test } from "bun:test"
import path from "node:path"
import { EngineArtifactEnvelopeSchema, readExactArtifact, type EngineArtifactLocator } from "@opencorvus-ai/plugin"
import { Config } from "../../src/config/config"
import { persistEstablishedTask as persistTask } from "../fixture/engine-task"
import { prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { ExpertSquadPackageManager } from "../../src/expert-squad/manager"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { ExpertSquadRegistry } from "../../src/expert-squad/registry"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { Session } from "../../src/session"
import { withTaskScopedPluginToolHost } from "../../src/tool/plugin-tool-host"
import type { TaskToolExecutionScope } from "../../src/tool/task-tool-execution-scope"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import {
  TaxComplianceArtifactSchemas,
  parseTaxComplianceArtifact,
  type TaxComplianceArtifactType,
} from "@squads/tax-compliance/lib/tax-compliance/artifacts"
import publishTaxComplianceArtifact from "@squads/tax-compliance/tools/publish-tax-compliance-artifact"

const packageRoot = path.resolve(import.meta.dir, "../../../..", "expert-squads", "builtin", "tax-compliance")
const publisherRef = "tax-compliance/shared/publish-tax-compliance-artifact"
const skillRefs = ["tax-compliance/shared/method", "tax-compliance/shared/workflow"] as const
const roles = {
  "tax-compliance-engagement-planner": "delegated-worker",
  "tax-compliance-authority-researcher": "deep-research",
  "tax-compliance-accounting-controls-analyst": "delegated-worker",
  "tax-compliance-tax-obligation-analyst": "delegated-worker",
  "tax-compliance-remediation-analyst": "delegated-worker",
  "tax-compliance-fact-checker": "fact-check",
  "tax-compliance-report-writer": "build",
} as const
const dependencies = {
  "tax-compliance-engagement-planner": [],
  "tax-compliance-authority-researcher": ["tax-compliance-engagement-planner"],
  "tax-compliance-accounting-controls-analyst": ["tax-compliance-authority-researcher"],
  "tax-compliance-tax-obligation-analyst": ["tax-compliance-authority-researcher"],
  "tax-compliance-remediation-analyst": [
    "tax-compliance-accounting-controls-analyst",
    "tax-compliance-tax-obligation-analyst",
  ],
  "tax-compliance-fact-checker": ["tax-compliance-remediation-analyst"],
  "tax-compliance-report-writer": ["tax-compliance-fact-checker"],
} as const

async function taskProcessBinding(taskID: string, packageDigest: string, timeCreated: number) {
  return prepareDirectoryTaskBinding({
    mode: "native",
    taskID,
    projectID: Instance.project.id,
    rootDirectory: Instance.directory,
    packageRevisionSHA256: packageDigest,
    timeCreated,
  })
}

afterAll(async () => {
  await resetMemoryDatabase()
})

describe("Tax Compliance Expert Squad", () => {
  test("loads the exact self-contained package and complete active projection", async () => {
    const source = await ExpertSquadRegistry.loadSourcePackage(packageRoot)
    expect(source.manifest).toMatchObject({
      schema_version: 2,
      namespace: "builtin",
      id: "tax-compliance",
      name: "Tax Compliance",
      version: sourcePackageVersion(packageRoot),
      product_pillars: ["work"],
    })
    expect([...source.packageSkills.keys()].sort()).toEqual([...skillRefs].sort())
    expect([...source.packageToolBundles.keys()]).toEqual([publisherRef])
    expect(
      Object.fromEntries(
        Object.entries(source.manifest.capability_projection.agents).map(([agentID, projection]) => [
          agentID,
          projection.base_role,
        ]),
      ),
    ).toEqual(roles)
    const workflow = source.manifest.capability_projection.virtual_workflows?.[workflowID]
    if (!workflow) throw new Error(`Missing workflow ${workflowID}`)
    expect(
      Object.fromEntries(
        Object.entries(workflow.nodes).map(
          ([nodeID, node]) => [nodeID, node.depends_on],
        ),
      ),
    ).toEqual(Object.fromEntries(Object.entries(dependencies).map(([id, edges]) => [id, [...edges]])))

    await using project = await memoryDirectory()
    await ExpertSquadPackageManager.importDirectory({
      projectDirectory: project.path,
      sourceDirectory: packageRoot,
      installationScope: "project",
    })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = Config.Info.parse({ prompt_profile: { active: "tax-compliance" } })
        const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: project.path,
          config,
        })
        const projection = await PromptProfileResolver.resolveSkillProjection({
          projectDirectory: project.path,
          config,
        })
        expect(scheduler.expertSquadID).toBe("tax-compliance")
        expect(scheduler.productionSkills.map((entry) => entry.ref)).toEqual([...skillRefs])
        expect(scheduler.virtualWorkflows[workflowID]!.nodes).toEqual(
          Object.fromEntries(
            Object.entries(dependencies).map(([agentID, dependsOn]) => [
              agentID,
              expect.objectContaining({ agent_id: agentID, depends_on: [...dependsOn] }),
            ]),
          ),
        )
        const matrixMembers = [projection.projectedScheduler, ...projection.schedulerOnlyAgents, ...projection.projectedAgents]
        expect(projection.projectedAgentIDs).toEqual(matrixMembers.map((member) => member.identity.agentID).sort())
        expect(projection.projectedToolIDs).toEqual([...new Set(matrixMembers.flatMap((member) => member.projectedToolIDs))].sort())
        for (const [agentID, baseRole] of Object.entries(roles)) {
          const worker = await PromptProfileResolver.resolveWorkerCapability({
            projectDirectory: project.path,
            config,
            agentID,
          })
          expect(worker.identity.baseRole).toBe(baseRole)
          expect(worker.productionSkills.map((entry) => entry.ref)).toEqual([...skillRefs])
          expect(worker.packageTools.map((entry) => entry.ref)).toEqual([publisherRef])
          expect(worker.builtInToolIDs).toEqual(
            expect.arrayContaining(["artifact_search", "artifact_read", "artifact_select", "artifact_snapshot"]),
          )
        }
      },
    })
  })

  test("parses one complete current value for every package Artifact codec", () => {
    expect(Object.keys(values).sort()).toEqual(Object.keys(TaxComplianceArtifactSchemas).sort())
    for (const [artifactType, payload] of Object.entries(values)) {
      expect<unknown>(parseTaxComplianceArtifact(artifactType as TaxComplianceArtifactType, payload)).toEqual(payload)
    }
  })

  test("publishes and consumes an exact typed predecessor in a real Task tool Host", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const loaded = await ExpertSquadRegistry.loadSourcePackage(packageRoot)
        const session = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "Tax Compliance typed Application Binary Interface",
        })
        const taskID = Identifier.ascending("task")
        const started = Date.now()
        persistTask({
          taskID,
          rootSession: session,
          now: started,
          title: "Tax Compliance typed Application Binary Interface",
          request: "Publish a typed tax compliance evidence chain",
          productPillar: "work",
          source: "test",
          priority: "normal",
          metadata: {
            actor: "mission",
            mission: { id: `mission-${Identifier.uuid4First8()}`, session_id: Identifier.ascending("session") },
          },
          projectID: Instance.project.id,
          packageRevision: {
            scope: "project",
            projectID: Instance.project.id,
            namespace: "builtin",
            id: "tax-compliance",
            version: loaded.manifest.version,
            packageDigest: loaded.packageDigest,
          },
          executionCapsuleBinding: await taskProcessBinding(taskID, loaded.packageDigest, started),
        })
        const userMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: started },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
        })
        const toolPartIDs = new Map<string, string>()
        for (const [agentID, suffix] of [
          ["tax-compliance-engagement-planner", "charter"],
          ["tax-compliance-authority-researcher", "dossier"],
        ] as const) {
          const assistantMessage = await Session.updateMessage({
            id: `message-tax-compliance-${suffix}`,
            sessionID: session.id,
            role: "assistant",
            author: agentID,
            time: { created: started },
            parentID: userMessage.id,
            modelID: "test",
            providerID: "test",
            agent: agentID,
            path: { cwd: project.path, root: project.path },
            cost: 0,
            tokens: { input: 0, output: 0, reasoning: 0, total: 0, cache: { read: 0, write: 0 } },
          })
          await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: assistantMessage.id,
            type: "step-start",
          })
          const toolPart = await Session.updatePart({
            id: Identifier.ascending("part"),
            sessionID: session.id,
            messageID: assistantMessage.id,
            type: "tool",
            callID: `call-tax-compliance-${suffix}`,
            tool: publisherRef,
            state: { status: "running", input: {}, time: { start: started + 1 } },
          })
          toolPartIDs.set(suffix, toolPart.id)
        }

        const scope = (agentID: keyof typeof roles, suffix: string): TaskToolExecutionScope => ({
          packageToolRef: publisherRef,
          kind: "task",
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(project.path, taskID),
          sessionID: session.id,
          messageID: `message-tax-compliance-${suffix}`,
          toolCallID: `call-tax-compliance-${suffix}`,
          toolPartID: toolPartIDs.get(suffix)!,
          executionSurface: { toolIDs: [publisherRef], permission: [] },
          owner: {
            kind: "projected-worker",
            expertSquadID: "tax-compliance",
            packageRevision: {
              scope: "project",
              projectID: Instance.project.id,
              namespace: "builtin",
              id: "tax-compliance",
              version: loaded.manifest.version,
              packageDigest: loaded.packageDigest,
            },
            agentID,
            projectionHash: "c".repeat(64),
            workerTurnDescriptorID: `descriptor-tax-compliance-${suffix}`,
            workerTurnDescriptorHash: "d".repeat(64),
          },
        })

        let charterLocator!: EngineArtifactLocator
        await withTaskScopedPluginToolHost(scope("tax-compliance-engagement-planner", "charter"), async (host) => {
          const receipt = JSON.parse(
            await publishTaxComplianceArtifact.execute(
              {
                artifact: {
                  artifact_type: "tax-compliance/engagement-charter",
                  payload: TaxComplianceArtifactSchemas["tax-compliance/engagement-charter"].parse(charter),
                },
                resource_set: null,
                predecessor_artifact_locators: [],
              },
              { host, agent: "tax-compliance-engagement-planner", metadata() {} } as never,
            ),
          ) as { locator: EngineArtifactLocator }
          charterLocator = receipt.locator
        })

        await withTaskScopedPluginToolHost(scope("tax-compliance-authority-researcher", "dossier"), async (host) => {
          const receipt = JSON.parse(
            await publishTaxComplianceArtifact.execute(
              {
                artifact: {
                  artifact_type: "tax-compliance/evidence-dossier",
                  payload: TaxComplianceArtifactSchemas["tax-compliance/evidence-dossier"].parse(dossier),
                },
                resource_set: null,
                predecessor_artifact_locators: [charterLocator],
              },
              { host, agent: "tax-compliance-authority-researcher", metadata() {} } as never,
            ),
          ) as { locator: EngineArtifactLocator }
          const exact = await readExactArtifact(host.engineArtifacts, receipt.locator)
          const envelope = EngineArtifactEnvelopeSchema.parse(JSON.parse(new TextDecoder().decode(exact.bytes)))
          expect(envelope).toMatchObject({
            artifact_type: "tax-compliance/evidence-dossier",
            schema_version: 1,
            payload: dossier,
            source_artifact_locators: [charterLocator],
          })
        })
      },
    })
  })
})
