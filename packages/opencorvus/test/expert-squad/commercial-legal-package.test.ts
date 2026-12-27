import { charter, dossier, values, workflowID } from "./commercial-legal-samples"
import { sourcePackageVersion } from "./capability-grant-fixture"
import { afterAll, describe, expect, spyOn, test } from "bun:test"
import path from "node:path"
import { EngineArtifactEnvelopeSchema, readExactArtifact, type EngineArtifactLocator } from "@opencorvus-ai/plugin"
import { Config } from "../../src/config/config"
import { persistEstablishedTask as persistTask } from "../fixture/engine-task"
import { ExpertSquadPackageManager } from "../../src/expert-squad/manager"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { ExpertSquadRegistry } from "../../src/expert-squad/registry"
import { prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { Session } from "../../src/session"
import { withTaskScopedPluginToolHost } from "../../src/tool/plugin-tool-host"
import type { TaskToolExecutionScope } from "../../src/tool/task-tool-execution-scope"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import {
  CommercialLegalArtifactSchemas,
  parseCommercialLegalArtifact,
  type CommercialLegalArtifactType,
} from "@squads/commercial-legal/lib/commercial-legal/artifacts"
import publishCommercialLegalArtifact from "@squads/commercial-legal/tools/publish-commercial-legal-artifact"

const packageRoot = path.resolve(import.meta.dir, "../../../..", "expert-squads", "builtin", "commercial-legal")
const publisherRef = "commercial-legal/shared/publish-commercial-legal-artifact"
const skillRefs = ["commercial-legal/shared/method", "commercial-legal/shared/workflow"] as const
const roles = {
  "commercial-legal-matter-planner": "delegated-worker",
  "commercial-legal-authority-researcher": "deep-research",
  "commercial-legal-contract-analyst": "delegated-worker",
  "commercial-legal-regulatory-analyst": "delegated-worker",
  "commercial-legal-strategy-counsel": "delegated-worker",
  "commercial-legal-fact-checker": "fact-check",
  "commercial-legal-report-writer": "build",
} as const
const dependencies = {
  "commercial-legal-matter-planner": [],
  "commercial-legal-authority-researcher": ["commercial-legal-matter-planner"],
  "commercial-legal-contract-analyst": ["commercial-legal-authority-researcher"],
  "commercial-legal-regulatory-analyst": ["commercial-legal-authority-researcher"],
  "commercial-legal-strategy-counsel": ["commercial-legal-contract-analyst", "commercial-legal-regulatory-analyst"],
  "commercial-legal-fact-checker": ["commercial-legal-strategy-counsel"],
  "commercial-legal-report-writer": ["commercial-legal-fact-checker"],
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

describe("Commercial Legal Expert Squad", () => {
  test("loads the exact self-contained package and complete active projection", async () => {
    const source = await ExpertSquadRegistry.loadSourcePackage(packageRoot)
    expect(source.manifest).toMatchObject({
      schema_version: 2,
      namespace: "builtin",
      id: "commercial-legal",
      name: "Commercial Legal",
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
        const config = Config.Info.parse({ prompt_profile: { active: "commercial-legal" } })
        const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: project.path,
          config,
        })
        const projection = await PromptProfileResolver.resolveSkillProjection({
          projectDirectory: project.path,
          config,
        })
        expect(scheduler.expertSquadID).toBe("commercial-legal")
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
    expect(Object.keys(values).sort()).toEqual(Object.keys(CommercialLegalArtifactSchemas).sort())
    for (const [artifactType, payload] of Object.entries(values)) {
      expect<unknown>(parseCommercialLegalArtifact(artifactType as CommercialLegalArtifactType, payload)).toEqual(payload)
    }
  })

  test("publishes and consumes an exact typed predecessor in a real Task Host with same-millisecond Parts", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const loaded = await ExpertSquadRegistry.loadSourcePackage(packageRoot)
        const session = Session.prepareRootNext({
          kind: "root",
          directory: Instance.directory,
          title: "Commercial Legal typed Application Binary Interface",
        })
        const taskID = Identifier.ascending("task")
        const started = Date.now()
        persistTask({
          taskID,
          rootSession: session,
          now: started,
          title: "Commercial Legal typed Application Binary Interface",
          request: "Publish a typed commercial legal evidence chain",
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
            id: "commercial-legal",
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
          ["commercial-legal-matter-planner", "charter"],
          ["commercial-legal-authority-researcher", "dossier"],
        ] as const) {
          const assistantMessage = await Session.updateMessage({
            id: `message-commercial-legal-${suffix}`,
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
          using _sameMillisecond = spyOn(Date, "now").mockReturnValue(Date.now())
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
            callID: `call-commercial-legal-${suffix}`,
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
          messageID: `message-commercial-legal-${suffix}`,
          toolCallID: `call-commercial-legal-${suffix}`,
          toolPartID: toolPartIDs.get(suffix)!,
          executionSurface: { toolIDs: [publisherRef], permission: [] },
          owner: {
            kind: "projected-worker",
            expertSquadID: "commercial-legal",
            packageRevision: {
              scope: "project",
              projectID: Instance.project.id,
              namespace: "builtin",
              id: "commercial-legal",
              version: loaded.manifest.version,
              packageDigest: loaded.packageDigest,
            },
            agentID,
            projectionHash: "a".repeat(64),
            workerTurnDescriptorID: `descriptor-commercial-legal-${suffix}`,
            workerTurnDescriptorHash: "b".repeat(64),
          },
        })

        let charterLocator!: EngineArtifactLocator
        await withTaskScopedPluginToolHost(scope("commercial-legal-matter-planner", "charter"), async (host) => {
          const receipt = JSON.parse(
            await publishCommercialLegalArtifact.execute(
              {
                artifact: {
                  artifact_type: "commercial-legal/matter-charter",
                  payload: CommercialLegalArtifactSchemas["commercial-legal/matter-charter"].parse(charter),
                },
                resource_set: null,
                predecessor_artifact_locators: [],
              },
              { host, agent: "commercial-legal-matter-planner", metadata() {} } as never,
            ),
          ) as { locator: EngineArtifactLocator }
          charterLocator = receipt.locator
        })

        await withTaskScopedPluginToolHost(scope("commercial-legal-authority-researcher", "dossier"), async (host) => {
          const receipt = JSON.parse(
            await publishCommercialLegalArtifact.execute(
              {
                artifact: {
                  artifact_type: "commercial-legal/authority-dossier",
                  payload: CommercialLegalArtifactSchemas["commercial-legal/authority-dossier"].parse(dossier),
                },
                resource_set: null,
                predecessor_artifact_locators: [charterLocator],
              },
              { host, agent: "commercial-legal-authority-researcher", metadata() {} } as never,
            ),
          ) as { locator: EngineArtifactLocator }
          const exact = await readExactArtifact(host.engineArtifacts, receipt.locator)
          const envelope = EngineArtifactEnvelopeSchema.parse(JSON.parse(new TextDecoder().decode(exact.bytes)))
          expect(envelope).toMatchObject({
            artifact_type: "commercial-legal/authority-dossier",
            schema_version: 1,
            payload: dossier,
            source_artifact_locators: [charterLocator],
          })
        })
      },
    })
  })
})
