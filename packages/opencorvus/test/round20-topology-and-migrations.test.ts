import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import path from "node:path"
import { inspectAiRuntimeLock } from "../../../script/check-ai-runtime"
import { inspectSdkGeneration } from "../script/check/package-topology"
import { verifyDatabaseMappings } from "../script/check/database-migrations"
import { SCHEMA_DDL } from "../src/storage/ddl"

test("SDK source slicing reports the real unscoped backend and nested SDK manifest names", async () => {
  const root = path.resolve(import.meta.dir, "../../..")
  const manifests = new Map<string, { name: string; dependencies?: Record<string, string> }>()
  for (const workspace of ["packages/opencorvus", "packages/sdk/js", "packages/util"]) {
    manifests.set(workspace, await Bun.file(path.join(root, workspace, "package.json")).json())
  }
  const cycle = ["SDK build slices opencorvus, which depends on @opencorvus-ai/sdk"]
  expect(inspectSdkGeneration('const input = "packages/opencorvus/src/tool/ids.ts"', manifests)).toEqual(cycle)
  expect(
    inspectSdkGeneration('path.resolve(dir, "..", "..", "opencorvus", "src", "tool", "ids.ts")', manifests),
  ).toEqual(cycle)
})

test("JSONC lock inspection reports nested runtime drift by exact resolution slot", () => {
  const report = inspectAiRuntimeLock(`{
    "packages": {
      "ai": ["ai@7.1.18"],
      "@ai-sdk/provider": ["@ai-sdk/provider@4.0.43"],
      "@ai-sdk/provider-utils": ["@ai-sdk/provider-utils@5.0.98"],
      "@openrouter/ai-sdk-provider": ["@openrouter/ai-sdk-provider@3.1.0"],
      // Venice's v6 peer is scoped to this one resolution.
      "venice-ai-sdk-provider/ai": ["ai@6.0.172"],
      "new-provider/ai": ["ai@6.0.172"],
      "nested/adapter/@ai-sdk/provider": ["@ai-sdk/provider@3.0.10"],
      "nested/adapter/@ai-sdk/provider-utils": ["@ai-sdk/provider-utils@4.0.25"],
    },
  }`)
  expect(report.topLevel.get("ai")).toBe("7.1.18")
  expect(report.nested.get("venice-ai-sdk-provider/ai")).toBe("ai@6.0.172")
  expect(report.issues).toEqual([
    "bun.lock packages[new-provider/ai] resolves ai@6.0.172, expected ai major 7",
    "bun.lock packages[nested/adapter/@ai-sdk/provider] resolves @ai-sdk/provider@3.0.10, expected @ai-sdk/provider major 4",
    "bun.lock packages[nested/adapter/@ai-sdk/provider-utils] resolves @ai-sdk/provider-utils@4.0.25, expected @ai-sdk/provider-utils major 5",
  ])
})

test("the migration checker identifies extra indexes and composite foreign keys on physical tables", () => {
  using sqlite = new Database(":memory:")
  sqlite.exec(SCHEMA_DDL)
  sqlite.exec("CREATE INDEX extra_project_key ON project(id) WHERE id IS NOT NULL")
  expect(() => verifyDatabaseMappings(sqlite)).toThrow("Undeclared physical index: project.extra_project_key")
  sqlite.exec(`
    DROP INDEX extra_project_key;
    CREATE TABLE extra_link(scope TEXT, owner TEXT,
      FOREIGN KEY(scope, owner) REFERENCES rsi_operation(scope_key, id) ON UPDATE CASCADE ON DELETE RESTRICT);`)
  expect(() => verifyDatabaseMappings(sqlite)).toThrow(
    "Undeclared physical foreign key: extra_link(scope,owner) -> rsi_operation(scope_key,id) ON UPDATE CASCADE ON DELETE RESTRICT",
  )
})
