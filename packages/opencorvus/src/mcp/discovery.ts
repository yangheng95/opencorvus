import z from "zod"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { Global } from "@/global"
import { Instance } from "@/project/instance"
import { Log } from "@/util/log"
import { type McpDiscoveryProbeEnv } from "./discovery-contracts"
import { type InternalCandidate, type RawExternalServerSpec, normalizeCandidateSpec, sanitizeSafeName } from "./discovery-candidate"
import { collectClaudeSpecs, collectCodexSpecs, collectDshSpecs, collectCursorSpecs } from "./discovery-sources"
import { readStateFile, updateDismissedState } from "./discovery-state"
export type { McpDiscoveryProbeEnv } from "./discovery-contracts"
import * as DiscoveryContracts from "./discovery-contracts"


const log = Log.create({ service: "mcp.discovery" })
export namespace McpDiscovery {
  export const Scope = DiscoveryContracts.Scope
  export type Scope = DiscoveryContracts.Scope
  export const Ecosystem = DiscoveryContracts.Ecosystem
  export type Ecosystem = DiscoveryContracts.Ecosystem
  export const Transport = DiscoveryContracts.Transport
  export type Transport = DiscoveryContracts.Transport
  export const Status = DiscoveryContracts.Status
  export type Status = DiscoveryContracts.Status
  export const NativeEquivalent = DiscoveryContracts.NativeEquivalent
  export const Item = DiscoveryContracts.Item
  export type Item = DiscoveryContracts.Item
  export const Issue = DiscoveryContracts.Issue
  export const Report = DiscoveryContracts.Report
  export type Report = DiscoveryContracts.Report
  export const ImportRequestItem = DiscoveryContracts.ImportRequestItem
  export const ImportInput = DiscoveryContracts.ImportInput
  export type ImportInput = DiscoveryContracts.ImportInput
  export const ImportedEntry = DiscoveryContracts.ImportedEntry
  export const ImportResult = DiscoveryContracts.ImportResult
  export type ImportResult = DiscoveryContracts.ImportResult
  export const DismissInput = DiscoveryContracts.DismissInput
  export const DismissResult = DiscoveryContracts.DismissResult
  export const TargetChangedError = DiscoveryContracts.TargetChangedError
  export const TargetNotFoundError = DiscoveryContracts.TargetNotFoundError


  async function scanInternal(input: {
    scope: Scope
    probe?: McpDiscoveryProbeEnv
  }): Promise<{ candidates: InternalCandidate[]; issues: Array<{ sourcePath: string; message: string }> }> {
    const home = input.probe?.home ?? Global.Path.home
    const env = input.probe?.env ?? process.env
    const projectDir =
      input.scope === "project"
        ? (input.probe?.projectDir ?? Instance.current()?.directory)
        : undefined

    const config =
      input.scope === "project" && Instance.current()
        ? await Config.get().catch(() => ({} as Config.Info))
        : await Config.getGlobal().catch(() => ({} as Config.Info))
    const configuredMcp = config.mcp ?? {}

    const rawSpecs: RawExternalServerSpec[] = []
    const issues: Array<{ sourcePath: string; message: string }> = []

    await Promise.all([
      collectClaudeSpecs(home, projectDir, rawSpecs, issues),
      collectCodexSpecs(env, home, projectDir, rawSpecs, issues),
      collectDshSpecs(env, home, projectDir, rawSpecs, issues),
      collectCursorSpecs(home, projectDir, rawSpecs, issues),
    ])

    // The target ID binds one source occurrence to its reviewed executable definition.
    const seenIds = new Set<string>()
    const candidates: InternalCandidate[] = []
    for (const raw of rawSpecs) {
      const normalized = normalizeCandidateSpec(raw, {
        home,
        env,
        projectDir,
        defaultScope: input.scope,
        configuredMcp,
      })
      if (seenIds.has(normalized.id)) continue
      seenIds.add(normalized.id)
      candidates.push(normalized)
    }

    const statusOrder: Readonly<Record<Status, number>> = {
      importable: 0,
      name_conflict: 1,
      native_equivalent: 2,
      already_configured: 3,
      unsupported: 4,
    }
    candidates.sort(
      (a, b) =>
        statusOrder[a.status] - statusOrder[b.status] ||
        (a.sourceScope === b.sourceScope ? 0 : a.sourceScope === "project" ? -1 : 1) ||
        a.ecosystem.localeCompare(b.ecosystem) ||
        a.name.localeCompare(b.name),
    )

    return { candidates, issues }
  }

  export async function scan(input: {
    scope: Scope
    refresh?: boolean
    probe?: McpDiscoveryProbeEnv
  }): Promise<Report> {
    const [{ candidates, issues }, state] = await Promise.all([
      scanInternal({ scope: input.scope, probe: input.probe }),
      readStateFile(),
    ])
    const items: Item[] = candidates.map((candidate) => ({
      id: candidate.id,
      fingerprint: candidate.fingerprint,
      name: candidate.name,
      suggestedTargetName: candidate.suggestedTargetName,
      ecosystem: candidate.ecosystem,
      sourceScope: candidate.sourceScope,
      sourceLabel: candidate.sourceLabel,
      sourcePath: candidate.sourcePath,
      transport: candidate.transport,
      summary: candidate.summary,
      envVarNames: candidate.envVarNames,
      missingEnvVars: candidate.missingEnvVars,
      status: candidate.status,
      ...(candidate.reason ? { reason: candidate.reason } : {}),
      ...(candidate.nativeEquivalent ? { nativeEquivalent: candidate.nativeEquivalent } : {}),
      recommendedTargetScope: candidate.recommendedTargetScope,
      dismissed: Object.hasOwn(state.dismissed, candidate.fingerprint),
    }))
    return Report.parse({
      scannedAt: Date.now(),
      scope: input.scope,
      items,
      issues,
    })
  }

  export async function dismiss(raw: z.input<typeof DismissInput>): Promise<z.infer<typeof DismissResult>> {
    const input = DismissInput.parse(raw)
    const now = Date.now()
    const updated = await updateDismissedState((current) => {
      for (const fp of input.fingerprints) {
        if (input.restore) delete current[fp]
        else current[fp] = now
      }
      return current
    })
    return DismissResult.parse({
      ok: true,
      dismissedCount: Object.keys(updated).length,
    })
  }

  type ImportOptions = {
    scope: Scope
    request: z.input<typeof ImportInput>
    probe?: McpDiscoveryProbeEnv
  }

  export async function importItems(input: ImportOptions): Promise<ImportResult> {
    return Config.withMutationOwner(() => importUnderOwner(input))
  }

  async function importUnderOwner(input: ImportOptions): Promise<ImportResult> {
    const parsedRequest = ImportInput.parse(input.request)
    await readStateFile()
    const { candidates } = await scanInternal({ scope: input.scope, probe: input.probe })
    const byId = new Map(candidates.map((item) => [item.id, item]))

    // Validate every requested targetID upfront before mutating configuration.
    for (const reqItem of parsedRequest.items) {
      if (!byId.has(reqItem.targetID)) {
        const sourceID = reqItem.targetID.split(".")[0]
        const current = candidates.find(candidate => candidate.id.split(".")[0] === sourceID)
        if (current) throw new TargetChangedError({
          code: "discovery_target_changed",
          targetID: reqItem.targetID,
          currentTargetID: current.id,
          currentRevision: current.id.split(".")[1],
          message: "The MCP definition changed after discovery. Review the current target before importing.",
        })
        throw new TargetNotFoundError({
          targetID: reqItem.targetID,
          message: `Discovered MCP target '${reqItem.targetID}' is no longer present in external configurations.`,
        })
      }
    }

    const imported: z.infer<typeof ImportedEntry>[] = []
    const skipped: Array<{ targetID: string; reason: string }> = []
    const globalPatchMcp: Record<string, Config.Mcp> = {}
    const projectDirectPatchMcp: Record<string, Config.Mcp> = {}
    const projectCredentialEntries: Array<{
      targetID: string
      name: string
      config: Config.Mcp
      secret: string
      fingerprint: string
    }> = []
    const committedFingerprints: string[] = []

    const reservedNames = new Map<Scope, Set<string>>()
    const allocated = new Set<string>()

    for (const reqItem of parsedRequest.items) {
      const candidate = byId.get(reqItem.targetID)!
      if (candidate.status === "already_configured") {
        skipped.push({ targetID: candidate.id, reason: "already_configured" })
        continue
      }
      if (!candidate.config) {
        skipped.push({
          targetID: reqItem.targetID,
          reason: candidate.reason ?? `Target '${candidate.name}' cannot be imported (${candidate.status})`,
        })
        continue
      }

      const desiredScope: Scope =
        input.scope === "global"
          ? "global"
          : (parsedRequest.targetScope ?? candidate.recommendedTargetScope)

      const baseTargetName = reqItem.targetName
        ? sanitizeSafeName(reqItem.targetName)
        : candidate.status === "name_conflict"
          ? candidate.suggestedTargetName
          : sanitizeSafeName(candidate.name)

      let names = reservedNames.get(desiredScope)
      if (!names) {
        const target = desiredScope === "global" ? await Config.getGlobal() : await Config.get()
        names = new Set(Object.keys(target.mcp ?? {}))
        reservedNames.set(desiredScope, names)
      }
      let finalName = baseTargetName
      if ((names.has(finalName) || allocated.has(finalName)) && !reqItem.targetName) {
        finalName = sanitizeSafeName(`${candidate.ecosystem}-${baseTargetName}`)
      }
      if (names.has(finalName) || allocated.has(finalName)) {
        skipped.push({ targetID: candidate.id, reason: `name_conflict: ${desiredScope} MCP server '${finalName}' is already reserved` })
        continue
      }
      allocated.add(finalName)

      if (desiredScope === "global") {
        // When writing to user-global config, if a remote static secret was extracted without a user-scoped McpAuth project key,
        // store it safely in the user-private global config headers (with oauth: false) so global MCP works across all projects.
        let globalConfigEntry: Config.Mcp = candidate.config
        if (
          candidate.config.type === "remote" &&
          candidate.config.credential &&
          candidate.extractedStaticSecret
        ) {
          const restoredHeaders: Record<string, string> = { ...(candidate.config.headers ?? {}) }
          if (candidate.config.credential.type === "bearer") {
            restoredHeaders.Authorization = `Bearer ${candidate.extractedStaticSecret}`
          } else if (candidate.config.credential.type === "header") {
            restoredHeaders[candidate.config.credential.name] = candidate.extractedStaticSecret
          }
          const { credential: _cred, ...restRemote } = candidate.config
          globalConfigEntry = {
            ...restRemote,
            headers: restoredHeaders,
            oauth: false,
          }
        }
        globalPatchMcp[finalName] = globalConfigEntry
        imported.push({ targetID: candidate.id, name: finalName, targetScope: "global" })
        committedFingerprints.push(candidate.fingerprint)
      } else {
        if (candidate.config.type === "remote" && candidate.config.credential && candidate.extractedStaticSecret) {
          projectCredentialEntries.push({
            targetID: candidate.id,
            name: finalName,
            config: candidate.config,
            secret: candidate.extractedStaticSecret,
            fingerprint: candidate.fingerprint,
          })
        } else {
          projectDirectPatchMcp[finalName] = candidate.config
          imported.push({ targetID: candidate.id, name: finalName, targetScope: "project" })
          committedFingerprints.push(candidate.fingerprint)
        }
      }
    }

    if (Object.keys(globalPatchMcp).length > 0) {
      await updateGlobalConfigPatchAtomic((_effective, currentWritable) => ({
        mcp: {
          ...(currentWritable.mcp ?? {}),
          ...globalPatchMcp,
        },
      }))
    }

    if (Object.keys(projectDirectPatchMcp).length > 0) {
      await Config.updateProjectPatchAtomic((currentProject) => ({
        mcp: {
          ...(currentProject.mcp ?? {}),
          ...projectDirectPatchMcp,
        },
      }))
    }

    if (projectCredentialEntries.length > 0) {
      await import("./assembly")
      const { configure } = await import("./config-mutation")
      for (const entry of projectCredentialEntries) {
        await configure(entry.name, entry.config, entry.secret)
        imported.push({ targetID: entry.targetID, name: entry.name, targetScope: "project" })
        committedFingerprints.push(entry.fingerprint)
      }
    }

    if (committedFingerprints.length > 0) {
      const now = Date.now()
      await updateDismissedState((current) => {
        for (const fp of committedFingerprints) current[fp] = now
        return current
      }).catch((err) => {
        log.warn("failed to persist imported MCP discovery fingerprints", {
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }

    return ImportResult.parse({ imported, skipped })
  }
}
