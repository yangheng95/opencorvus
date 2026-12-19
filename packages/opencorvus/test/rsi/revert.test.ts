import { expect, test } from "bun:test"
import { resetMemoryDatabase } from "../fixture/memory"
import { Database, sql } from "../../src/storage/db"
import { GenomeRepository, createGitCommitPlumbing } from "../../src/rsi/genome-repo"
import { RsiOperationStore as Store } from "../../src/rsi/operation-store"
import { GatewayRsiDaemon as Daemon } from "../../src/rsi/gateway-daemon"
import { createRsiRoutes } from "../../src/server/routes/rsi"
import { threeWayApply } from "../../src/rsi/revert"
test("a skill and its required tool form one dependency closure", () => {
  const b = new Map([
    ["micro-tools/inspect_doc.json", JSON.stringify({ id: "inspect_doc", description: "Inspect", readonly: true })],
    ["micro-tools/inspect_doc.ts", "return args"],
  ])
  const c = new Map(b).set(
    "skills/audit/SKILL.md",
    "---\nname: audit\ndescription: Audit\nrequired_tools: [inspect_doc]\n---\nInspect",
  )
  expect(() => threeWayApply(new Map(), { id: "B", tree: b }, [{ id: "C", tree: c }])).toThrow(
    "revert_dependency_conflict",
  )
})
test("non-head rollback conflicts, disjoint inverse creates a candidate based on C, overlapping D reports affected assets", async () => {
  await Daemon.stop()
  await resetMemoryDatabase()
  Store.start()
  const scope = { scope: "global", projectID: null } as const
  const a = await GenomeRepository.ensureInitialized(scope)
  const add = (id: string, tree: Map<string, string>) => {
    const prior = GenomeRepository.getPointerSync("global")!.deployment
    const sha = createGitCommitPlumbing({
      repoDir: a.repoPath,
      tree,
      parentCommits: prior.commitSha === "factory" ? [] : [prior.commitSha],
      message: id,
    })
    Database.immediateTransaction((db) => {
      db.run(
        sql`INSERT INTO rsi_operation(id,scope_key,correlation_id,idem,kind,request,state,phase,commit_sha,due_ms,created_ms,updated_ms) VALUES(${id},'global',${id},${id},'import','{}','activated','import',${sha},1,1,1)`,
      )
      db.run(sql`INSERT INTO rsi_activation VALUES(${id},'global',${sha},${prior.activationID},NULL)`)
      db.run(sql`UPDATE rsi_genome_pointer SET active_id=${id},rev=rev+1 WHERE scope_key='global'`)
    })
    return GenomeRepository.getPointerSync("global")!.deployment
  }
  const changed = "prompts/modes/memory.txt",
    other = "prompts/system.txt"
  const tree = new Map([[changed, "B"]])
  const b = add("B", tree),
    c = add("C", tree.set(other, "C"))
  const api = createRsiRoutes("global")
  const submit = (route: string, body: object) =>
    api.request(route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...scope, reason: "undo", idempotencyKey: crypto.randomUUID(), ...body }),
    })
  const stale = await submit("/rollback", { expected: b, targetActivationID: a.deployment.activationID })
  expect(stale.status).toBe(409)
  expect(await stale.json()).toMatchObject({ error: { code: "generation_not_head", actual: c } })
  const response = await submit("/revert", { expected: c, revertedActivationID: "B" })
  expect(response.status).toBe(202)
  const job = (await response.json()) as { operationID: string }
  const deadline = Date.now() + 15000
  while (["queued", "running"].includes(Store.get(job.operationID).state) && Date.now() < deadline) await Bun.sleep(25)
  const op = Store.get(job.operationID)
  expect(op).toMatchObject({
    state: "rejected",
    reasonCode: "evaluation_incomplete",
  })
  const candidate = GenomeRepository.readTreeSync({ ...scope, commitSha: op.candidateCommit! })
  expect([...candidate].filter(([key]) => key !== "genome.json")).toEqual([[other, "C"]])
  expect(op.evidence).toMatchObject({
    gitParent: c.commitSha,
    deploymentChangedAssets: [{ key: changed, action: "deleted" }],
  })
  const d = add("D", tree.set(changed, "D"))
  const conflict = await submit("/revert", { expected: d, revertedActivationID: "B" })
  expect(conflict.status).toBe(409)
  expect(await conflict.json()).toMatchObject({
    error: { code: "revert_dependency_conflict", affectedAssets: [changed], subsequentActivations: ["D"] },
  })
  await Daemon.stop()
  await resetMemoryDatabase()
})

test("an activation with an unchanged tree reports no_changes before drafting", () => {
  const empty = new Map<string, string>()
  expect(() => threeWayApply(empty, { id: "unchanged", tree: empty }, [])).toThrow("no_changes")
})
