import path from "node:path"
import { Auth } from "../../auth"
import { extractAccountId, isCodexOAuthModelAllowed, parseJwtClaims } from "../../plugin/openai/codex"
import { sha256Text } from "../../util/canonical-digest"
import { ModelsDev } from "../models"
import { Provider } from "../provider"
import {
  readJsonBounded,
  isPlausibleSecretValue,
  loadCodexCachedModels,
  pathExists,
  normalizeClaudeCodeAnthropicBaseURL,
  readTextBounded,
  parseStaticEnvAssignments,
  isOpenCodeOAuthImportable,
} from "./static"
import { isRecord } from "@opencorvus-ai/util/is-record"
import { pickAuthMethod, canActivateWithSingleApiKey } from "./rank"

import type { DiscoveryInputs } from "./probes"

export async function collectClients(context: DiscoveryInputs) {
  const {
    isAllowed,
    connected,
    database,
    processEnv,
    home,
    candidates,
    which,
    authMethods,
    googleOAuthConfigured,
    platform,
  } = context

  // 5. External AI & Cloud CLI tools.

  // 5a. OpenAI Codex CLI ($CODEX_HOME/auth.json or ~/.codex/auth.json or `codex` binary)
  if (isAllowed("openai") && !connected["openai"] && database["openai"]) {
    const codexHome = processEnv.CODEX_HOME?.trim() || path.join(home, ".codex")
    const codexAuth = await readJsonBounded<{
      OPENAI_API_KEY?: unknown
      tokens?: {
        access_token?: unknown
        refresh_token?: unknown
        id_token?: unknown
        account_id?: unknown
      }
    }>(path.join(codexHome, "auth.json"))
    const sortedModels = Provider.sort(Object.values(database["openai"].models))
    const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

    if (isPlausibleSecretValue(codexAuth?.OPENAI_API_KEY)) {
      const key = codexAuth.OPENAI_API_KEY.trim()
      const targetID = "cli:codex:api"
      candidates.push({
        providerID: "openai",
        providerName: database["openai"].name,
        status: "activatable",
        sourceKind: "external_cli",
        sourceName: "OpenAI Codex CLI",
        sourceRank: 97,
        envVarName: "OPENAI_API_KEY",
        materialDigest: sha256Text("opencorvus.discovery.secret.v1", `codex:api:${key}`),
        action: {
          kind: "activate",
          targetID,
          credentialKind: "api_key",
          modelCount: sortedModels.length,
          sampleModels,
        },
        activation: {
          targetID,
          credentialKind: "api_key",
          modelCount: sortedModels.length,
          sampleModels,
          auth: {
            type: "api",
            key,
          },
        },
      })
    } else if (
      isPlausibleSecretValue(codexAuth?.tokens?.access_token) &&
      isPlausibleSecretValue(codexAuth?.tokens?.refresh_token)
    ) {
      const access = codexAuth.tokens.access_token.trim()
      const refresh = codexAuth.tokens.refresh_token.trim()
      const idToken = typeof codexAuth.tokens.id_token === "string" ? codexAuth.tokens.id_token.trim() : undefined
      const explicitAccountId =
        typeof codexAuth.tokens.account_id === "string" && codexAuth.tokens.account_id.trim()
          ? codexAuth.tokens.account_id.trim()
          : undefined
      const accountId =
        explicitAccountId ??
        extractAccountId({
          id_token: idToken ?? "",
          access_token: access,
          refresh_token: refresh,
        })
      const rawClaims = parseJwtClaims(access) as { exp?: unknown } | undefined
      const expires = typeof rawClaims?.exp === "number" && Number.isFinite(rawClaims.exp) ? rawClaims.exp * 1000 : 0
      const codexCachedModels = await loadCodexCachedModels(codexHome)
      const missingCodexModels: Record<string, ModelsDev.Model> = {}
      for (const [id, model] of Object.entries(codexCachedModels)) {
        if (!database["openai"].models[id]) missingCodexModels[id] = model
      }
      const codexModels = sortedModels.filter((m) => isCodexOAuthModelAllowed(m.api.id))
      const codexModelIDs = [
        ...codexModels.map((m) => m.id),
        ...Object.keys(missingCodexModels).filter((id) => !codexModels.some((m) => m.id === id)),
      ]
      const codexSampleModels = codexModelIDs.slice(0, 3)
      const targetID = "cli:codex:oauth"
      candidates.push({
        providerID: "openai",
        providerName: database["openai"].name,
        status: "activatable",
        sourceKind: "external_cli",
        sourceName: "OpenAI Codex CLI",
        sourceRank: 97,
        materialDigest: sha256Text("opencorvus.discovery.secret.v1", `codex:oauth:${refresh}`),
        action: {
          kind: "activate",
          targetID,
          credentialKind: "oauth",
          ...(codexModelIDs.length > 0 ? { modelCount: codexModelIDs.length, sampleModels: codexSampleModels } : {}),
        },
        activation: {
          targetID,
          credentialKind: "oauth",
          ...(codexModelIDs.length > 0 ? { modelCount: codexModelIDs.length, sampleModels: codexSampleModels } : {}),
          ...(Object.keys(missingCodexModels).length > 0 ? { catalogSeedModels: missingCodexModels } : {}),
          auth: {
            type: "oauth",
            methodID: "chatgpt-browser",
            refresh,
            access,
            expires,
            ...(accountId ? { accountId } : {}),
          },
        },
      })
    } else if (Boolean(which("codex")) || (await pathExists(codexHome))) {
      const method = pickAuthMethod(authMethods?.["openai"], "oauth")
      candidates.push({
        providerID: "openai",
        providerName: database["openai"].name,
        status: "auth_required",
        sourceKind: "external_cli",
        sourceName: "OpenAI Codex CLI",
        sourceRank: 72,
        materialDigest: sha256Text("opencorvus.discovery.cli.v1", "openai:codex"),
        action: {
          kind: "provider_auth",
          ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
          methodType: method.methodType,
          methodLabel: method.methodLabel,
        },
      })
    }
  }

  // 5b. Anthropic Claude Code (~/.claude/settings.json, ~/.claude.json, or `claude` binary)
  if (isAllowed("anthropic") && !connected["anthropic"] && database["anthropic"]) {
    const claudeDir = path.join(home, ".claude")
    const [claudeSettings, claudeDotJson] = await Promise.all([
      readJsonBounded<{
        env?: Record<string, unknown>
      }>(path.join(claudeDir, "settings.json")),
      readJsonBounded<{
        primaryApiKey?: unknown
      }>(path.join(home, ".claude.json")),
    ])

    const settingsEnv = isRecord(claudeSettings?.env) ? claudeSettings.env : undefined
    const claudeKeyCandidate = isPlausibleSecretValue(settingsEnv?.ANTHROPIC_API_KEY)
      ? { key: settingsEnv.ANTHROPIC_API_KEY.trim(), envVarName: "ANTHROPIC_API_KEY" }
      : isPlausibleSecretValue(settingsEnv?.ANTHROPIC_AUTH_TOKEN)
        ? { key: settingsEnv.ANTHROPIC_AUTH_TOKEN.trim(), envVarName: "ANTHROPIC_AUTH_TOKEN" }
        : isPlausibleSecretValue(claudeDotJson?.primaryApiKey)
          ? { key: claudeDotJson.primaryApiKey.trim(), envVarName: undefined }
          : undefined

    const customBaseURL = normalizeClaudeCodeAnthropicBaseURL(settingsEnv?.ANTHROPIC_BASE_URL)
    const sortedModels = Provider.sort(Object.values(database["anthropic"].models))
    const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

    if (claudeKeyCandidate) {
      const targetID = "cli:claude:api"
      candidates.push({
        providerID: "anthropic",
        providerName: database["anthropic"].name,
        status: "activatable",
        sourceKind: "external_cli",
        sourceName: "Claude Code",
        sourceRank: 97,
        ...(claudeKeyCandidate.envVarName ? { envVarName: claudeKeyCandidate.envVarName } : {}),
        ...(customBaseURL ? { detail: customBaseURL } : {}),
        materialDigest: sha256Text(
          "opencorvus.discovery.secret.v1",
          `claude:${claudeKeyCandidate.envVarName}:${claudeKeyCandidate.key}:${customBaseURL ?? ""}`,
        ),
        action: {
          kind: "activate",
          targetID,
          credentialKind: "api_key",
          modelCount: sortedModels.length,
          sampleModels,
          ...(customBaseURL ? { hasCustomBaseURL: true } : {}),
        },
        activation: {
          targetID,
          credentialKind: "api_key",
          modelCount: sortedModels.length,
          sampleModels,
          ...(customBaseURL ? { hasCustomBaseURL: true } : {}),
          auth: {
            type: "api",
            key: claudeKeyCandidate.key,
            metadata: { authMethod: claudeKeyCandidate.envVarName === "ANTHROPIC_AUTH_TOKEN" ? "bearer" : "x-api-key" },
          },
          ...(customBaseURL
            ? {
                globalProviderPatch: {
                  options: {
                    baseURL: customBaseURL,
                  },
                },
              }
            : {}),
        },
      })
    } else if (Boolean(which("claude")) || (await pathExists(claudeDir)) || Boolean(claudeDotJson)) {
      const method = pickAuthMethod(authMethods?.["anthropic"], "api")
      candidates.push({
        providerID: "anthropic",
        providerName: database["anthropic"].name,
        status: "auth_required",
        sourceKind: "external_cli",
        sourceName: "Claude Code",
        sourceRank: 72,
        materialDigest: sha256Text("opencorvus.discovery.cli.v1", "anthropic:claude"),
        action: {
          kind: "provider_auth",
          ...(method.methodIndex !== undefined ? { methodIndex: method.methodIndex } : {}),
          methodType: method.methodType,
          methodLabel: method.methodLabel,
        },
      })
    }
  }

  // 5c. Google Gemini CLI (~/.gemini/.env, ~/.gemini/oauth_creds.json, or `gemini` binary)
  if (isAllowed("google") && !connected["google"] && database["google"]) {
    const geminiDir = path.join(home, ".gemini")
    const geminiEnvText = await readTextBounded(path.join(geminiDir, ".env"))
    const geminiVars = geminiEnvText ? parseStaticEnvAssignments(geminiEnvText, "posix") : {}
    const geminiVarName = ["GEMINI_API_KEY", "GOOGLE_GENERATIVE_AI_API_KEY", "GOOGLE_API_KEY"].find((name) =>
      isPlausibleSecretValue(geminiVars[name]),
    )

    if (geminiVarName) {
      const key = geminiVars[geminiVarName]!.trim()
      const targetID = "cli:gemini:api"
      const sortedModels = Provider.sort(Object.values(database["google"].models))
      const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)
      candidates.push({
        providerID: "google",
        providerName: database["google"].name,
        status: "activatable",
        sourceKind: "external_cli",
        sourceName: "Gemini CLI",
        sourceRank: 97,
        envVarName: geminiVarName,
        materialDigest: sha256Text("opencorvus.discovery.secret.v1", `gemini:${geminiVarName}:${key}`),
        action: {
          kind: "activate",
          targetID,
          credentialKind: "api_key",
          modelCount: sortedModels.length,
          sampleModels,
        },
        activation: {
          targetID,
          credentialKind: "api_key",
          modelCount: sortedModels.length,
          sampleModels,
          auth: {
            type: "api",
            key,
          },
        },
      })
    } else if (
      Boolean(which("gemini")) ||
      (await pathExists(path.join(geminiDir, "oauth_creds.json"))) ||
      (await pathExists(path.join(geminiDir, "settings.json")))
    ) {
      const providerID = googleOAuthConfigured ? "google-ai-plan" : "google"
      const method = pickAuthMethod(authMethods?.[providerID], googleOAuthConfigured ? "oauth" : "api")
      candidates.push({
        providerID,
        providerName: database[providerID].name,
        status: "auth_required",
        sourceKind: "external_cli",
        sourceName: "Gemini CLI",
        sourceRank: 72,
        materialDigest: sha256Text(
          "opencorvus.discovery.cli.v1",
          `google:gemini:${googleOAuthConfigured ? "oauth" : "api"}`,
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

  // 5d. OpenCode CLI (opencode/auth.json across XDG / macOS / Windows paths)
  const opencodeAuthPaths = Array.from(
    new Set(
      [
        processEnv.XDG_DATA_HOME ? path.join(processEnv.XDG_DATA_HOME, "opencode", "auth.json") : undefined,
        path.join(home, ".local", "share", "opencode", "auth.json"),
        platform === "darwin" ? path.join(home, "Library", "Application Support", "opencode", "auth.json") : undefined,
        processEnv.LOCALAPPDATA ? path.join(processEnv.LOCALAPPDATA, "opencode", "auth.json") : undefined,
        processEnv.APPDATA ? path.join(processEnv.APPDATA, "opencode", "auth.json") : undefined,
      ].filter((v): v is string => Boolean(v)),
    ),
  )

  for (const opencodeAuthPath of opencodeAuthPaths) {
    const rawJson = await readJsonBounded<Record<string, unknown>>(opencodeAuthPath)
    if (!isRecord(rawJson)) continue
    for (const [providerID, rawEntry] of Object.entries(rawJson)) {
      const declaration = database[providerID]
      if (!declaration || !isAllowed(providerID) || connected[providerID]) continue
      const unwrapped = isRecord(rawEntry) && "info" in rawEntry ? rawEntry.info : rawEntry
      const parsedAuth = Auth.Info.safeParse(unwrapped)
      if (!parsedAuth.success) continue
      const info = parsedAuth.data
      const sortedModels = Provider.sort(Object.values(declaration.models))
      const sampleModels = sortedModels.slice(0, 3).map((m) => m.id)

      if (info.type === "api" && isPlausibleSecretValue(info.key)) {
        const hasMetadata = Boolean(info.metadata && Object.keys(info.metadata).length > 0)
        if (!hasMetadata && !canActivateWithSingleApiKey(providerID, declaration, "API_KEY", processEnv)) {
          continue
        }
        const targetID = `cli:opencode:${providerID}`
        candidates.push({
          providerID,
          providerName: declaration.name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "OpenCode CLI",
          sourceRank: 93,
          materialDigest: sha256Text("opencorvus.discovery.secret.v1", `opencode:api:${providerID}:${info.key}`),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
          },
          activation: {
            targetID,
            credentialKind: "api_key",
            modelCount: sortedModels.length,
            sampleModels,
            auth: info,
          },
        })
      } else if (info.type === "oauth" && isOpenCodeOAuthImportable(providerID, info, googleOAuthConfigured)) {
        const oauthModels =
          providerID === "openai" ? sortedModels.filter((m) => isCodexOAuthModelAllowed(m.api.id)) : sortedModels
        const oauthSampleModels = oauthModels.slice(0, 3).map((m) => m.id)
        const targetID = `cli:opencode:${providerID}`
        candidates.push({
          providerID,
          providerName: declaration.name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "OpenCode CLI",
          sourceRank: 93,
          materialDigest: sha256Text("opencorvus.discovery.secret.v1", `opencode:oauth:${providerID}:${info.refresh}`),
          action: {
            kind: "activate",
            targetID,
            credentialKind: "oauth",
            ...(oauthModels.length > 0 ? { modelCount: oauthModels.length, sampleModels: oauthSampleModels } : {}),
          },
          activation: {
            targetID,
            credentialKind: "oauth",
            ...(oauthModels.length > 0 ? { modelCount: oauthModels.length, sampleModels: oauthSampleModels } : {}),
            auth: info,
          },
        })
      } else if (
        info.type === "external" &&
        info.methodID.trim() &&
        info.metadata &&
        Object.keys(info.metadata).length > 0
      ) {
        const targetID = `cli:opencode:${providerID}`
        candidates.push({
          providerID,
          providerName: declaration.name,
          status: "activatable",
          sourceKind: "external_cli",
          sourceName: "OpenCode CLI",
          sourceRank: 93,
          materialDigest: sha256Text(
            "opencorvus.discovery.secret.v1",
            `opencode:external:${providerID}:${info.methodID}:${JSON.stringify(info.metadata)}`,
          ),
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
            auth: info,
          },
        })
      }
    }
    break
  }
}
