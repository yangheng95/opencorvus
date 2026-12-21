import { afterAll, expect, test } from "bun:test"
import { Config } from "../../src/config/config"
import { EffectiveConfig } from "../../src/config/effective"
import { ExpertSquadPackageManager } from "../../src/expert-squad/manager"
import { PromptProfileResolver } from "../../src/expert-squad/prompt-profile-resolver"
import { Instance } from "../../src/project/instance"
import { memoryDirectory, resetMemoryDatabase } from "../fixture/memory"

afterAll(resetMemoryDatabase)

for (const [id, agentID] of [["review-debug", "review-debug-root-cause-investigator"]] as const) {
  test(`${id} projects its independent causal proof through the general development contract`, async () => {
    await using project = await memoryDirectory()
    await Instance.provide({
      directory: project.path,
      fn: async () => {
        await ExpertSquadPackageManager.installPayloadPackage({
          projectDirectory: project.path,
          id,
          installationScope: "project",
        })
        const config = Config.mergeOverlay(await EffectiveConfig.snapshotCurrent(), { prompt_profile: { active: id } })
        const packageRevision = await PromptProfileResolver.resolveActivePackageRevision({
          projectDirectory: project.path,
          config,
        })
        const scheduler = await PromptProfileResolver.resolveSchedulerCapability({
          projectDirectory: project.path,
          config,
          packageRevision,
        })
        const review = scheduler.virtualWorkflows["review-only"]!
        expect(Object.keys(review.nodes).sort()).toEqual([
          "review-debug-code-reviewer",
          "review-debug-planner",
          agentID,
        ])
        for (const workflow of ["debug-repair", "visual-debug-repair"]) {
          expect(scheduler.virtualWorkflows[workflow]!.nodes["review-debug-repair-implementer"]!.depends_on).toEqual([
            "review-debug-code-reviewer",
            agentID,
          ])
        }
        const worker = await PromptProfileResolver.resolveWorkerCapability({
          projectDirectory: project.path,
          config,
          packageRevision,
          agentID,
        })
        expect(worker.identity).toMatchObject({
          agentID,
          baseRole: "delegated-worker",
          dispatchAdapterID: "delegated_worker",
        })
        expect(worker.builtInToolIDs).toEqual(
          expect.arrayContaining(["read", "bash", "skill", "artifact_read", "artifact_publish"]),
        )
        expect(worker.productionSkills.map((skill) => skill.ref)).toEqual(
          expect.arrayContaining(["review-debug/shared/workflow"]),
        )
        expect(worker.packageRevision).toEqual(packageRevision)
      },
    })
  })
}

for (const [id, workflows] of [
  ["frontend-replica", ["interface-modeling", "source-replica"]],
  ["frontend-innovate", ["delivery"]],
] as const) {
  test(
    id + " projects the published evidence prerequisites for each collaboration example",
    async () => {
      await using project = await memoryDirectory()
      await Instance.provide({
        directory: project.path,
        fn: async () => {
          const projectDirectory = project.path
          await ExpertSquadPackageManager.installPayloadPackage({ projectDirectory, id, installationScope: "project" })
          const config = Config.Info.parse({ prompt_profile: { active: id } })
          const scheduler = await PromptProfileResolver.resolveSchedulerCapability({ projectDirectory, config })
          const modeler =
            id === "frontend-replica" ? "frontend-replica-interface-modeler" : "frontend-innovate-experience-designer"
          for (const workflow of workflows) {
            const { nodes } = scheduler.virtualWorkflows[workflow]!
            expect(nodes[modeler]!.depends_on).toEqual([id + "-source-researcher"])
            if (workflow !== "interface-modeling") expect(nodes[id + "-implementer"]!.depends_on).toEqual([modeler])
          }
          const consumer = await PromptProfileResolver.resolveWorkerCapability({
            projectDirectory,
            config,
            packageRevision: scheduler.packageRevision,
            agentID: modeler,
          })
          expect(consumer.builtInToolIDs).toEqual(expect.arrayContaining(["artifact_read", "artifact_select"]))
          if (id === "frontend-replica") {
            expect(consumer.packageTools.map((tool) => tool.ref)).toContain(
              id + "/" + modeler + "/generate-source-project",
            )
          }
        },
      })
    },
    60_000,
  )
}
