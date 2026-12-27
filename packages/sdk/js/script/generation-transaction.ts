import fs from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { digestFilesystemTree, DurablePublicationStore } from "@opencorvus-ai/util/durable-publication"

/** One final target of a generation, described completely enough that the
 *  intent alone can restore it. */
const RestoreTarget = z
  .object({
    targetRelative: z.string().min(1),
    backupRelative: z.string().min(1),
    kind: z.enum(["directory", "file"]),
    /** Whether the target existed before this generation, and therefore has a
     *  backup to restore from. */
    existed: z.boolean(),
  })
  .strict()

const RestorePayload = z
  .object({
    packageRoot: z.string().min(1),
    /** Every target this generation publishes. Recovery reads the set from
     *  here and never from the build that happens to be running: the two lists
     *  drift as artifacts are added or renamed, and a target the abandoned
     *  generation never touched must not be deleted by its rollback. */
    targets: z.array(RestoreTarget).min(1),
  })
  .strict()
import path from "node:path"

async function removeWithRetry(target: string) {
  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      await fs.rm(target, { force: true, recursive: true })
      return
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error ? String((error as NodeJS.ErrnoException).code) : ""
      if (!["EBUSY", "ENOTEMPTY", "EPERM"].includes(code) || attempt === 20) throw error
      Bun.gc(true)
      await Bun.sleep(100 * attempt)
    }
  }
}

async function copyDirectoryWithRetry(source: string, target: string) {
  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      await fs.cp(source, target, { recursive: true, force: true })
      return
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error ? String((error as NodeJS.ErrnoException).code) : ""
      if (!["EBUSY", "ENOTEMPTY", "EPERM"].includes(code) || attempt === 20) throw error
      Bun.gc(true)
      await Bun.sleep(100 * attempt)
    }
  }
}

async function copyFileWithRetry(source: string, target: string) {
  await fs.mkdir(path.dirname(target), { recursive: true })
  for (let attempt = 1; attempt <= 20; attempt++) {
    try {
      await fs.copyFile(source, target)
      return
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error ? String((error as NodeJS.ErrnoException).code) : ""
      if (!["EBUSY", "EUNKNOWN", "EPERM"].includes(code) || attempt === 20) throw error
      Bun.gc(true)
      await Bun.sleep(100 * attempt)
    }
  }
}

async function copyEntryWithRetry(source: string, target: string, kind: "directory" | "file") {
  if (kind === "directory") {
    await copyDirectoryWithRetry(source, target)
    return
  }
  await copyFileWithRetry(source, target)
}

async function pathExists(target: string) {
  try {
    await fs.stat(target)
    return true
  } catch (error) {
    const code =
      error && typeof error === "object" && "code" in error ? String((error as NodeJS.ErrnoException).code) : ""
    if (code === "ENOENT") return false
    throw error
  }
}

function resolveWithinPackage(packageRoot: string, relativePath: string) {
  const root = path.resolve(packageRoot)
  const resolved = path.resolve(root, relativePath)
  if (resolved !== root && !resolved.startsWith(root + path.sep)) {
    throw new Error(`refusing to operate outside SDK package: ${resolved}`)
  }
  if (resolved === root) {
    throw new Error("refusing to replace SDK package root")
  }
  return resolved
}

async function mirrorDirectory(source: string, target: string) {
  await fs.mkdir(target, { recursive: true })

  const sourceEntries = new Map((await fs.readdir(source, { withFileTypes: true })).map((entry) => [entry.name, entry]))
  const targetEntries = await fs.readdir(target, { withFileTypes: true }).catch((error) => {
    const code =
      error && typeof error === "object" && "code" in error ? String((error as NodeJS.ErrnoException).code) : ""
    if (code === "ENOENT") return []
    throw error
  })
  for (const entry of targetEntries) {
    if (sourceEntries.has(entry.name)) continue
    await removeWithRetry(path.join(target, entry.name))
  }

  for (const [name, entry] of sourceEntries) {
    const sourcePath = path.join(source, name)
    const targetPath = path.join(target, name)
    if (entry.isDirectory()) {
      await mirrorDirectory(sourcePath, targetPath)
      continue
    }
    if (entry.isFile()) {
      await copyFileWithRetry(sourcePath, targetPath)
      continue
    }
    throw new Error(`unsupported generated SDK entry: ${sourcePath}`)
  }
}

const GENERATION_KIND = "sdk-generation"

function generationStore(packageRoot: string): DurablePublicationStore {
  return new DurablePublicationStore(path.join(packageRoot, ".generation-journal"))
}

function generationSubject(packageRoot: string): string {
  return `sdk-generation:${path.resolve(packageRoot)}`
}

type GenerationArtifact = {
  stagingRelative: string
  targetRelative: string
  backupRelative: string
  stagingPath: string
  targetPath: string
  backupPath: string
  kind: "directory" | "file"
}

export class GenerationRecoveryError extends Error {
  override readonly name = "GenerationRecoveryError"
  constructor(
    readonly occurrenceID: string,
    readonly target: string,
    cause: unknown,
  ) {
    super(`SDK generation ${occurrenceID} remains open: cannot restore ${target}: ${String(cause)}`, { cause })
  }
}

async function restoreGeneration(
  packageRoot: string,
  occurrenceID: string,
  targets: z.infer<typeof RestorePayload>["targets"],
) {
  const stage = await fs.mkdtemp(path.join(packageRoot, ".generation-restore-"))
  let current = stage
  try {
    const entries = []
    // Stage and read every backup before touching the first live target. Keep
    // the originals intact so the same intent is replayable after interruption.
    for (const [index, target] of targets.entries()) {
      current = target.targetRelative
      const destination = resolveWithinPackage(packageRoot, current)
      const staged = path.join(stage, String(index))
      let expected: string | undefined
      if (target.existed) {
        const backup = resolveWithinPackage(packageRoot, target.backupRelative)
        const stat = await fs.lstat(backup)
        if (!(target.kind === "directory" ? stat.isDirectory() : stat.isFile())) {
          throw new Error(`Expected ${target.kind} at ${backup}`)
        }
        expected = await digestFilesystemTree(backup)
        await copyEntryWithRetry(backup, staged, target.kind)
        if ((await digestFilesystemTree(staged)) !== expected) throw new Error("Incomplete staged backup")
      }
      entries.push({ destination, staged, expected })
    }
    for (const { destination, staged, expected } of entries) {
      current = destination
      await removeWithRetry(destination)
      if (expected !== undefined) {
        await fs.mkdir(path.dirname(destination), { recursive: true })
        await fs.rename(staged, destination)
      }
    }
    for (const { destination, expected } of entries) {
      current = destination
      const actual = (await pathExists(destination)) ? await digestFilesystemTree(destination) : undefined
      if (actual !== expected) throw new Error("Restored target differs from the recorded generation")
    }
  } catch (cause) {
    throw new GenerationRecoveryError(occurrenceID, current, cause)
  } finally {
    await removeWithRetry(stage)
  }
}

/**
 * Converge a generation that never settled.
 *
 * A generation publishes several final targets — the SDK client, the OpenAPI
 * document, the generated route policy — and it used to copy them one at a
 * time with an in-memory record of which had existed. A death partway
 * through therefore left a MIXED generation on disk, and the next build
 * opened by deleting the backup directory, which was the only evidence of
 * what the previous complete generation had been. Recovery now runs first
 * and restores every target from that backup, so a build always starts from
 * one whole generation.
 */
async function convergeUnsettledGeneration(store: DurablePublicationStore, packageRoot: string): Promise<void> {
  // A journal that cannot be read is not an empty journal. Swallowing the
  // fault here would report "nothing to recover" and let the caller delete the
  // backup — which is the exact hole this transaction exists to close.
  // `listOpen` already answers [] for a journal that does not exist yet.
  const open = await store.listOpen(GENERATION_KIND)
  if (open.length === 0) return
  for (const occurrence of open) {
    const restored = RestorePayload.safeParse(occurrence.intent.payload)
    if (!restored.success) {
      throw new Error(
        `SDK generation journal ${occurrence.intent.occurrenceID} carries an unreadable intent; resolve it by hand`,
      )
    }
    if (path.resolve(restored.data.packageRoot) !== path.resolve(packageRoot)) {
      throw new Error(
        `SDK generation journal ${occurrence.intent.occurrenceID} belongs to ${restored.data.packageRoot}, not ${packageRoot}; resolve it by hand`,
      )
    }
    await restoreGeneration(packageRoot, occurrence.intent.occurrenceID, restored.data.targets)
    await store.settle(GENERATION_KIND, {
      occurrenceID: occurrence.intent.occurrenceID,
      outcome: "rolled_back",
      payload: { reason: "generation did not settle; restored the previous complete generation" },
      timeCreated: Date.now(),
    })
    await store.removeSettled(GENERATION_KIND, occurrence.intent.occurrenceID).catch(() => undefined)
  }
}

export async function replaceGeneratedArtifactsAfterSuccessfulBuild(input: {
  packageRoot: string
  stagingRelative: string
  artifacts: {
    stagingRelative: string
    targetRelative: string
    kind: "directory" | "file"
  }[]
  /** Capture mutable producer inputs here, under the subject lock and after
   * recovery has restored the last complete source tree. */
  build: (stagingRoot: string) => Promise<void>
}) {
  const stagingRoot = resolveWithinPackage(input.packageRoot, input.stagingRelative)
  const backupRoot = resolveWithinPackage(input.packageRoot, `${input.stagingRelative}-backup`)
  if (input.artifacts.length === 0) throw new Error("generated artifact transaction requires at least one target")

  const artifacts = input.artifacts.map((artifact) => ({
    ...artifact,
    backupRelative: path.join(`${input.stagingRelative}-backup`, artifact.targetRelative),
    stagingPath: resolveWithinPackage(input.packageRoot, path.join(input.stagingRelative, artifact.stagingRelative)),
    targetPath: resolveWithinPackage(input.packageRoot, artifact.targetRelative),
    backupPath: resolveWithinPackage(
      input.packageRoot,
      path.join(`${input.stagingRelative}-backup`, artifact.targetRelative),
    ),
  }))

  const store = generationStore(input.packageRoot)
  return store.withSubjectLock(GENERATION_KIND, generationSubject(input.packageRoot), () =>
    runGeneration({ ...input, stagingRoot, backupRoot, artifacts, store }),
  )
}

async function runGeneration(input: {
  packageRoot: string
  stagingRelative: string
  stagingRoot: string
  backupRoot: string
  artifacts: GenerationArtifact[]
  store: DurablePublicationStore
  build: (stagingRoot: string) => Promise<void>
}) {
  const { stagingRoot, backupRoot, artifacts, store } = input

  // A generation left unsettled by an earlier death is converged BEFORE its
  // backup is deleted — deleting it first destroyed the only evidence of the
  // last complete generation.
  await convergeUnsettledGeneration(store, input.packageRoot)

  await removeWithRetry(stagingRoot)
  await removeWithRetry(backupRoot)
  try {
    await input.build(stagingRoot)
  } catch (error) {
    await removeWithRetry(stagingRoot).catch(() => undefined)
    throw error
  }

  const existingTargets = new Map<string, boolean>()
  for (const artifact of artifacts) {
    const exists = await pathExists(artifact.targetPath)
    existingTargets.set(artifact.targetRelative, exists)
    if (exists) await copyEntryWithRetry(artifact.targetPath, artifact.backupPath, artifact.kind)
  }

  // The occurrence commits AFTER the backups exist and BEFORE the first final
  // target is written, so every death from here on is recoverable from the
  // backups this intent names.
  const occurrenceID = randomUUID()
  await store.create({
    occurrenceID,
    kind: GENERATION_KIND,
    subject: generationSubject(input.packageRoot),
    payload: RestorePayload.parse({
      packageRoot: input.packageRoot,
      targets: artifacts.map((artifact) => ({
        targetRelative: artifact.targetRelative,
        backupRelative: artifact.backupRelative,
        kind: artifact.kind,
        existed: existingTargets.get(artifact.targetRelative) ?? false,
      })),
    }),
    timeCreated: Date.now(),
  })

  try {
    for (const artifact of artifacts) {
      if (artifact.kind === "directory") {
        await mirrorDirectory(artifact.stagingPath, artifact.targetPath)
      } else {
        await copyFileWithRetry(artifact.stagingPath, artifact.targetPath)
      }
    }
  } catch (error) {
    try {
      await convergeUnsettledGeneration(store, input.packageRoot)
    } catch (recovery) {
      throw new AggregateError([error, recovery], "SDK publication failed and recovery remains open")
    }
    throw error
  }
  // Every final target is published; the generation is whole.
  await store.settle(GENERATION_KIND, {
    occurrenceID,
    outcome: "committed",
    payload: {},
    timeCreated: Date.now(),
  })
  await removeWithRetry(stagingRoot)
  await removeWithRetry(backupRoot)
  await store.removeSettled(GENERATION_KIND, occurrenceID).catch(() => undefined)
}
