import { openActivations } from "./state"
import { Auth } from "../../auth"
import { Config } from "../../config/config"
import { Env } from "../../env"
import { Global } from "../../global"
import { sha256Text } from "../../util/canonical-digest"
import { ProviderAuth } from "../auth"
import { Provider } from "../provider"
import {
  safeProjectDirectory,
  readWindowsUserEnvironment,
  isPlausibleSecretValue,
  resolveLoopbackRuntimeOrigin,
  collectStaticEnvFiles,
  discoverAwsProfilesAtHome,
  discoverGcloudAtHome,
  readTextBounded,
  parseStaticEnvAssignments,
} from "./static"
import { type Candidate, Scope, type ProbeContext } from "./contract"
import { canActivateWithSingleApiKey, pickAuthMethod } from "./rank"
import { probeOllamaRuntime, probeLmStudioRuntime } from "./local"

export type DiscoveryInputs = Awaited<ReturnType<typeof collectInputs>>
export async function collectInputs(input: { scope: Scope; probe?: ProbeContext }) {
  const scope = input.scope
  const home = input.probe?.home ?? Global.Path.home
  const platform = input.probe?.platform ?? process.platform
  const processEnv = input.probe?.processEnv ?? (scope === "global" ? { ...process.env } : Env.all())
  const projectDirectory =
    input.probe && "projectDirectory" in input.probe
      ? input.probe.projectDirectory
      : scope === "project"
        ? safeProjectDirectory()
        : undefined
  const which = input.probe?.which ?? ((cmd: string) => Bun.which(cmd) ?? undefined)
  const fetchFn = input.probe?.fetch ?? fetch
  const readRegistry =
    input.probe?.readRegistryEnv ?? (platform === "win32" ? readWindowsUserEnvironment : async () => ({}))

  const configIssues: Provider.LoadIssue[] = []
  let configAvailable = true
  const config = await (scope === "global" ? Config.getGlobal() : Config.get()).catch((error) => {
    const authError = Auth.findReadError(error)
    if (authError) throw authError
    configAvailable = false
    configIssues.push({
      phase: "config.read",
      message: error instanceof Error ? error.message : String(error),
    })
    return {} as Config.Info
  })

  // Ensure malformed auth.json surfaces 503 AuthReadError consistently with other provider routes.
  await Auth.all()

  const disabled = new Set(config.disabled_providers ?? [])
  const enabled = config.enabled_providers ? new Set(config.enabled_providers) : undefined
  const isAllowed = (providerID: string) => (enabled ? enabled.has(providerID) : true) && !disabled.has(providerID)

  const [loaded, authMethods] = await Promise.all([
    Provider.localCatalog(config, scope, configAvailable),
    ProviderAuth.methods(scope).catch((error) => {
      configIssues.push({ phase: "auth.methods", message: error instanceof Error ? error.message : String(error) })
      return undefined
    }),
  ])

  const database = loaded.database
  const open = await openActivations()
  const connected = { ...loaded.providers }
  // A committed endpoint can create a configured provider before the paired
  // credential is saved. Keep its source inspectable until that step settles.
  for (const { receipt, expected, requiresCredential } of open) {
    const id = receipt.providerID
    if (!requiresCredential || !connected[id] || receipt.committed.includes("credential")) continue
    const generation = (await Auth.inspect(id))?.generation ?? null
    if (generation === expected.credential && loaded.credentialSources[id]?.kind === "provider_config") {
      delete connected[id]
    }
  }
  const issues = Provider.dedupeLoadIssues([...configIssues, ...loaded.issues])
  const candidates: Candidate[] = []

  const googleOAuthConfigured = Boolean(
    processEnv.OPENCORVUS_GOOGLE_OAUTH_CLIENT_ID?.trim() && processEnv.OPENCORVUS_GOOGLE_OAUTH_CLIENT_SECRET?.trim(),
  )

  // 1. Already runnable (ready) providers in the active scope.
  for (const [providerID, provider] of Object.entries(connected)) {
    if (!isAllowed(providerID)) continue
    const allModels = Object.values(provider.models)
    const chatModels = Provider.sort(allModels.filter(Provider.isEligibleDefaultChatModel))
    const sortedModels = chatModels.length > 0 ? chatModels : Provider.sort(allModels)
    const firstModel = Provider.selectDefaultChatModel(allModels) ?? sortedModels[0]
    if (!firstModel) continue

    const credential = loaded.credentialSources[providerID]!
    const sourceKind = credential.kind
    const isFromProcessEnv = credential.kind === "process_env"
    const matchedEnvVar = isFromProcessEnv ? credential.envVar : undefined
    const sourceName = matchedEnvVar ?? provider.name
    const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

    candidates.push({
      providerID,
      providerName: provider.name,
      status: "ready",
      sourceKind,
      sourceName,
      sourceRank: isFromProcessEnv ? 100 : 99,
      ...(isFromProcessEnv && matchedEnvVar ? { envVarName: matchedEnvVar } : {}),
      materialDigest: sha256Text(
        "opencorvus.discovery.ready.v1",
        JSON.stringify({
          providerID,
          sourceKind,
          envVar: matchedEnvVar ?? null,
          keyHash:
            isFromProcessEnv && matchedEnvVar && processEnv[matchedEnvVar]
              ? sha256Text("opencorvus.discovery.env-val.v1", processEnv[matchedEnvVar]!.trim())
              : null,
          firstModel: firstModel.id,
          count: sortedModels.length,
        }),
      ),
      action: {
        kind: "use_model",
        defaultModelID: firstModel.id,
        defaultModelName: firstModel.name || firstModel.id,
        modelCount: sortedModels.length,
        sampleModels,
      },
    })
  }

  // 2. Process environment variables for multi-env single-key providers (e.g. GEMINI_API_KEY for google)
  // that are present in processEnv but not auto-merged until explicitly saved by operator confirmation.
  for (const [providerID, declaration] of Object.entries(database)) {
    if (!isAllowed(providerID) || connected[providerID]) continue
    const matchedVar = declaration.env.find((envName) => isPlausibleSecretValue(processEnv[envName]))
    if (!matchedVar) continue
    const rawSecret = processEnv[matchedVar]!.trim()
    if (canActivateWithSingleApiKey(providerID, declaration, matchedVar, processEnv)) {
      const targetID = `env:process:${providerID}:${matchedVar}`
      const allModels = Object.values(declaration.models)
      const chatModels = Provider.sort(allModels.filter(Provider.isEligibleDefaultChatModel))
      const sortedModels = chatModels.length > 0 ? chatModels : Provider.sort(allModels)
      const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
      candidates.push({
        providerID,
        providerName: declaration.name,
        status: "activatable",
        sourceKind: "process_env",
        sourceName: matchedVar,
        sourceRank: 98,
        envVarName: matchedVar,
        materialDigest: sha256Text("opencorvus.discovery.secret.v1", `${providerID}:${matchedVar}:${rawSecret}`),
        action: {
          kind: "activate",
          targetID,
          credentialKind: "api_key",
          ...(sortedModels.length > 0 ? { modelCount: sortedModels.length, sampleModels } : {}),
        },
        activation: {
          targetID,
          credentialKind: "api_key",
          modelCount: sortedModels.length,
          sampleModels,
          auth: {
            type: "api",
            key: rawSecret,
          },
        },
      })
    } else {
      const method = pickAuthMethod(authMethods?.[providerID], "api")
      candidates.push({
        providerID,
        providerName: declaration.name,
        status: "auth_required",
        sourceKind: "process_env",
        sourceName: matchedVar,
        sourceRank: 75,
        envVarName: matchedVar,
        materialDigest: sha256Text("opencorvus.discovery.auth-hint.v1", `${providerID}:process_env:${matchedVar}`),
        action: {
          kind: "provider_auth",
          ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
          methodType: method.methodType,
          methodLabel: method.methodLabel,
        },
      })
    }
  }

  // 3. Static shell / dotenv / PowerShell / Fish files + Windows HKCU\Environment + local runtimes + external CLIs (concurrent).
  const ollamaOrigin = resolveLoopbackRuntimeOrigin(input.probe?.ollamaOrigin ?? processEnv.OLLAMA_HOST, 11_434)
  const lmstudioOrigin = resolveLoopbackRuntimeOrigin(input.probe?.lmstudioOrigin, 1_234)
  const isolatedProfile = Boolean(
    processEnv.OPENCORVUS_TEST_PROCESS_ROOT?.trim() || processEnv.OPENCORVUS_TEST_HOME?.trim(),
  )
  const shouldReadRegistry = Boolean(input.probe?.readRegistryEnv) || !isolatedProfile

  const [envFiles, registryEnv, ollamaRuntime, lmstudioRuntime, awsProfiles, gcloudInfo] = await Promise.all([
    collectStaticEnvFiles({ home, platform, projectDirectory }),
    shouldReadRegistry ? readRegistry() : Promise.resolve<Record<string, string>>({}),
    probeOllamaRuntime({ origin: ollamaOrigin, home, which, fetchFn }),
    probeLmStudioRuntime({ origin: lmstudioOrigin, home, which, fetchFn }),
    discoverAwsProfilesAtHome(home, processEnv),
    discoverGcloudAtHome(home, platform, processEnv),
  ])

  const parsedEnvFiles = await Promise.all(
    envFiles.map(async (entry) => {
      const text = await readTextBounded(entry.filepath)
      if (!text) return undefined
      const vars = parseStaticEnvAssignments(text, entry.syntax)
      return Object.keys(vars).length > 0 ? { ...entry, vars } : undefined
    }),
  )

  // Helper to register discovered unloaded environment variables from shell files or Windows registry.
  const registerUnloadedEnvSource = (
    vars: Record<string, string>,
    sourceKind: "shell_env" | "windows_registry_env",
    sourceLabel: string,
    rank: number,
  ) => {
    for (const [providerID, declaration] of Object.entries(database)) {
      if (!isAllowed(providerID) || connected[providerID]) continue
      const envCandidates =
        providerID === "alibaba-cn"
          ? ["DASHSCOPE_API_KEY", ...declaration.env]
          : [
              ...declaration.env,
              ...(Object.values(declaration.models).some((m) => m.api?.url?.includes("dashscope"))
                ? ["DASHSCOPE_API_KEY"]
                : []),
            ]
      const matchedVar = envCandidates.find((envName) => isPlausibleSecretValue(vars[envName]))
      if (!matchedVar) continue
      const secret = vars[matchedVar]!.trim()

      if (canActivateWithSingleApiKey(providerID, declaration, matchedVar, { ...vars, ...processEnv })) {
        const sourceSlug = sourceLabel.replace(/[^a-zA-Z0-9._-]+/g, "_")
        const targetID = `env:${sourceKind}:${sourceSlug}:${providerID}:${matchedVar}`
        const allModels = Object.values(declaration.models)
        const chatModels = Provider.sort(allModels.filter(Provider.isEligibleDefaultChatModel))
        const sortedModels = chatModels.length > 0 ? chatModels : Provider.sort(allModels)
        const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
        candidates.push({
          providerID,
          providerName: declaration.name,
          status: "activatable",
          sourceKind,
          sourceName: sourceLabel,
          sourceRank: rank,
          envVarName: matchedVar,
          materialDigest: sha256Text(
            "opencorvus.discovery.secret.v1",
            `${providerID}:${sourceKind}:${sourceLabel}:${matchedVar}:${secret}`,
          ),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "api_key",
            ...(sortedModels.length > 0 ? { modelCount: sortedModels.length, sampleModels } : {}),
          },
          activation: {
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
            auth: {
              type: "api",
              key: secret,
            },
          },
        })
      } else {
        const method = pickAuthMethod(authMethods?.[providerID], "api")
        candidates.push({
          providerID,
          providerName: declaration.name,
          status: "auth_required",
          sourceKind,
          sourceName: sourceLabel,
          sourceRank: Math.max(40, rank - 25),
          envVarName: matchedVar,
          materialDigest: sha256Text(
            "opencorvus.discovery.auth-hint.v1",
            `${providerID}:${sourceKind}:${sourceLabel}:${matchedVar}`,
          ),
          action: {
            kind: "provider_auth",
            ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
            methodType: method.methodType,
            methodLabel: method.methodLabel,
          },
        })
      }
    }
  }

  for (const fileEntry of parsedEnvFiles) {
    if (!fileEntry) continue
    registerUnloadedEnvSource(fileEntry.vars, "shell_env", fileEntry.label, fileEntry.rank)
  }

  if (Object.keys(registryEnv).length > 0) {
    registerUnloadedEnvSource(registryEnv, "windows_registry_env", "HKCU\\Environment", 78)
  }

  // 4. Local LLM runtimes (Ollama & LM Studio).
  for (const runtime of [ollamaRuntime, lmstudioRuntime]) {
    if (!isAllowed(runtime.providerID) || connected[runtime.providerID]) continue
    if (runtime.running && runtime.modelIds.length > 0) {
      const sortedIds = [...runtime.modelIds].sort((a, b) => a.localeCompare(b))
      const sampleModels = sortedIds.slice(0, 3)
      const targetID = `local:${runtime.providerID}`
      candidates.push({
        providerID: runtime.providerID,
        providerName: runtime.providerName,
        status: "activatable",
        sourceKind: "local_runtime",
        sourceName: runtime.sourceName,
        sourceRank: 96,
        detail: `${sortedIds.length} models (${sampleModels.join(", ")})`,
        materialDigest: sha256Text(
          "opencorvus.discovery.local-runtime.v1",
          JSON.stringify({
            providerID: runtime.providerID,
            origin: runtime.origin,
            models: sortedIds,
          }),
        ),
        action: {
          kind: "activate",
          targetID,
          credentialKind: "local",
          modelCount: sortedIds.length,
          sampleModels,
        },
        activation: {
          targetID,
          credentialKind: "local",
          modelCount: sortedIds.length,
          sampleModels,
          globalProviderPatch: {
            name: runtime.providerName,
            api: `${runtime.origin}/v1`,
            npm: "@ai-sdk/openai-compatible",
            env: [],
            models: runtime.models,
          },
        },
      })
    } else if (runtime.installed || runtime.running) {
      candidates.push({
        providerID: runtime.providerID,
        providerName: runtime.providerName,
        status: "installed_inactive",
        sourceKind: "local_runtime",
        sourceName: runtime.sourceName,
        sourceRank: 20,
        detail: runtime.running ? "0 chat models loaded" : `${runtime.origin} offline`,
        materialDigest: sha256Text(
          "opencorvus.discovery.local-inactive.v1",
          `${runtime.providerID}:${runtime.running ? "empty" : "offline"}`,
        ),
        action: { kind: "none" },
      })
    }
  }
  return {
    interruptedActivations: open.map((op) => op.receipt),
    issues,
    candidates,
    isAllowed,
    connected,
    database,
    processEnv,
    home,
    which,
    authMethods,
    googleOAuthConfigured,
    platform,
    awsProfiles,
    gcloudInfo,
  }
}
