import { canonicalWireSha256 } from "../../util/canonical-digest"
import { Auth } from "../../auth"
import { Config } from "../../config/config"
import { updateGlobalConfigPatchAtomic } from "../../config/update-global"
import { ModelsDev } from "../models"
import { Provider } from "../provider"
import {
  Scope,
  type ProbeContext,
  Report,
  DismissResult,
  ActivationResult,
  TargetNotFoundError,
  StaleSelectionError,
  type ActivationReceipt,
  log,
} from "./contract"
import { withActivationOwner, readStateFile, inflightScans, mutateDismissedState } from "./state"
import { dedupeCandidatesByProvider, computeFingerprint } from "./rank"
import { safeProjectDirectory } from "./static"

import { collectInputs } from "./probes"
import { collectClients } from "./clients"
import { collectCloud } from "./cloud"

async function collectDiscoverySnapshot(input: { scope: Scope; probe?: ProbeContext }) {
  const context = await collectInputs(input)
  await collectClients(context)
  await collectCloud(context)
  return {
    candidates: context.candidates,
    issues: context.issues,
    interruptedActivations: context.interruptedActivations,
  }
}

export async function scan(input?: { scope?: Scope; refresh?: boolean; probe?: ProbeContext }): Promise<Report> {
  const scope = input?.scope ?? "project"
  if (input?.probe) {
    const [{ candidates, issues, interruptedActivations }, state] = await Promise.all([
      collectDiscoverySnapshot({ scope, probe: input.probe }),
      readStateFile(),
    ])
    return {
      scannedAt: Date.now(),
      scope,
      interruptedActivations,
      items: dedupeCandidatesByProvider(candidates, state.dismissed),
      issues,
    }
  }

  const dirKey = scope === "project" ? (safeProjectDirectory() ?? "") : ""
  const flightKey = `${scope}:${dirKey}`
  if (!input?.refresh) {
    const active = inflightScans.get(flightKey)
    if (active) return active
  }

  const run = (async (): Promise<Report> => {
    const [{ candidates, issues, interruptedActivations }, state] = await Promise.all([
      collectDiscoverySnapshot({ scope }),
      readStateFile(),
    ])
    return {
      scannedAt: Date.now(),
      scope,
      interruptedActivations,
      items: dedupeCandidatesByProvider(candidates, state.dismissed),
      issues,
    }
  })().finally(() => {
    if (inflightScans.get(flightKey) === run) {
      inflightScans.delete(flightKey)
    }
  })

  inflightScans.set(flightKey, run)
  return run
}

export async function dismiss(input: { fingerprints: readonly string[]; restore?: boolean }): Promise<DismissResult> {
  const clean = Array.from(new Set(input.fingerprints.map((fp) => fp.trim()).filter((fp) => fp.length > 0)))
  const now = Date.now()
  const next = await mutateDismissedState((current) => {
    for (const fp of clean) {
      if (input.restore) delete current[fp]
      else current[fp] = now
    }
    return current
  })
  inflightScans.clear()
  return {
    ok: true,
    dismissedCount: Object.keys(next).length,
  }
}

// HTTP clients pass the action target through unchanged, so even clients which
// cannot send a separate revision still confirm the exact inspected candidate.
export async function scanForConfirmation(input: Parameters<typeof scan>[0]): Promise<Report> {
  const report = await scan(input)
  return {
    ...report,
    items: report.items.map((item) =>
      item.action.kind === "activate"
        ? { ...item, action: { ...item.action, targetID: `${item.action.targetID}#${item.fingerprint}` } }
        : item,
    ),
  }
}

const configGeneration = (config: Config.Info) => canonicalWireSha256("provider.global-config.v1", config)

export async function activate(input: {
  targetID: string
  expectedFingerprint?: string
  scope?: Scope
  probe?: ProbeContext
  invalidate?: () => Promise<Provider.LoadIssue[]>
}): Promise<ActivationResult> {
  return withActivationOwner(async (owner) => {
    const scope = input.scope ?? "project"
    const { candidates } = await collectDiscoverySnapshot({ scope, probe: input.probe })
    const revision = /#([a-f0-9]{64})$/.exec(input.targetID)
    const targetID = revision ? input.targetID.slice(0, revision.index) : input.targetID
    const matched = candidates.find((candidate) => candidate.activation?.targetID === targetID)
    if (
      [input.expectedFingerprint, revision?.[1]].some(
        (expected) => expected !== undefined && (!matched || computeFingerprint(matched) !== expected),
      )
    ) {
      throw new StaleSelectionError({
        targetID,
        message: "Discovery selection changed. Inspect the current candidate before activation.",
      })
    }
    if (!matched || !matched.activation) {
      throw new TargetNotFoundError({
        targetID: input.targetID,
        message: `Discovered credential or local runtime target '${input.targetID}' is no longer available. Re-scan and try again.`,
      })
    }

    const { activation, providerID } = matched

    const fingerprint = computeFingerprint(matched)
    const previous = owner.previous(providerID)
    const currentCredential = (await Auth.inspect(providerID))?.generation ?? null
    const configBefore = configGeneration(await Config.getGlobal())
    const catalogBefore = ModelsDev.revision()
    const resume =
      previous &&
      previous.receipt.status !== "completed" &&
      previous.receipt.fingerprint === fingerprint &&
      previous.expected.credential === currentCredential &&
      (previous.committedConfig ?? previous.expected.config) === configBefore &&
      previous.expected.catalog === catalogBefore
    const receipt: ActivationReceipt = resume
      ? previous.receipt
      : {
          operationID: crypto.randomUUID(),
          providerID,
          fingerprint,
          status: "pending",
          committed: [],
        }
    receipt.status = "pending"
    const expected = resume
      ? previous.expected
      : {
          credential: currentCredential,
          config: configBefore,
          catalog: catalogBefore,
        }
    let committedConfig = resume ? previous.committedConfig : undefined
    const persist = () => owner.persist({ receipt, expected, committedConfig, requiresCredential: !!activation.auth })
    async function step(name: NonNullable<ActivationReceipt["attempting"]>, run: () => Promise<unknown>) {
      if (receipt.committed.includes(name)) return
      receipt.attempting = name
      await persist()
      try {
        await run()
      } catch (error) {
        if (error instanceof Config.GlobalConfigCommittedReconcileError) {
          committedConfig = configGeneration(error.config)
          receipt.committed.push(name)
        }
        throw error
      }
      receipt.committed.push(name)
      delete receipt.attempting
      await persist()
    }

    await persist()
    try {
      // Commit the endpoint and catalog before making the credential usable.
      if (activation.globalProviderPatch) {
        const patch = activation.globalProviderPatch
        await step("config", async () => {
          const committed = await updateGlobalConfigPatchAtomic((currentGlobal) => {
            if (configGeneration(currentGlobal) !== expected.config)
              throw new Error("Configuration changed before activation")
            const existingProvider = currentGlobal.provider?.[providerID]
            const mergedOptions =
              existingProvider?.options || patch.options
                ? {
                    ...(existingProvider?.options ?? {}),
                    ...(patch.options ?? {}),
                  }
                : undefined
            const mergedModels =
              existingProvider?.models || patch.models
                ? {
                    ...(existingProvider?.models ?? {}),
                    ...(patch.models ?? {}),
                  }
                : undefined
            return {
              provider: {
                [providerID]: {
                  ...(patch.name ? { name: patch.name } : {}),
                  ...(patch.api ? { api: patch.api } : {}),
                  ...(patch.npm ? { npm: patch.npm } : {}),
                  ...(patch.env ? { env: patch.env } : {}),
                  ...(mergedOptions ? { options: mergedOptions } : {}),
                  ...(mergedModels ? { models: mergedModels } : {}),
                },
              },
            }
          })
          committedConfig = configGeneration(committed)
        })
      }

      if (activation.catalogSeedModels && Object.keys(activation.catalogSeedModels).length > 0) {
        const seed = activation.catalogSeedModels
        await step("catalog", async () => {
          if (!(await ModelsDev.mergeMissingProviderModels(providerID, seed, expected.catalog)))
            throw new Error("Catalog provider disappeared")
        })
      }

      const auth = activation.auth
      if (auth)
        await step("credential", async () => {
          if (configGeneration(await Config.getGlobal()) !== (committedConfig ?? expected.config))
            throw new Error("Configuration changed before credential publication")
          if (!(await Auth.setIfGeneration(providerID, expected.credential ?? undefined, auth, receipt.operationID))) {
            throw new Error("Credential generation changed before activation")
          }
        })
      receipt.attempting = "projection"
      await persist()
      const invalidationIssues = input.invalidate
        ? await input.invalidate()
        : (await Provider.resetAll(), [] as Provider.LoadIssue[])

      const config = await (scope === "global" ? Config.getGlobal() : Config.get())
      const loaded = scope === "global" ? await Provider.catalogGlobal(config) : await Provider.catalog({ config })
      const connectedProvider = loaded.providers[providerID]
      const allModels = connectedProvider ? Object.values(connectedProvider.models) : []
      const chatModels = Provider.sort(allModels.filter(Provider.isEligibleDefaultChatModel))
      const sortedModels = chatModels.length > 0 ? chatModels : Provider.sort(allModels)
      const firstModel = Provider.selectDefaultChatModel(allModels) ?? sortedModels[0]
      const activated = Boolean(connectedProvider && sortedModels.length > 0)

      if (activated) {
        await dismiss({ fingerprints: [computeFingerprint(matched)] })
      }

      const activationIssues: Provider.LoadIssue[] = activated
        ? []
        : [
            {
              phase: "discovery.activate",
              providerID,
              message:
                "Credential was saved, but no compatible models are projected for this provider in the active model catalog.",
            },
          ]

      log.info("activated discovered provider", {
        providerID,
        operationID: receipt.operationID,
        connected: activated,
        modelCount: sortedModels.length,
      })

      receipt.committed.push("projection")
      delete receipt.attempting
      receipt.status = "completed"
      await persist()
      return {
        receipt,
        ok: activated,
        providerID,
        providerName: connectedProvider?.name ?? matched.providerName,
        connected: activated,
        modelCount: sortedModels.length,
        ...(firstModel ? { defaultModelID: firstModel.id, defaultModelName: firstModel.name || firstModel.id } : {}),
        sampleModels: sortedModels.slice(0, 3).map((m) => m.id),
        issues: Provider.dedupeLoadIssues([...invalidationIssues, ...loaded.issues, ...activationIssues]),
      }
    } catch {
      receipt.status = "partial"
      // If persistence itself failed the previous write-ahead receipt remains
      // inspectable, with the in-flight step explicitly marked as uncertain.
      const issues: Provider.LoadIssue[] = [
        {
          phase: "discovery.activate",
          providerID,
          message: "Activation interrupted. Inspect committed steps and rescan before retrying.",
        },
      ]
      await persist().catch(() =>
        issues.push({ phase: "discovery.receipt", providerID, message: "Could not finalize activation receipt." }),
      )
      return {
        ok: false,
        connected: false,
        modelCount: 0,
        sampleModels: [],
        providerName: matched.providerName,
        providerID,
        receipt,
        issues,
      }
    }
  })
}
