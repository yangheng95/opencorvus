import { Tool } from "@/tool/tool"
import { samples } from "./omnichannel-distribution-samples"
import { sourcePackageVersion } from "./capability-grant-fixture"
import { afterAll, describe, expect, test } from "bun:test"
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Config } from "../../src/config/config"
import { persistEstablishedTask as persistTask } from "../fixture/engine-task"
import { prepareDirectoryTaskBinding } from "../fixture/engine-git"
import {
  EngineArtifactEnvelopeSchema,
  TaskArtifactResourceSetLocatorSchema,
  type EngineArtifactLocator,
} from "@opencorvus-ai/plugin"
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
  OMNICHANNEL_SCHEMA_VERSION,
  OmnichannelArtifactSchemas,
} from "@squads/omnichannel-distribution/lib/omnichannel-distribution/artifacts"
import publishOmnichannelArtifact from "@squads/omnichannel-distribution/tools/publish-omnichannel-artifact"

const packageRoot = path.resolve(import.meta.dir, "../../../..", "expert-squads", "builtin", "omnichannel-distribution")
const skillRefs = [
  "omnichannel-distribution/shared/acceptance",
  "omnichannel-distribution/shared/method",
  "omnichannel-distribution/shared/workflow",
]
const publisherRef = "omnichannel-distribution/shared/publish-omnichannel-artifact"
const dependencies = {
  "distribution-brief-planner": [],
  "channel-spec-researcher": ["distribution-brief-planner"],
  "rights-compliance-analyst": ["distribution-brief-planner"],
  "channel-adaptation-producer": ["channel-spec-researcher", "rights-compliance-analyst"],
  "distribution-measurement-planner": ["channel-spec-researcher", "rights-compliance-analyst"],
  "distribution-plan-synthesizer": ["channel-adaptation-producer", "distribution-measurement-planner"],
  "distribution-readiness-reviewer": ["distribution-plan-synthesizer"],
  "omnichannel-delivery-owner": ["distribution-readiness-reviewer"],
} as const

afterAll(async () => {
  await resetMemoryDatabase()
})

describe("Omnichannel Distribution Expert Squad package", () => {
  test("loads the complete package and parses every current Artifact value", async () => {
    const loaded = await ExpertSquadRegistry.loadSourcePackage(packageRoot)
    expect(loaded.manifest).toMatchObject({
      schema_version: 2,
      namespace: "builtin",
      id: "omnichannel-distribution",
      name: "Omnichannel Distribution",
      version: sourcePackageVersion(packageRoot),
      product_pillars: ["work"],
    })
    expect(Object.keys(loaded.manifest.capability_projection.agents)).toEqual(Object.keys(dependencies))
    expect([...loaded.packageSkills.keys()]).toEqual(skillRefs)
    expect([...loaded.packageToolBundles.keys()]).toEqual([publisherRef])
    const workflow = loaded.manifest.capability_projection.virtual_workflows?.["omnichannel-delivery-pack"]
    if (!workflow) throw new Error("Expected the declared virtual workflow")
    expect(Object.fromEntries(Object.entries(workflow.nodes).map(([id, node]) => [id, node.depends_on]))).toEqual(
      Object.fromEntries(Object.entries(dependencies).map(([id, edges]) => [id, [...edges]])),
    )
    expect(workflow.nodes["distribution-readiness-reviewer"]!.depends_on).toEqual(["distribution-plan-synthesizer"])
    expect(loaded.manifest.capability_projection.agents["omnichannel-delivery-owner"]!.base_role).toBe("build")

    for (const [type, schema] of Object.entries(OmnichannelArtifactSchemas)) {
      expect<unknown>(schema.parse(samples[type as keyof typeof samples])).toEqual(samples[type as keyof typeof samples])
    }
  })

  test("projects the package and publishes a typed producer-to-consumer chain", async () => {
    await using project = await memoryDirectory()
    await ExpertSquadPackageManager.importDirectory({
      projectDirectory: project.path,
      sourceDirectory: packageRoot,
      installationScope: "project",
    })
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        const config = Config.Info.parse({ prompt_profile: { active: "omnichannel-distribution" } })
        const revision = await PromptProfileResolver.resolveActivePackageRevision({
          projectDirectory: project.path,
          config,
        })
        const schedulerCapability = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: project.path,
          config,
          packageRevision: revision,
        })
        expect(schedulerCapability.productionSkills.map((skill) => skill.ref)).toEqual(skillRefs)
        expect(Object.keys(schedulerCapability.virtualWorkflows)).toEqual(["omnichannel-delivery-pack"])
        for (const agentID of Object.keys(dependencies)) {
          const worker = await PromptProfileResolver.resolveWorkerCapability({
            projectDirectory: project.path,
            config,
            packageRevision: revision,
            agentID,
          })
          expect(worker.productionSkills.map((skill) => skill.ref)).toEqual(skillRefs)
          expect(worker.packageTools.map((tool) => tool.ref)).toEqual([publisherRef])
        }

        const session = Session.prepareRootNext({ kind: "root", directory: Instance.directory, title: "Omnichannel typed chain" })
        const taskID = Identifier.ascending("task")
        const started = Date.now()
        const binding = await prepareDirectoryTaskBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: Instance.directory,
          packageRevisionSHA256: revision.packageDigest,
          timeCreated: started,
        })
        persistTask({
          taskID,
          rootSession: session,
          now: started,
          title: "Omnichannel typed chain",
          request: "Publish exact distribution evidence",
          productPillar: "work",
          source: "test",
          priority: "normal",
          metadata: {
            actor: "mission",
            mission: { id: `mission-${Identifier.uuid4First8()}`, session_id: Identifier.ascending("session") },
          },
          projectID: Instance.project.id,
          packageRevision: revision,
          executionCapsuleBinding: binding,
        })
        await Session.updateMessage({
          id: "message-omnichannel-user",
          sessionID: session.id,
          role: "user",
          author: "user",
          time: { created: started },
          agent: "user",
          model: { providerID: "test", modelID: "test" },
        })
        const assistantMessage = await Session.updateMessage({
          id: "message-omnichannel-publisher",
          sessionID: session.id,
          role: "assistant",
          author: "channel-spec-researcher",
          time: { created: started },
          parentID: "message-omnichannel-user",
          modelID: "test",
          providerID: "test",
          agent: "channel-spec-researcher",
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
          callID: "call-omnichannel-publisher",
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
          messageID: "message-omnichannel-publisher",
          toolCallID: "call-omnichannel-publisher",
          toolPartID: toolPart.id,
          executionSurface: Tool.executionSurface([publisherRef], []),
          owner: {
            kind: "projected-worker",
            expertSquadID: "omnichannel-distribution",
            packageRevision: revision,
            agentID: "channel-spec-researcher",
            projectionHash: "c".repeat(64),
            workerTurnDescriptorID: "descriptor-omnichannel-publisher",
            workerTurnDescriptorHash: "d".repeat(64),
          },
        }

        await withTaskScopedPluginToolHost(scope, async (host) => {
          const publish = async (
            artifactType: keyof typeof samples,
            producer: keyof typeof dependencies,
            sources: EngineArtifactLocator[] = [],
            resourceSet: ReturnType<typeof TaskArtifactResourceSetLocatorSchema.parse> | null = null,
          ) => {
            ;(scope.owner as { agentID: string }).agentID = producer
            return JSON.parse(
              await publishOmnichannelArtifact.execute(
                {
                  artifact: { artifact_type: artifactType, payload: samples[artifactType] } as never,
                  resource_set: resourceSet,
                  predecessor_artifact_locators: sources,
                },
                { host, agent: producer, metadata: () => {} } as never,
              ),
            ) as { locator: EngineArtifactLocator; artifact_sha256: string }
          }

          const briefReceipt = await publish("omnichannel-distribution/campaign-brief", "distribution-brief-planner")
          const channelReceipt = await publish(
            "omnichannel-distribution/channel-spec-dossier",
            "channel-spec-researcher",
            [briefReceipt.locator],
          )
          const complianceReceipt = await publish(
            "omnichannel-distribution/rights-compliance-matrix",
            "rights-compliance-analyst",
            [briefReceipt.locator],
          )
          const channelPackReceipt = await publish(
            "omnichannel-distribution/channel-pack",
            "channel-adaptation-producer",
            [channelReceipt.locator, complianceReceipt.locator],
          )
          const measurementReceipt = await publish(
            "omnichannel-distribution/measurement-plan",
            "distribution-measurement-planner",
            [channelReceipt.locator, complianceReceipt.locator],
          )
          const planReceipt = await publish(
            "omnichannel-distribution/distribution-plan",
            "distribution-plan-synthesizer",
            [channelPackReceipt.locator, measurementReceipt.locator],
          )
          const reviewReceipt = await publish(
            "omnichannel-distribution/readiness-review",
            "distribution-readiness-reviewer",
            [planReceipt.locator],
          )
          const channelRead = await host.engineArtifacts.read({
            locator: channelReceipt.locator,
            byte_offset: 0,
            max_bytes: 65_536,
            delivery: "inline",
          })
          const envelope = EngineArtifactEnvelopeSchema.parse(JSON.parse(channelRead.chunk.text!))
          expect(envelope).toMatchObject({
            artifact_type: "omnichannel-distribution/channel-spec-dossier",
            schema_version: OMNICHANNEL_SCHEMA_VERSION,
            payload: samples["omnichannel-distribution/channel-spec-dossier"],
            source_artifact_locators: [briefReceipt.locator],
          })

          const stage = await host.taskArtifacts.stage({ trees: ["omnichannel-delivery"] })
          await mkdir(path.join(stage.treeDirectories["omnichannel-delivery"]!, "artifacts/omnichannel-distribution"), { recursive: true })
          for (const channel of samples["omnichannel-distribution/delivery"].channel_directories) {
            const directory = path.join(stage.treeDirectories["omnichannel-delivery"]!, "artifacts/omnichannel-distribution", channel)
            await mkdir(directory)
            await writeFile(path.join(directory, "copy.md"), `# ${channel}`)
          }
          await writeFile(
            path.join(stage.treeDirectories["omnichannel-delivery"]!, "artifacts/omnichannel-distribution/README.md"),
            "# Prepared distribution bundle\n",
          )
          await writeFile(
            path.join(stage.treeDirectories["omnichannel-delivery"]!, "artifacts/omnichannel-distribution/manifest.json"),
            JSON.stringify(samples["omnichannel-distribution/delivery"]),
          )
          await writeFile(
            path.join(stage.treeDirectories["omnichannel-delivery"]!, "artifacts/omnichannel-distribution/schedule.csv"),
            "channel,timing\nblog,Day 1\nlinkedin,Day 2\n",
          )
          const publication = await host.taskArtifacts.publish(stage, {
            snapshot_kind: "catalog",
            files: [
              { tree: "omnichannel-delivery", path: "artifacts/omnichannel-distribution/README.md", media_type: "text/markdown" },
              { tree: "omnichannel-delivery", path: "artifacts/omnichannel-distribution/blog/copy.md", media_type: "text/markdown" },
              { tree: "omnichannel-delivery", path: "artifacts/omnichannel-distribution/linkedin/copy.md", media_type: "text/markdown" },
              { tree: "omnichannel-delivery", path: "artifacts/omnichannel-distribution/manifest.json", media_type: "application/json" },
              { tree: "omnichannel-delivery", path: "artifacts/omnichannel-distribution/schedule.csv", media_type: "text/csv" },
            ],
          })
          const resourceSet = TaskArtifactResourceSetLocatorSchema.parse({
            snapshot: publication.snapshot,
            tree: "omnichannel-delivery",
          })
          const deliverySources = [
            briefReceipt.locator,
            channelReceipt.locator,
            complianceReceipt.locator,
            channelPackReceipt.locator,
            measurementReceipt.locator,
            planReceipt.locator,
            reviewReceipt.locator,
          ]
          const deliveryReceipt = await publish(
            "omnichannel-distribution/delivery",
            "omnichannel-delivery-owner",
            deliverySources,
            resourceSet,
          )
          const deliveryRead = await host.engineArtifacts.read({
            locator: deliveryReceipt.locator,
            byte_offset: 0,
            max_bytes: 65_536,
            delivery: "inline",
          })
          const deliveryEnvelope = EngineArtifactEnvelopeSchema.parse(JSON.parse(deliveryRead.chunk.text!))
          expect(deliveryEnvelope.resources.map((resource) => resource.path)).toEqual([
            "artifacts/omnichannel-distribution/README.md",
            "artifacts/omnichannel-distribution/blog/copy.md",
            "artifacts/omnichannel-distribution/linkedin/copy.md",
            "artifacts/omnichannel-distribution/manifest.json",
            "artifacts/omnichannel-distribution/schedule.csv",
          ])
          expect(
            [...deliveryEnvelope.source_artifact_locators].sort((left, right) => {
              if (!("artifact_id" in left && "artifact_id" in right)) throw new Error("Expected artifact locators")
              return left.artifact_id.localeCompare(right.artifact_id)
            }),
          ).toEqual([...deliverySources].sort((left, right) => left.artifact_id.localeCompare(right.artifact_id)))
        })
      },
    })
  })
})
