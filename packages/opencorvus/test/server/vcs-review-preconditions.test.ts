import { afterEach, expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { Instance, runOutsideInstanceContext } from "@/project/instance"
import { Vcs } from "@/project/vcs"
import { Server } from "@/server/server"
import { tmpdir } from "../fixture/fixture"

afterEach(async () => {
  Server.resetProjectRoutesAppForTest()
  await Instance.disposeAll()
})

test("Git routes expose reviewed identities and return 409 when the reviewed selection drifts", async () => {
  await using project = await tmpdir({ git: true })
  const request = async (route: string, body?: object) => {
    const response = await runOutsideInstanceContext(() => Server.App().request("/vcs/" + route, {
      headers: { "x-opencorvus-directory": project.path, "Content-Type": "application/json" },
      ...(body && { method: "POST", body: JSON.stringify(body) }),
    }))
    return { status: response.status, body: await response.json() }
  }
  const file = "sample.txt"
  const disk = path.join(project.path, file)
  await fs.writeFile(disk, "review")
  const status = await request("status")
  expect(status.status).toBe(200)
  const entry = Vcs.FileStatusEntry.array().parse(status.body).find(item => item.path === file)!
  expect(entry.path).toBe(file)
  await fs.writeFile(disk, "more recent")
  expect(await request("discard", {
    entries: [{ path: file, expectedRevision: entry.revision, expectedEntryIdentity: entry.entryIdentity }],
    includeUntracked: true,
  })).toMatchObject({ status: 409, body: { name: "VcsReviewConflictError", data: { reason: "file_changed", target: file } } })
  expect(await fs.readFile(disk, "utf8")).toBe("more recent")
  expect(await request("stash", { includeUntracked: true, message: "first" })).toMatchObject({ status: 200 })
  const [first] = Vcs.StashEntry.array().parse((await request("stash")).body)
  await fs.writeFile(disk, "second")
  expect(await request("stash", { includeUntracked: true, message: "second" })).toMatchObject({ status: 200 })
  const [second] = Vcs.StashEntry.array().parse((await request("stash")).body)
  for (const route of ["stash/drop", "stash/apply"]) {
    expect(await request(route, { ref: first.ref, expectedOid: first.oid })).toMatchObject({
      status: 409, body: { name: "VcsReviewConflictError", data: { reason: "stash_changed", current: second.oid } },
    })
  }
  expect(await request("stash/drop", { ref: second.ref, expectedOid: second.oid })).toMatchObject({
    status: 200, body: { oid: second.oid, ref: second.ref },
  })
  expect(Vcs.StashEntry.array().parse((await request("stash")).body).map(item => item.oid)).toEqual([first.oid])
}, 90_000)
