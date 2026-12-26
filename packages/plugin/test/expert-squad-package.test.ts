import { expect, test } from "bun:test"
import { InspectedExpertSquadPackageSchema } from "../src/expert-squad-package.js"

test("inspection agrees with built-in package identity and reports canonical field paths", async () => {
  const file = new URL("../../opencorvus/src/expert-squad/builtin/base/expert-squad.jsonc", import.meta.url)
  const manifest = await Bun.file(file).json()
  const envelope = {
    manifest,
    namespace: manifest.namespace,
    id: manifest.id,
    version: manifest.version,
    package_digest: "a".repeat(64),
    files: [],
    skill_closures: [],
  }
  expect(InspectedExpertSquadPackageSchema.parse(envelope)).toMatchObject({ id: "base", namespace: "builtin" })
  for (const [patch, path] of [
    [{ id: " " }, ["id"]],
    [{ id: "other" }, ["id"]],
    [{ namespace: "../" }, ["namespace"]],
    [{ version: "2026.02.30.1" }, ["version"]],
    [{ manifest: null }, ["manifest"]],
    [{ files: [{ path: "../input", sha256: "b".repeat(64), bytes: 1, utf8_text: true }] }, ["files", 0, "path"]],
    [{ skill_closures: [{ source: "skill", files: ["/unsafe"] }] }, ["skill_closures", 0, "files", 0]],
  ] as const) {
    expect(InspectedExpertSquadPackageSchema.safeParse({ ...envelope, ...patch }).error?.issues[0]?.path).toEqual([
      ...path,
    ])
  }
})
