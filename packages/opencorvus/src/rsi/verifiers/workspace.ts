import path from "node:path"
import fs from "node:fs/promises"
import { isDeepStrictEqual } from "node:util"
import type { VerifierSpec } from "../eval-bank"
import { RsiDomainError } from "../types"

// The Kernel keeps the expected artifacts. Candidate-supplied scripts are never checkers.
export async function verifyWorkspace(root: string, spec: Extract<VerifierSpec, { kind: "workspace" }>) {
  if (spec.checkerID !== "artifact-content" || spec.checkerRevision !== "1" || !spec.expectedArtifactRefs.length)
    throw new RsiDomainError("invalid_oracle")
  const checks: { path: string; pass: boolean }[] = []
  for (const ref of spec.expectedArtifactRefs) {
    const expected = JSON.parse(ref)
    if (typeof expected.path !== "string" || expected.content === undefined) throw new RsiDomainError("invalid_oracle")
    const file = path.resolve(root, expected.path)
    if (!file.startsWith(root + path.sep)) throw new RsiDomainError("invalid_oracle")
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
