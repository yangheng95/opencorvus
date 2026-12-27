import { afterAll, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import path from "node:path"
import { Hono } from "hono"
import { ArtifactReadBatchInputSchema } from "@opencorvus-ai/plugin/artifact-catalog"
import {
  attachmentDownloadUrl,
  parseAttachmentResourceUrl,
  recordedAttachmentEndpoint,
  WorkLedgerArchiveRow,
  WorkLedgerItemPinTarget,
  workLedgerItemPinTarget,
} from "@opencorvus-ai/transport-protocol"
import { checkSnapshotBunVersion, prePushSnapshotChecks } from "../script/check/module-topology"
import { Instance } from "../src/project/instance"
import { PromotionJournal } from "../src/project/promotion-journal"
import { AttachmentRoutes } from "../src/server/routes/attachment"
import { resolveArtifactBatchReads } from "../src/tool/artifact-batch"
import { memoryDirectory, resetMemoryDatabase } from "./fixture/memory"

afterAll(resetMemoryDatabase)

test("CV-01 independent admissions serialize the same project owner", async () => {
  const id = randomUUID()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const order: string[] = []
  const first = PromotionJournal.withProjectOwner(id, async () => {
    order.push("first entered")
    entered.resolve()
    await release.promise
    order.push("first settled")
  })
  await entered.promise
  const next = PromotionJournal.withProjectOwner(id, async () => {
    order.push("second entered")
  })
  release.resolve()
  await Promise.all([first, next])
  expect(order).toEqual(["first entered", "first settled", "second entered"])
})

test("CV-05 upload validation and named downloads share the recorded filename", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const app = new Hono().route("/attachment", AttachmentRoutes())
    const upload = (filename: string) => app.request("/attachment?" + new URLSearchParams({ filename }), {
      method: "POST", headers: { "Content-Type": "text/plain" }, body: "sample",
    })
    for (const invalid of ["\na", "b\t", " .. ", "dir/file.txt"]) {
      expect((await upload(invalid)).status).toBe(400)
    }
    const filename = "复核 #1.txt"
    const response = await upload(filename)
    expect(response.status).toBe(200)
    const endpoint = recordedAttachmentEndpoint(await response.json())!
    expect(endpoint).toMatchObject({ projectID: Instance.project.id, filename, bytes: 6 })
    const url = attachmentDownloadUrl(endpoint)
    expect(parseAttachmentResourceUrl(url)).toEqual({ url: endpoint.url, downloadFilename: filename })
    expect(await (await app.request(url)).text()).toBe("sample")
  } })
})

test("CV-05 wildcard and explicit binary uploads publish the same concrete byte identity", async () => {
  await using project = await memoryDirectory()
  await Instance.provide({ directory: project.path, fn: async () => {
    const app = new Hono().route("/attachment", AttachmentRoutes())
    const body = new Uint8Array([0, 255, 1])
    const upload = async (mime: string) => {
      const result = await app.request("/attachment?filename=binary.bin", {
        method: "POST", headers: { "Content-Type": mime }, body,
      })
      expect(result.status).toBe(200)
      return result.json()
    }
    const reference = await upload("*/*")
    expect(reference).toMatchObject({ filename: "binary.bin", mime: "application/octet-stream", size: body.byteLength })
    expect(await upload("application/octet-stream")).toEqual(reference)
  } })
})

test("CV-06 every pinnable row maps to its canonical backing identifier", () => {
  const base = { title: "Assignment", directory: "/repo", created: 1, started: 1, updated: 2, pinned: false }
  const task = {
    ...base, kind: "task", id: "tsk_1", description: "Inspect", source: "operator", priority: "normal",
    cancellationStatus: "none", activityStatus: "running", productPillar: "code", pendingInteractions: 0,
  }
  const mission = {
    ...base, kind: "mission", id: "review", missionID: "review", sessionID: "ses_m", productPillar: "code",
    taskStats: { total: 1, running: 1, inactive: 0 }, pendingInteractions: 0, interruptible: true, outcome: null,
    tasks: [{ ...task, missionID: "review", missionSessionID: "ses_m" }],
  }
  const chat = { ...base, kind: "chat", id: "chat", experience: "chat", sessionID: "ses_c", status: "idle" }
  expect([task, mission, chat].map(row =>
    WorkLedgerItemPinTarget.parse(workLedgerItemPinTarget(WorkLedgerArchiveRow.parse(row))),
  )).toEqual([
    { kind: "task", itemID: "tsk_1" },
    { kind: "mission", itemID: "ses_m" },
    { kind: "chat", itemID: "ses_c" },
  ])
})

test("CV-07 batch resolution preserves binary resource identity for materialization", () => {
  const { reads } = ArtifactReadBatchInputSchema.parse({ reads: [{
    artifact_transport_version: 2, artifact_locator_ref: "al_1234567890abcdef", delivery: "materialized_file",
  }] })
  const locator = {
    source: "task_artifact_resource",
    ref: {
      snapshot: {
        schema_version: 2, project_id: "project", task_id: "tsk_binary",
        snapshot_id: randomUUID(), manifest_sha256: "a".repeat(64),
      },
      tree: "resources", path: "report.pdf", media_type: "application/pdf", bytes: 4096, sha256: "b".repeat(64),
    },
  } as const
  expect(resolveArtifactBatchReads(reads, () => locator)).toEqual([
    { locator, byte_offset: 0, max_bytes: reads[0]!.max_bytes, delivery: "materialized_file" },
  ])
})

test("CV-D03 the snapshot validates Bun and resolves its route, documentation and type checks", async () => {
  const root = path.resolve(import.meta.dir, "../../..")
  const manifest = await Bun.file(path.join(root, "package.json")).json()
  expect("bun@" + await checkSnapshotBunVersion(root)).toBe(manifest.packageManager)
  const commands = prePushSnapshotChecks.flatMap(([command, name]) => command === "run" ? [name] : [])
  expect(commands).toEqual(expect.arrayContaining(["api:routes-check", "docs:check", "typecheck"]))
  for (const name of commands) expect(manifest.scripts[name]).toBeString()
})
