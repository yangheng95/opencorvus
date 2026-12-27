import { samples } from "./sales-strategy-samples"
import { sourcePackageVersion } from "./capability-grant-fixture"
import { afterAll, describe, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import {
  EngineArtifactEnvelopeSchema,
  EngineArtifactLocatorSchema,
  TaskArtifactResourceSetLocatorSchema,
  type EngineArtifactLocator,
} from "@opencorvus-ai/plugin"
import { Config } from "../../src/config/config"
import { prepareDirectoryTaskBinding } from "../fixture/engine-git"
import { persistEstablishedTask as persistTask } from "../fixture/engine-task"
import { ExpertSquadPackageManager } from "../../src/expert-squad/manager"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { ExpertSquadRegistry } from "../../src/expert-squad/registry"
import { Identifier } from "../../src/id/id"
import { Instance } from "../../src/project/instance"
import { ProjectRuntimePaths } from "../../src/project/runtime-paths"
import { Session } from "../../src/session"
import type { TaskToolExecutionScope } from "../../src/tool/task-tool-execution-scope"
import { withTaskScopedPluginToolHost } from "../../src/tool/plugin-tool-host"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"
import {
  SalesStrategyArtifactSchemas,
  type SalesStrategyArtifactType,
} from "@squads/sales-strategy/lib/sales-strategy/artifacts"
import publishSalesStrategyArtifact from "@squads/sales-strategy/tools/publish-sales-strategy-artifact"

const packageRoot = path.resolve(import.meta.dir, "../../../..", "expert-squads", "builtin", "sales-strategy")
const skillRefs = ["sales-strategy/shared/method", "sales-strategy/shared/workflow"]
const publisherRef = "sales-strategy/shared/publish-sales-strategy-artifact"
const dependencies = {
  "sales-strategy-planner": [],
  "sales-customer-researcher": ["sales-strategy-planner"],
  "sales-opportunity-analyst": ["sales-customer-researcher"],
  "sales-positioning-analyst": ["sales-customer-researcher"],
  "sales-strategy-synthesizer": ["sales-opportunity-analyst", "sales-positioning-analyst"],
  "sales-strategy-fact-checker": ["sales-strategy-synthesizer"],
  "sales-playbook-writer": ["sales-strategy-fact-checker"],
} as const

afterAll(async () => {
  await resetMemoryDatabase()
})
describe("Sales Strategy expert squad package", () => {
  test("loads its complete typed package and seven-node parallel workflow", async () => {
    const loaded = await ExpertSquadRegistry.loadSourcePackage(packageRoot)
    expect(loaded.manifest).toMatchObject({
      schema_version: 2,
      namespace: "builtin",
      id: "sales-strategy",
      name: "Sales Strategy & Customer Research",
      version: sourcePackageVersion(packageRoot),
      product_pillars: ["work"],
    })
    expect(Object.keys(loaded.manifest.capability_projection.agents)).toEqual(Object.keys(dependencies))
    expect([...loaded.packageSkills.keys()]).toEqual(skillRefs)
    expect([...loaded.packageToolBundles.keys()]).toEqual([publisherRef])
    const workflow = loaded.manifest.capability_projection.virtual_workflows?.["sales-strategy-playbook"]
    if (!workflow) throw new Error("Missing workflow sales-strategy-playbook")
    expect(Object.fromEntries(Object.entries(workflow.nodes).map(([id, node]) => [id, node.depends_on]))).toEqual(
      Object.fromEntries(Object.entries(dependencies).map(([id, edges]) => [id, [...edges]])),
    )
  })

  test("parses one complete current value for every package Artifact codec", () => {
    expect(
      Object.entries(samples).map(([type, sample]) =>
        SalesStrategyArtifactSchemas[type as SalesStrategyArtifactType].parse(sample),
      ),
    ).toHaveLength(7)
  })

  test("projects the exact workflow, Skills, and typed publisher through the active package", async () => {
    await using project = await memoryDirectory()
    await ExpertSquadPackageManager.importDirectory({
      projectDirectory: project.path,
      sourceDirectory: packageRoot,
      installationScope: "project",
    })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = Config.Info.parse({ prompt_profile: { active: "sales-strategy" } })
        const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: project.path,
          config,
        })
        expect(scheduler.expertSquadID).toBe("sales-strategy")
        expect(scheduler.productionSkills.map((entry) => entry.ref)).toEqual(skillRefs)
        expect(Object.keys(scheduler.virtualWorkflows)).toEqual(["sales-strategy-playbook"])
        for (const agentID of Object.keys(dependencies)) {
          const worker = await PromptProfileResolver.resolveWorkerCapability({
            projectDirectory: project.path,
            config,
            agentID,
          })
          expect(worker.expertSquadID).toBe("sales-strategy")
          // Check installed prompt transport; this does not establish model compliance.
          expect(worker.promptOverlay).toContain("do not call unknown what the inputs show")
          if (agentID.endsWith("fact-checker")) expect(worker.promptOverlay).toContain("never a copy of the target's")
          expect(worker.productionSkills.map((entry) => entry.ref)).toEqual(skillRefs)
          expect(worker.packageTools.map((entry) => entry.ref)).toEqual([publisherRef])
        }
      },
    })
  }, 30_000)

  test("publishes and consumes exact typed predecessor evidence in a real memory Task", async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const loaded = await ExpertSquadRegistry.loadSourcePackage(packageRoot)
        const session = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Sales Strategy typed Artifact chain" })
        const taskID = Identifier.ascending("task")
        const started = Date.now()
        persistTask({
          taskID,
          rootSession: session,
          now: started,
          title: "Sales Strategy typed Artifact chain",
          request: "Publish and consume exact Sales Strategy evidence",
          productPillar: "work",
          source: "test",
          priority: "normal",
          metadata: { actor: "user" },
          projectID: Instance.project.id,
          packageRevision: {
            scope: "project",
            projectID: Instance.project.id,
            namespace: "builtin",
            id: "sales-strategy",
            version: loaded.manifest.version,
            packageDigest: loaded.packageDigest,
          },
          executionCapsuleBinding: await prepareDirectoryTaskBinding({
            mode: "native",
            taskID,
            projectID: Instance.project.id,
            rootDirectory: project.path,
            packageRevisionSHA256: loaded.packageDigest,
            timeCreated: started,
          }),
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
        const assistantMessage = await Session.updateMessage({
          id: Identifier.ascending("message"),
          sessionID: session.id,
          role: "assistant",
          author: "sales-strategy-planner",
          time: { created: started },
          parentID: userMessage.id,
          modelID: "test",
          providerID: "test",
          agent: "sales-strategy-planner",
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
          callID: "call-sales-strategy-chain",
          tool: publisherRef,
          state: { status: "running", input: {}, time: { start: started + 1 } },
        })
        const scope: TaskToolExecutionScope = {
          packageToolRef: publisherRef,
          kind: "task",
          projectID: Instance.project.id,
          projectDirectory: project.path,
          taskID,
          taskRuntimeDirectory: ProjectRuntimePaths.taskRoot(project.path, taskID),
          sessionID: session.id,
          messageID: assistantMessage.id,
          toolCallID: "call-sales-strategy-chain",
          toolPartID: toolPart.id,
          executionSurface: { toolIDs: [publisherRef], permission: [] },
          owner: {
            kind: "projected-worker",
            expertSquadID: "sales-strategy",
            packageRevision: {
              scope: "project",
              projectID: Instance.project.id,
              namespace: "builtin",
              id: "sales-strategy",
              version: loaded.manifest.version,
              packageDigest: loaded.packageDigest,
            },
            agentID: "sales-strategy-planner",
            projectionHash: "a".repeat(64),
            workerTurnDescriptorID: "descriptor-sales-strategy-chain",
            workerTurnDescriptorHash: "b".repeat(64),
          },
        }
        await withTaskScopedPluginToolHost(scope, async (host) => {
          const charterReceipt = JSON.parse(
            await publishSalesStrategyArtifact.execute(
              {
                artifact: {
                  artifact_type: "sales-strategy/research-charter",
                  payload: SalesStrategyArtifactSchemas["sales-strategy/research-charter"].parse(samples["sales-strategy/research-charter"]),
                },
                resource_set: null,
                predecessor_artifact_locators: [],
              },
              { host, agent: scope.owner.agentID } as never,
            ),
          ) as { locator: EngineArtifactLocator }
          ;(scope.owner as { agentID: string }).agentID = "sales-customer-researcher"
          const dossierReceipt = JSON.parse(
            await publishSalesStrategyArtifact.execute(
              {
                artifact: {
                  artifact_type: "sales-strategy/customer-dossier",
                  payload: SalesStrategyArtifactSchemas["sales-strategy/customer-dossier"].parse(samples["sales-strategy/customer-dossier"]),
                },
                resource_set: null,
                predecessor_artifact_locators: [charterReceipt.locator],
              },
              { host, agent: scope.owner.agentID } as never,
            ),
          ) as { locator: EngineArtifactLocator; artifact_sha256: string }
          const dossierRead = await host.engineArtifacts.read({
            locator: dossierReceipt.locator,
            byte_offset: 0,
            max_bytes: 65_536,
            delivery: "inline",
          })
          const dossierEnvelope = EngineArtifactEnvelopeSchema.parse(JSON.parse(dossierRead.chunk.text!))
          expect(dossierEnvelope).toMatchObject({
            artifact_type: "sales-strategy/customer-dossier",
            schema_version: 1,
            payload: SalesStrategyArtifactSchemas["sales-strategy/customer-dossier"].parse(samples["sales-strategy/customer-dossier"]),
            source_artifact_locators: [charterReceipt.locator],
            producer: {
              owner_kind: "projected-worker",
              expert_squad_id: "sales-strategy",
              agent_id: "sales-customer-researcher",
            },
          })

          const publish = async (
            artifactType: keyof typeof samples,
            producer: keyof typeof dependencies,
            sources: EngineArtifactLocator[],
            resourceSet: ReturnType<typeof TaskArtifactResourceSetLocatorSchema.parse> | null = null,
          ) => {
            ;(scope.owner as { agentID: string }).agentID = producer
            return JSON.parse(
              await publishSalesStrategyArtifact.execute(
                {
                  artifact: { artifact_type: artifactType, payload: samples[artifactType] } as never,
                  resource_set: resourceSet,
                  predecessor_artifact_locators: sources,
                },
                { host, agent: scope.owner.agentID } as never,
              ),
            ) as { locator: EngineArtifactLocator; artifact_sha256: string }
          }
          const performanceReceipt = await publish("sales-strategy/opportunity-analysis", "sales-opportunity-analyst", [
            dossierReceipt.locator,
          ])
          const segmentReceipt = await publish("sales-strategy/positioning-analysis", "sales-positioning-analyst", [
            dossierReceipt.locator,
          ])
          const insightReceipt = await publish("sales-strategy/strategy-brief", "sales-strategy-synthesizer", [
            performanceReceipt.locator,
            segmentReceipt.locator,
          ])
          const auditReceipt = await publish("sales-strategy/audit", "sales-strategy-fact-checker", [
            insightReceipt.locator,
          ])
          const stage = await host.taskArtifacts.stage({ trees: ["sales-strategy-delivery"] })
          await mkdir(path.join(stage.treeDirectories["sales-strategy-delivery"]!, "artifacts/sales-strategy"), { recursive: true })
          await writeFile(
            path.join(stage.treeDirectories["sales-strategy-delivery"]!, "artifacts/sales-strategy/playbook.md"),
            "# Sales Strategy Playbook\n",
          )
          const publication = await host.taskArtifacts.publish(stage, {
            snapshot_kind: "catalog",
            files: [{ tree: "sales-strategy-delivery", path: "artifacts/sales-strategy/playbook.md", media_type: "text/markdown" }],
          })
          const resourceSet = TaskArtifactResourceSetLocatorSchema.parse({
            snapshot: publication.snapshot,
            tree: "sales-strategy-delivery",
          })
          const playbookSources = [
            charterReceipt.locator,
            dossierReceipt.locator,
            performanceReceipt.locator,
            segmentReceipt.locator,
            insightReceipt.locator,
            auditReceipt.locator,
          ]
          const playbookReceipt = await publish(
            "sales-strategy/playbook",
            "sales-playbook-writer",
            playbookSources,
            resourceSet,
          )
          const playbookRead = await host.engineArtifacts.read({
            locator: playbookReceipt.locator,
            byte_offset: 0,
            max_bytes: 65_536,
            delivery: "inline",
          })
          const playbookEnvelope = EngineArtifactEnvelopeSchema.parse(JSON.parse(playbookRead.chunk.text!))
          expect(playbookEnvelope.resources.map((resource) => resource.path)).toEqual(["artifacts/sales-strategy/playbook.md"])
          expect(
            playbookEnvelope.source_artifact_locators.map((locator) => EngineArtifactLocatorSchema.parse(locator)).sort((left, right) =>
              left.artifact_id.localeCompare(right.artifact_id),
            ),
          ).toEqual([...playbookSources].sort((left, right) => left.artifact_id.localeCompare(right.artifact_id)))
          expect(playbookEnvelope.producer).toMatchObject({
            owner_kind: "projected-worker",
            expert_squad_id: "sales-strategy",
            agent_id: "sales-playbook-writer",
          })
        })
      },
    })
  }, 30_000)
})
