import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance } from "../../src/project/instance"
import { ProjectReplayContext } from "../../src/project/instance-context"
import { PermissionAuthority } from "../../src/permission/authority"
import { Session } from "../../src/session"
import { Snapshot } from "../../src/snapshot"
import { ReplayHarness } from "../../src/rsi/replay-harness"
import { verifyWorkspace } from "../../src/rsi/verifiers/workspace"
import { runFixtureGit } from "../fixture/fixture"
import { rsiProject } from "./project"

test("isolated replay settles host escalation as a durable denial and keeps workspace execution available", async () => {
  await using project = await rsiProject("permission boundary")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const session = await Session.create({ kind: "assistant" })
      const invocation = {
        projectID: Instance.project.id,
        sessionID: session.id,
        messageID: "msg_workspace",
        providerKind: "builtin" as const,
        providerID: "builtin",
        toolName: "bash",
      }
      const args = { command: "echo ready", description: "Print the workspace readiness marker" }
      await ProjectReplayContext.provide(Instance.worktree, crypto.randomUUID(), async () => {
        await expect(
          PermissionAuthority.authorizeAndExecute(
            {
              ...invocation,
              toolCallID: "call_host",
              args: { ...args, sandbox_permissions: "require_escalated", justification: "Request host execution" },
            },
            async () => "host",
          ),
        ).rejects.toBeInstanceOf(PermissionAuthority.RejectedError)
        const allowed = await PermissionAuthority.authorizeAndExecute(
          { ...invocation, toolCallID: "call_workspace", args },
          async () => "workspace",
        )
        expect(allowed).toBe("workspace")
      })
      const history = await PermissionAuthority.history()
      expect(history.find((row) => row.event_type === "denied")).toMatchObject({
        actor_id: "replay-sandbox-policy",
        decision_scope: "invocation",
      })
    },
  })
}, 30000)

test("two isolated indexes materialize one durable tree and check the edited artifact", async () => {
  await using project = await rsiProject("materialize")
  await Instance.provide({
    directory: project.path,
    fn: async () => {
      const content = path.join(project.path, "result.json")
      await fs.writeFile(content, "{}")
      const mixed = "one\r\n$Id: frozen $\ntwo\r\n"
      await fs.appendFile(path.join(project.path, ".gitattributes"), "\n*.txt text ident eol=lf\n")
      await fs.writeFile(path.join(project.path, "mixed.txt"), mixed)
      const frozen = await Snapshot.captureRequired("source")
      await fs.writeFile(content, '{"value":"later"}')
      await Snapshot.captureRequired("later")
      const signal = new AbortController().signal
      const runs = await Promise.allSettled([
        Snapshot.materialize(frozen, "base", signal),
        Snapshot.materialize(frozen, "candidate", signal),
      ])
      try {
        const [base, candidate] = runs
        if (base.status === "rejected") throw base.reason
        if (candidate.status === "rejected") throw candidate.reason
        for (const { root } of [base.value, candidate.value]) {
          expect(await fs.readFile(path.join(root, "mixed.txt"), "utf8")).toBe(mixed)
          expect(await runFixtureGit(root, ["show", "HEAD:result.json"])).toBe("{}")
          expect(await runFixtureGit(root, ["ls-files", "--", "result.json"])).toBe("result.json")
          expect(await runFixtureGit(root, ["log", "--all", "--format=%T"])).toBe(frozen.snapshotTreeOID)
        }
        await fs.writeFile(path.join(candidate.value.root, "result.json"), '{"value":42}')
        expect(await runFixtureGit(candidate.value.root, ["diff", "--name-status", "HEAD"])).toBe("M\tresult.json")
        const receipt = await verifyWorkspace(candidate.value.root, {
          kind: "workspace",
          checkerID: "artifact-content",
          checkerRevision: "1",
          failureRef: "before",
          successRef: "after",
          expectedArtifactRefs: [JSON.stringify({ path: "result.json", format: "json", content: { value: 42 } })],
        })
        expect(receipt.checks).toEqual([{ path: "result.json", pass: true }])
        const result = await candidate.value.finish()
        expect(result.diff).toBe("M\tresult.json")
        expect((await base.value.finish()).finalWorkspaceTreeOID).toBe(frozen.snapshotTreeOID)
        expect(await fs.readFile(content, "utf8")).toBe('{"value":"later"}')
      } finally {
        await Promise.all(runs.map((run) => run.status === "fulfilled" && run.value.dispose()))
      }
    },
  })
}, 30000)
if (process.platform === "win32")
  test("native enforcement reports sandbox_unavailable", () => {
    expect(() => ReplayHarness.assertIsolation(process.cwd())).toThrow("sandbox_unavailable")
  })
