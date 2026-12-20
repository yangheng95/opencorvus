import path from "node:path"
import { sha256Text } from "../../util/canonical-digest"
import { Provider } from "../provider"
import { pathExists, readJsonBounded } from "./static"
import { pickAuthMethod } from "./rank"

import type { DiscoveryInputs } from "./probes"

export async function collectCloud(context: DiscoveryInputs) {
  const { isAllowed, connected, database, home, processEnv, which, authMethods, candidates, awsProfiles, gcloudInfo } =
    context

  // 5e. GitHub CLI / GitHub Copilot CLI -> github-copilot
  if (isAllowed("github-copilot") && !connected["github-copilot"] && database["github-copilot"]) {
    const ghPaths = [
      path.join(home, ".config", "gh", "hosts.yml"),
      processEnv.APPDATA ? path.join(processEnv.APPDATA, "GitHub CLI", "hosts.yml") : undefined,
      path.join(home, ".copilot"),
      path.join(home, ".config", "github-copilot", "hosts.json"),
      path.join(home, ".config", "github-copilot", "apps.json"),
      processEnv.LOCALAPPDATA ? path.join(processEnv.LOCALAPPDATA, "github-copilot", "hosts.json") : undefined,
      processEnv.LOCALAPPDATA ? path.join(processEnv.LOCALAPPDATA, "github-copilot", "apps.json") : undefined,
    ].filter((v): v is string => Boolean(v))

    const hasCopilotFiles = (await Promise.all(ghPaths.map(pathExists))).some(Boolean)
    const hasCopilotCli = Boolean(which("copilot"))
    const hasGhCli = Boolean(which("gh"))
    if (hasCopilotFiles || hasCopilotCli || hasGhCli) {
      const sourceName = hasCopilotCli ? "GitHub Copilot CLI" : "GitHub CLI (gh)"
      const method = pickAuthMethod(authMethods?.["github-copilot"], "oauth")
      candidates.push({
        providerID: "github-copilot",
        providerName: database["github-copilot"].name,
        status: "auth_required",
        sourceKind: "external_cli",
        sourceName,
        sourceRank: 74,
        materialDigest: sha256Text("opencorvus.discovery.cli.v1", `github-copilot:${sourceName}`),
        action: {
          kind: "provider_auth",
          ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
          methodType: method.methodType,
          methodLabel: method.methodLabel,
        },
      })
    }
  }

  // 5f. GitLab CLI (glab) -> gitlab
  if (isAllowed("gitlab") && !connected["gitlab"] && database["gitlab"]) {
    const glabPaths = [
      processEnv.GLAB_CONFIG_DIR ? path.join(processEnv.GLAB_CONFIG_DIR, "config.yml") : undefined,
      path.join(home, ".config", "glab-cli", "config.yml"),
      processEnv.LOCALAPPDATA ? path.join(processEnv.LOCALAPPDATA, "glab-cli", "config.yml") : undefined,
      processEnv.APPDATA ? path.join(processEnv.APPDATA, "glab-cli", "config.yml") : undefined,
    ].filter((v): v is string => Boolean(v))
    const hasGlabConfig = (await Promise.all(glabPaths.map(pathExists))).some(Boolean)
    if (hasGlabConfig || Boolean(which("glab"))) {
      const method = pickAuthMethod(authMethods?.["gitlab"], "oauth")
      candidates.push({
        providerID: "gitlab",
        providerName: database["gitlab"].name,
        status: "auth_required",
        sourceKind: "external_cli",
        sourceName: "GitLab CLI (glab)",
        sourceRank: 71,
        materialDigest: sha256Text("opencorvus.discovery.cli.v1", "gitlab:glab"),
        action: {
          kind: "provider_auth",
          ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
          methodType: method.methodType,
          methodLabel: method.methodLabel,
        },
      })
    }
  }

  // 5g. AWS CLI & ~/.aws profiles -> amazon-bedrock
  if (isAllowed("amazon-bedrock") && !connected["amazon-bedrock"] && database["amazon-bedrock"]) {
    const sortedModels = Provider.sort(Object.values(database["amazon-bedrock"].models))
    const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
    const region = processEnv.AWS_REGION?.trim() || processEnv.AWS_DEFAULT_REGION?.trim()

    if (awsProfiles.length === 1) {
      const profile = awsProfiles[0]!
      const targetID = `cli:aws:profile:${profile}`
      candidates.push({
        providerID: "amazon-bedrock",
        providerName: database["amazon-bedrock"].name,
        status: "activatable",
        sourceKind: "external_cli",
        sourceName: "AWS CLI (~/.aws)",
        sourceRank: 91,
        detail: `Profile: ${profile}`,
        materialDigest: sha256Text("opencorvus.discovery.external.v1", `aws:${profile}:${region ?? ""}`),
        action: {
          kind: "activate",
          targetID,
          credentialKind: "external",
          modelCount: sortedModels.length,
          sampleModels,
        },
        activation: {
          targetID,
          credentialKind: "external",
          modelCount: sortedModels.length,
          sampleModels,
          auth: {
            type: "external",
            methodID: "aws-profile",
            metadata: {
              profile,
              ...(region ? { region } : {}),
            },
          },
        },
      })
    } else if (awsProfiles.length > 1 || Boolean(which("aws"))) {
      const method = pickAuthMethod(authMethods?.["amazon-bedrock"], "external")
      candidates.push({
        providerID: "amazon-bedrock",
        providerName: database["amazon-bedrock"].name,
        status: "auth_required",
        sourceKind: "external_cli",
        sourceName: "AWS CLI (~/.aws)",
        sourceRank: 71,
        ...(awsProfiles.length > 1
          ? { detail: `${awsProfiles.length} profiles (${awsProfiles.slice(0, 3).join(", ")})` }
          : {}),
        materialDigest: sha256Text("opencorvus.discovery.cli.v1", `aws:${awsProfiles.join(",")}`),
        action: {
          kind: "provider_auth",
          ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
          methodType: method.methodType,
          methodLabel: method.methodLabel,
        },
      })
    }
  }

  // 5h. Google Cloud SDK (gcloud & Application Default Credentials) -> google-vertex
  if (isAllowed("google-vertex") && !connected["google-vertex"] && database["google-vertex"]) {
    const sortedModels = Provider.sort(Object.values(database["google-vertex"].models))
    const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

    if (gcloudInfo.hasAdcFile && gcloudInfo.projects.length >= 1) {
      const project = gcloudInfo.projects[0]!
      const location = gcloudInfo.locations[0] ?? "global"
      const targetID = "cli:gcloud:adc"
      candidates.push({
        providerID: "google-vertex",
        providerName: database["google-vertex"].name,
        status: "activatable",
        sourceKind: "external_cli",
        sourceName: "Google Cloud SDK (ADC)",
        sourceRank: 91,
        detail: `${project} (${location})`,
        materialDigest: sha256Text("opencorvus.discovery.external.v1", `gcloud:${project}:${location}`),
        action: {
          kind: "activate",
          targetID,
          credentialKind: "external",
          modelCount: sortedModels.length,
          sampleModels,
        },
        activation: {
          targetID,
          credentialKind: "external",
          modelCount: sortedModels.length,
          sampleModels,
          auth: {
            type: "external",
            methodID: "google-adc",
            metadata: {
              project,
              location,
            },
          },
        },
      })
    } else if (gcloudInfo.hasAdcFile || gcloudInfo.hasConfigDir || Boolean(which("gcloud"))) {
      const method = pickAuthMethod(authMethods?.["google-vertex"], "external")
      candidates.push({
        providerID: "google-vertex",
        providerName: database["google-vertex"].name,
        status: "auth_required",
        sourceKind: "external_cli",
        sourceName: "Google Cloud SDK (gcloud)",
        sourceRank: 71,
        materialDigest: sha256Text("opencorvus.discovery.cli.v1", "google-vertex:gcloud"),
        action: {
          kind: "provider_auth",
          ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
          methodType: method.methodType,
          methodLabel: method.methodLabel,
        },
      })
    }
  }

  // 5i. Microsoft Azure CLI (az & ~/.azure/azureProfile.json) -> azure
  if (isAllowed("azure") && !connected["azure"] && database["azure"]) {
    const azureProfile = await readJsonBounded<{ subscriptions?: unknown[] }>(
      path.join(home, ".azure", "azureProfile.json"),
    )
    const hasSubscriptions = Array.isArray(azureProfile?.subscriptions) && azureProfile.subscriptions.length > 0
    const envResource =
      processEnv.AZURE_RESOURCE_NAME?.trim() || processEnv.AZURE_COGNITIVE_SERVICES_RESOURCE_NAME?.trim()
    const hasAzBinary = Boolean(which("az"))

    if (hasSubscriptions && envResource) {
      const sortedModels = Provider.sort(Object.values(database["azure"].models))
      const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
      const targetID = "cli:az:entra"
      candidates.push({
        providerID: "azure",
        providerName: database["azure"].name,
        status: "activatable",
        sourceKind: "external_cli",
        sourceName: "Azure CLI (az)",
        sourceRank: 91,
        detail: envResource,
        materialDigest: sha256Text("opencorvus.discovery.external.v1", `azure:${envResource}`),
        action: {
          kind: "activate",
          targetID,
          credentialKind: "external",
          modelCount: sortedModels.length,
          sampleModels,
        },
        activation: {
          targetID,
          credentialKind: "external",
          modelCount: sortedModels.length,
          sampleModels,
          auth: {
            type: "external",
            methodID: "azure-cli",
            metadata: {
              resourceName: envResource,
            },
          },
        },
      })
    } else if (hasSubscriptions || hasAzBinary) {
      const method = pickAuthMethod(authMethods?.["azure"], hasAzBinary ? "external" : "api")
      candidates.push({
        providerID: "azure",
        providerName: database["azure"].name,
        status: "auth_required",
        sourceKind: "external_cli",
        sourceName: "Azure CLI (az)",
        sourceRank: 70,
        materialDigest: sha256Text("opencorvus.discovery.cli.v1", "azure:az"),
        action: {
          kind: "provider_auth",
          ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
          methodType: method.methodType,
          methodLabel: method.methodLabel,
        },
      })
    }
  }

  // 5j. Additional installed AI / Cloud CLIs (grok, doctl, wrangler, snow/snowsql, litellm).
  const additionalClis: Array<{
    binaries: string[]
    providerID: string
    sourceName: string
  }> = [
    { binaries: ["grok"], providerID: "xai", sourceName: "xAI Grok CLI" },
    { binaries: ["doctl"], providerID: "digitalocean", sourceName: "DigitalOcean CLI (doctl)" },
    { binaries: ["wrangler"], providerID: "cloudflare-workers-ai", sourceName: "Cloudflare Wrangler" },
    { binaries: ["snow", "snowsql"], providerID: "snowflake-cortex", sourceName: "Snowflake CLI" },
    { binaries: ["litellm"], providerID: "litellm", sourceName: "LiteLLM CLI" },
  ]

  for (const spec of additionalClis) {
    const declaration = database[spec.providerID]
    if (!declaration || !isAllowed(spec.providerID) || connected[spec.providerID]) continue
    if (!spec.binaries.some((bin) => Boolean(which(bin)))) continue
    const method = pickAuthMethod(authMethods?.[spec.providerID])
    candidates.push({
      providerID: spec.providerID,
      providerName: declaration.name,
      status: "auth_required",
      sourceKind: "external_cli",
      sourceName: spec.sourceName,
      sourceRank: 68,
      materialDigest: sha256Text("opencorvus.discovery.cli.v1", `${spec.providerID}:${spec.sourceName}`),
      action: {
        kind: "provider_auth",
        ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
        methodType: method.methodType,
        methodLabel: method.methodLabel,
      },
    })
  }
}
