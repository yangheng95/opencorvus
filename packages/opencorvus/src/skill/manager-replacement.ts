import type { CapabilityRules } from "@/capability/rules"
import { mkdir, rename, rm } from "fs/promises"
import { randomUUID } from "node:crypto"
import path from "path"
import z from "zod"
import { Config } from "@/config/config"
import { Filesystem } from "@/util/filesystem"
import { gitProcessArgs } from "@/util/git"
import { Process } from "@/util/process"
import { Skill } from "./skill"
import { which } from "@/util/which"
import { SkillCatalogConfigurationEffect, SkillReplacementPublication } from "./replacement-publication"
import { MANIFEST, assertPhysicalSkillPath, SkillOwnershipError } from "./installed-inventory"
import { assertCatalogOwner, withCatalogCallback, recoverOpenSkillReplacement } from "./publication-owner"
import {
  replacementCut,
  assertInstallationTarget,
  verifyGitRemote,
  validateSkillDirectory,
  skillTreeState,
  stateHasDigest,
  replacementStaging,
  replacementBackup,
  globalConfigRevision,
  readConfigurationEffect,
  convergeSkillReplacement,
} from "./publication-recovery"

async function stageGitRepository(source: string, staging: string) {
  const git = which("git")
  if (!git) throw new Error("git is required to install skills from repositories")
  await Process.runHost(gitProcessArgs(["clone", "--no-local", "--depth", "1", "--", source, staging], git))
  await verifyGitRemote(staging, source)
  const definitions = await validateSkillDirectory(staging)
  await Filesystem.writeJson(path.join(staging, MANIFEST), { kind: "git", source, installed_at: Date.now() })
  return definitions.map((definition) => definition.name)
}

export type ParsedSkillRoot = {
  info: Pick<z.infer<typeof Skill.Info>, "name" | "description" | "platforms" | "required_tools">
  files: Array<{
    sourcePath: string
    relativePath: string
    bytes: Uint8Array
  }>
}

export async function replaceSkillDirectory(targetDir: string, root: ParsedSkillRoot) {
  await replaceSkillDirectories([{ targetDir, root }], true)
}

export async function replaceSkillDirectories(
  entries: readonly (
    | { targetDir: string; root: ParsedSkillRoot; createOnly?: boolean }
    | { targetDir: string; repository: string; policy?: z.infer<typeof CapabilityRules.Action> }
  )[],
  requireExisting = false,
  configuration: SkillCatalogConfigurationEffect = { kind: "none" },
) {
  return withCatalogCallback(async () => {
    await recoverOpenSkillReplacement()
    const operationID = randomUUID()
    const replacements: SkillReplacementPublication.Target[] = []
    const preparedScratch: string[] = []
    try {
      for (const [index, entry] of entries.entries()) {
        const target = path.resolve(entry.targetDir)
        await assertInstallationTarget(target, "repository" in entry ? entry.repository : entry.root.info.name,
          "repository" in entry ? "git_install" : configuration.kind, requireExisting)
        const parent = path.dirname(target)
        await mkdir(parent, { recursive: true })
        await assertPhysicalSkillPath(parent)
        const staging = replacementStaging(target, operationID, index)
        const backup = replacementBackup(target, operationID, index)
        const before = await skillTreeState(target)
        if ("root" in entry && entry.createOnly && before.kind !== "absent") {
          throw new SkillOwnershipError(target, "A standalone Skill definition cannot replace an existing installation.")
        }
        if (requireExisting && before.kind === "absent") {
          throw new Error(`Skill update target is not a regular directory: ${target}`)
        }
        await mkdir(staging, { recursive: false })
        preparedScratch.push(staging)
        let name: string
        if ("repository" in entry) {
          const source = entry.repository
          const names = await stageGitRepository(source, staging)
          configuration = {
            kind: "git_install",
            source,
            target,
            names,
            ...(entry.policy ? { policy: entry.policy } : {}),
          }
          name = source
        } else {
          const { root } = entry
          name = root.info.name
          if (!root.files.some((file) => file.relativePath === "SKILL.md")) throw new SkillOwnershipError(target)
          for (const file of root.files) {
            const destination = path.join(staging, ...file.relativePath.split("/"))
            if (!Filesystem.contains(staging, destination)) {
              throw new Error(`Skill update file escapes staging directory: ${file.relativePath}`)
            }
            await Filesystem.write(destination, file.bytes)
          }
          const definitions = await validateSkillDirectory(staging)
          if (definitions.length !== 1 || definitions[0]!.name !== root.info.name) {
            throw new Error(`Skill update staging identity changed: ${root.info.name}`)
          }
        }
        replacements.push({
          target,
          staging,
          backup,
          name,
          beforeDigest: before.kind === "directory" ? before.digest : null,
          afterDigest: await SkillReplacementPublication.digest(staging),
        })
      }
      await SkillReplacementPublication.record({
        operationID,
        timeCreated: Date.now(),
        targets: replacements,
        requireExisting,
        configuration: SkillCatalogConfigurationEffect.parse(configuration),
        globalConfigBeforeRevision: await globalConfigRevision(),
        configurationBefore: (await readConfigurationEffect(configuration)).scope,
      })
      await replacementCut("intent-published")
    } catch (error) {
      // After intent publication, only the exact recovery occurrence may clean its scratch tree.
      if ((await SkillReplacementPublication.open())?.operationID !== operationID) {
        for (const staging of preparedScratch) {
          if (await assertPhysicalSkillPath(staging)) await rm(staging, { recursive: true, force: false })
        }
      }
      throw error
    }

    try {
      for (const [index, replacement] of replacements.entries()) {
        if (!stateHasDigest(await skillTreeState(replacement.target), replacement.beforeDigest)) {
          throw new Error("Skill target changed while preparing its replacement")
        }
        if (replacement.beforeDigest !== null) {
          assertCatalogOwner()
          await rename(replacement.target, replacement.backup)
          await replacementCut("target-backed-up", index)
        }
        if (!stateHasDigest(await skillTreeState(replacement.staging), replacement.afterDigest) ||
            await assertPhysicalSkillPath(replacement.target)) throw new SkillOwnershipError(replacement.target)
        assertCatalogOwner()
        await rename(replacement.staging, replacement.target)
        await replacementCut("target-installed", index)
      }
      const entry = await SkillReplacementPublication.open()
      if (!entry || entry.operationID !== operationID) {
        throw new Error(`Skill replacement lost its exact durable occurrence ${operationID}`)
      }
      await convergeSkillReplacement(entry)
    } catch (error) {
      const entry = await SkillReplacementPublication.open()
      if (!entry || entry.operationID !== operationID) throw error
      const outcome = await convergeSkillReplacement(entry).catch((recoveryError) => {
        throw new AggregateError([error, recoveryError], "Skill replacement and recovery both failed", {
          cause: error,
        })
      })
      if (outcome === "backward" || error instanceof Config.GlobalConfigCommittedReconcileError) throw error
    }
  })
}
