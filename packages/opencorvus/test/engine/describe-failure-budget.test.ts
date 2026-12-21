import { afterEach, expect, test } from "bun:test"
import { describeTask } from "@/engine/describe"
import { recordTaskInfrastructureError } from "@/engine/persist"
import { prepareTaskProcessBinding } from "@/engine/task-execution-capsule-binding"
import { Identifier } from "@/id/id"
import { Instance } from "@/project/instance"
import { Session } from "@/session"
import { persistEstablishedTask } from "../fixture/engine-task"
import { memoryProject, resetMemoryDatabase } from "../fixture/memory"

afterEach(async () => {
  await Instance.disposeAll()
  await resetMemoryDatabase()
})

test("describeTask bounds oversized infrastructure failure reasons while preserving head, tail, and artifact identity", async () => {
  await using project = await memoryProject("describe-failure-budget")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const taskID = Identifier.ascending("task")
      const root = Session.prepareRootNext({
        kind: "root",
        directory: Instance.directory,
        title: "Bounded failure reason projection",
      })
      const now = Date.now()
      const packageRevision = {
        scope: "built_in" as const,
        projectID: null,
        namespace: "builtin",
        id: "base",
        version: "2026.08.09.1",
        packageDigest: "b".repeat(64),
      }
      persistEstablishedTask({
        taskID,
        rootSession: root,
        now,
        title: "Bounded failure reason projection",
        request: "Verify oversized infrastructure stderr does not bloat the orchestrator system prompt",
        productPillar: "code",
        source: "test",
        priority: "normal",
        metadata: { actor: "user" },
        projectID: Instance.project.id,
        packageRevision,
        executionCapsuleBinding: await prepareTaskProcessBinding({
          mode: "native",
          taskID,
          projectID: Instance.project.id,
          rootDirectory: Instance.directory,
          packageRevisionSHA256: packageRevision.packageDigest,
          timeCreated: now,
        }),
      })

      const giantWarning = "warning: in the working copy of 'results/run/attempts.jsonl', LF will be replaced by CRLF\n"
      const giantReason =
        "terminal Build observation failed: git -c failed: " +
        giantWarning.repeat(1_600) +
        "fatal: unable to stat locked checkpoint file"
      const giantArtifactID = recordTaskInfrastructureError({
        taskID,
        component: "build-host-observation",
        operation: "collect-git-workspace",
        reason: giantReason,
        timeCreated: now + 10,
      })

      const shortReason = "ENOENT: restart.stage missing"
      const shortArtifactID = recordTaskInfrastructureError({
        taskID,
        component: "build-host-observation",
        operation: "collect-git-workspace",
        reason: shortReason,
        timeCreated: now + 20,
      })

      const desc = await describeTask(taskID)
      const failures = desc.recent_infrastructure_failures ?? []
      expect(failures).toHaveLength(2)

      const shortDesc = failures.find((item) => item.artifact_id === shortArtifactID)!
      expect(shortDesc.reason).toBe(shortReason)

      const giantDesc = failures.find((item) => item.artifact_id === giantArtifactID)!
      expect(giantDesc.reason.length).toBeLessThanOrEqual(1_100)
      expect(giantDesc.reason).toContain("terminal Build observation failed: git -c failed:")
      expect(giantDesc.reason).toContain("truncated ")
      expect(giantDesc.reason).toContain("fatal: unable to stat locked checkpoint file")
    },
  })
})
