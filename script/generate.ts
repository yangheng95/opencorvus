#!/usr/bin/env bun

import { $ } from "bun"
import path from "node:path"
import { PRETTIER_ARTIFACT_PATHS } from "./generated-artifacts"
import { generateOpencorvusGeneratedBuildArtifacts } from "../packages/opencorvus/script/generate-build-artifacts"
import { preparePackageBuildEnvironment } from "./package-build-environment"

Object.assign(process.env, await preparePackageBuildEnvironment(path.resolve(import.meta.dir, ".."), process.env))
const { generatePortableExpertSquadTemplate } = await import(
  "../packages/opencorvus/script/generate-portable-expert-squad-template"
)
const { generateExpertSquadRevisions } = await import("../packages/opencorvus/script/generate-expert-squad-revisions")

// Before the payload: stamping a version edits `expert-squad.jsonc`, and the payload has to carry
// the exact bytes the site registry will publish under that version.
const revisions = await generateExpertSquadRevisions(path.resolve(import.meta.dir, ".."))
for (const { id, from, to } of revisions.stamped) console.log(`stamped expert squad ${id}: ${from} -> ${to}`)

await generateOpencorvusGeneratedBuildArtifacts({ log: console.log })

await generatePortableExpertSquadTemplate(path.resolve(import.meta.dir, ".."))

await $`bun ./packages/sdk/js/script/build.ts`

await $`bun ./packages/opencorvus/script/generate-website-boundary.ts`

await $`bun ./packages/opencorvus/script/docs/render-api-md.ts`

const prettierBin = await Bun.resolve("prettier/bin/prettier.cjs", path.resolve(import.meta.dir, ".."))
const prettier = Bun.spawn([process.execPath, prettierBin, "--ignore-unknown", "--write", ...PRETTIER_ARTIFACT_PATHS], {
  stdout: "inherit",
  stderr: "inherit",
})
const code = await prettier.exited
if (code !== 0) throw new Error(`prettier failed with exit code ${code}`)
