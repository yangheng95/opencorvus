import path from "node:path"
import fs from "node:fs/promises"
import { isDeepStrictEqual } from "node:util"
import z from "zod"
import { isWorkspaceRelativeFile } from "@opencorvus-ai/util/workspace-file"
import type { VerifierSpec } from "../eval-bank"
import { RsiDomainError } from "../types"

type WorkspaceVerifier = Extract<VerifierSpec, { kind: "workspace" }>
const relativeFile = z.string().refine(isWorkspaceRelativeFile)
export function validWorkspaceEffect(effect: string) {
  return /^[AMD]\t[^\t\r\n\\]+$/u.test(effect) && isWorkspaceRelativeFile(effect.slice(2))
}

const artifact = z.union([
  z.object({ path: relativeFile, format: z.literal("text").optional(), content: z.string() }),
  z.object({ path: relativeFile, format: z.literal("json"), content: z.json() }),
])

export function workspaceArtifacts(spec: WorkspaceVerifier) {
  if (spec.checkerID !== "artifact-content" || spec.checkerRevision !== "1" || !spec.expectedArtifactRefs.length)
    throw new RsiDomainError(
      "invalid_oracle",
      {},
      'Workspace verifier requires checkerID "artifact-content", checkerRevision "1", and at least one expectedArtifactRefs entry.',
    )
  return spec.expectedArtifactRefs.map((ref, index) => {
    let value: unknown
    try {
      value = JSON.parse(ref)
    } catch {
      throw new RsiDomainError(
        "invalid_oracle",
        {},
        `expectedArtifactRefs[${index}] must be a JSON string of {"path":"<relative-path>","format":"text"|"json","content":...}.`,
      )
    }
    const parsed = artifact.safeParse(value)
    if (!parsed.success) {
      throw new RsiDomainError(
        "invalid_oracle",
        {},
        `expectedArtifactRefs[${index}] failed workspace artifact schema validation: expected workspace-relative "path", optional "format" ("text" or "json"), and matching "content".`,
      )
    }
    return parsed.data
  })
}

// The Kernel keeps the expected artifacts. Candidate-supplied scripts are never checkers.
export async function verifyWorkspace(root: string, spec: WorkspaceVerifier) {
  const checks: { path: string; pass: boolean }[] = []
  for (const expected of workspaceArtifacts(spec)) {
    const file = path.resolve(root, expected.path)
    if (!file.startsWith(root + path.sep))
      throw new RsiDomainError("invalid_oracle", {}, `expectedArtifactRefs path "${expected.path}" escapes the workspace root.`)
    try {
      if ((await fs.realpath(file)) !== file) throw new RsiDomainError("workspace_unreproducible")
      const raw = await fs.readFile(file, "utf8")
      const actual = expected.format === "json" ? JSON.parse(raw) : raw
      checks.push({ path: expected.path, pass: isDeepStrictEqual(actual, expected.content) })
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT")
        checks.push({ path: expected.path, pass: false })
      else throw error
    }
  }
  return { pass: checks.every((c) => c.pass), checker: spec.checkerID, checks }
}
