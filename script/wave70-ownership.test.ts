import { expect, test } from "bun:test"
import path from "node:path"
import { readArchitectureSource } from "../packages/opencorvus/script/check/architecture-index"
import {
  currentLeaseOwner,
  observeLeaseOwner,
} from "../packages/opencorvus/script/benchmark/external-agent/lease-owner"

test("benchmark leases distinguish exact, replaced and unobservable process owners", () => {
  const owner = currentLeaseOwner()
  expect(observeLeaseOwner(owner)).toBe("exact_live")
  expect(observeLeaseOwner({ ...owner, processInstanceID: owner.processInstanceID + "-other" })).toBe("dead_or_reused")
  expect(observeLeaseOwner(undefined)).toBe("unknown_live")
})

test("architecture source failures name the unreadable file", async () => {
  const file = path.join(import.meta.dir, "wave70-ownership.test.ts", "source.md")
  await expect(readArchitectureSource(file)).rejects.toMatchObject({ code: "architecture_source_unreadable", file })
})
