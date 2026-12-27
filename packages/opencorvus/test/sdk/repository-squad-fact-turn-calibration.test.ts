// SDK means Software Development Kit; JSON means JavaScript Object Notation.

import { describe, expect, test } from "bun:test"
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises"
import os from "node:os"
import { acquireDatabaseGuard } from "../../src/storage/db-lifecycle.js"
import path from "node:path"
import { mintArtifactReadReference } from "../../../plugin/src/artifact-catalog.js"
import { ArtifactPublishTool } from "../../src/tool/artifact-catalog.js"
import { materializeExpertSquadCapabilities } from "../../src/expert-squad/capability-grants.js"
import {
  EXPERT_SQUAD_MANIFEST_PATH,
  EXPERT_SQUAD_PLATFORM_ARTIFACT_TOOL_IDS,
  validateExpertSquadPackageDefinition,
  type ExpertSquadManifestV2,
  type ExpertSquadPackageDefinition,
  type ExpertSquadPackageFile,
} from "../../../sdk/js/src/expert-squad-authoring.js"

const backendRoot = path.resolve(import.meta.dir, "../..")
const repositoryRoot = path.resolve(backendRoot, "../..")

test("live and reset guards open the desktop archive's SQLite maintenance file", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "opencorvus-maintenance-"))
  try {
    for (const exclusive of [false, true]) {
      using guard = acquireDatabaseGuard(path.join(root, "opencorvus.db"), exclusive)
      const main = guard.query<{ file: string }, []>("SELECT file FROM pragma_database_list WHERE name = 'main'").get()
      expect(main?.file).toBe(path.join(root, "recovery-backups", "opencorvus.db.maintenance.lock"))
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

/** Authoring root shipped as the generated payload; `<namespace>/<id>/...`. */
const AUTHORING_ROOT = "expert-squads"
/** Bundled runtime packages share the same manifest contract. */
const BUILTIN_ROOT = "packages/opencorvus/src/expert-squad/builtin"
/** Version means YYYY.MM.DD.N with a positive daily revision. */
const CANONICAL_VERSION = /^\d{4}\.\d{2}\.\d{2}\.[1-9]\d*$/

/**
 * Every repository-authored package is discovered from the Git index, which is
 * the same authority the payload generator uses. A hand-maintained roster would
 * silently exempt a newly added Squad from this calibration and would go stale
 * on every legitimate version bump.
 */
function discoverRepositorySquadRoots(): string[] {
  const result = Bun.spawnSync({
    cmd: [
      "git",
      "ls-files",
      "--cached",
      "-z",
      "--",
      `${BUILTIN_ROOT}/*/${EXPERT_SQUAD_MANIFEST_PATH}`,
      `${AUTHORING_ROOT}/*/*/${EXPERT_SQUAD_MANIFEST_PATH}`,
    ],
    cwd: repositoryRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  if (result.exitCode !== 0) {
    throw new Error(
      `Repository Squad discovery could not read the Git index: ${new TextDecoder().decode(result.stderr)}`,
    )
  }
  const roots = new TextDecoder()
    .decode(result.stdout)
    .split("\0")
    .filter(Boolean)
    .map((entry) => path.posix.dirname(entry.replaceAll("\\", "/")))
  if (roots.length === 0) throw new Error("Repository Squad discovery found no authored expert squad packages")
  return [...new Set(roots)].sort()
}

function parseJsonc<T>(source: string): T {
  return JSON.parse(source.replace(/,(\s*[}\]])/g, "$1")) as T
}

async function readPackageFiles(root: string): Promise<Record<string, ExpertSquadPackageFile>> {
  const files: Record<string, ExpertSquadPackageFile> = {}
  const pending = [root]
  while (pending.length > 0) {
    const directory = pending.pop()!
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") continue
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        pending.push(absolute)
        continue
      }
      if (!entry.isFile()) continue
      const relative = path.relative(root, absolute).split(path.sep).join("/")
      if (relative === EXPERT_SQUAD_MANIFEST_PATH) continue
      files[relative] = await readFile(absolute)
    }
  }
  return files
}

async function readPackage(relativeRoot: string): Promise<ExpertSquadPackageDefinition> {
  const root = path.join(repositoryRoot, ...relativeRoot.split("/"))
  const manifest = parseJsonc<ExpertSquadManifestV2>(
    await readFile(path.join(root, EXPERT_SQUAD_MANIFEST_PATH), "utf8"),
  )
  return {
    manifest,
    files: await readPackageFiles(root),
  }
}

describe("repository Expert Squad fact and Turn calibration", () => {
  test("model publication selects complete read receipts and a nullable resource set", async () => {
    const publish = await ArtifactPublishTool.init()
    const input = {
      artifact_type: "portable-template/reconciliation",
      schema_version: 1,
      label: "Ledger reconciliation",
      payload_json: JSON.stringify({ matched: 2 }),
      resource_set: null,
      source_read_refs: [mintArtifactReadReference()],
    }
    expect(publish.parameters.parse(input)).toEqual(input)
  })

  test("portable projections opt schedulers into transport and automatically equip workers", async () => {
    const { manifest } = validateExpertSquadPackageDefinition(
      await readPackage("templates/portable-expert-squad-template/package"),
    )
    const { scheduler, agents } = manifest.capability_projection
    const project = (capability_refs: string[]) =>
      materializeExpertSquadCapabilities({
        manifest,
        projection: { ...scheduler, capability_refs },
        runtime: { kind: "scheduler" },
        context: manifest.id,
      }).builtInToolIDs
    expect(project([])).toEqual(["capability_search"])
    const transport = "capability:capability_set:platform:tool-registry:scheduler-transport"
    expect(scheduler.capability_refs).toContain(transport)
    expect(project([transport])).toEqual([
      "artifact_read", "artifact_search", "artifact_select", "artifact_snapshot",
      "capability_search", "publish_interactive_artifact",
    ])
    const worker = materializeExpertSquadCapabilities({
      manifest,
      projection: agents["ledger-requirements"]!,
      runtime: { kind: "worker", baseRole: "requirements" },
      context: manifest.id,
    })
    expect(worker.builtInToolIDs).toEqual(expect.arrayContaining([...EXPERT_SQUAD_PLATFORM_ARTIFACT_TOOL_IDS]))
  })

  for (const root of discoverRepositorySquadRoots()) {
    test(`${root} validates through the SDK and projects a complete package contract`, async () => {
      const definition = validateExpertSquadPackageDefinition(await readPackage(root))
      expect(definition.manifest.capability_projection.virtual_workflows).toBeObject()
      expect(definition.manifest.id).toBe(path.posix.basename(root))
      expect(definition.manifest.version).toMatch(CANONICAL_VERSION)
      if (!definition.manifest.description) throw new Error("Missing description for " + root)
      expect(definition.manifest.description.length).toBeGreaterThan(20)
      expect(definition.files[definition.manifest.readme]).toBeDefined()
      expect(definition.files[definition.manifest.selector.instructions]).toBeDefined()
      expect(Object.keys(definition.manifest.capability_projection.agents).length).toBeGreaterThan(0)
    })
  }

  test("portable authoring source validates as a complete SDK package", async () => {
    const definition = await readPackage("templates/portable-expert-squad-template/package")

    expect(validateExpertSquadPackageDefinition(definition)).toEqual(definition)
    expect(definition.manifest.version).toMatch(CANONICAL_VERSION)
    expect(definition.manifest.id).toBe("portable-template")
    expect(definition.manifest.capability_projection.scheduler.capability_refs).toContain(
      "capability:tool:package:portable-template:portable-template%2Fshared%2Freconciliation-policy",
    )
    expect(definition.files["tools/reconciliation-policy.ts"]).toBeInstanceOf(Uint8Array)
  })
})
