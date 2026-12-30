import type { EditableConfig } from "../../../services/config"

export function removeProjectApiKeyOverride(cfg: EditableConfig, providerId: string): void {
  const providers =
    cfg.provider && typeof cfg.provider === "object" && !Array.isArray(cfg.provider) ? cfg.provider : null
  if (!providers) return
  const current =
    providers[providerId] && typeof providers[providerId] === "object" && !Array.isArray(providers[providerId])
      ? { ...providers[providerId] }
      : null
  if (!current) return
  const options =
    current.options && typeof current.options === "object" && !Array.isArray(current.options)
      ? { ...current.options }
      : null
  if (options && Object.hasOwn(options, "apiKey")) delete options.apiKey
  if (options && Object.keys(options).length > 0) current.options = options
  else delete current.options
  if (Object.keys(current).length === 0) delete providers[providerId]
  else providers[providerId] = current
  if (Object.keys(providers).length === 0) delete cfg.provider
}

export function removeDisabledProvider(cfg: EditableConfig, providerId: string): void {
  if (!Array.isArray(cfg.disabled_providers)) return
  cfg.disabled_providers = cfg.disabled_providers.filter((id: unknown) => id !== providerId)
  if (cfg.disabled_providers.length === 0) delete cfg.disabled_providers
}

export function allowProviderInConfig(
  cfg: EditableConfig,
  providerId: string,
  effectiveAllowedProviders?: readonly string[],
  effectiveDisabledProviders?: readonly string[],
  preserveEmptyDisabledOverride = false,
): void {
  if (Array.isArray(cfg.disabled_providers)) {
    const remaining = cfg.disabled_providers.filter((id: unknown) => id !== providerId)
    if (remaining.length > 0 || (preserveEmptyDisabledOverride && effectiveDisabledProviders?.includes(providerId))) {
      cfg.disabled_providers = remaining
    } else {
      delete cfg.disabled_providers
    }
  } else if (effectiveDisabledProviders?.includes(providerId)) {
    cfg.disabled_providers = effectiveDisabledProviders.filter((id) => id !== providerId)
  }
  if (Array.isArray(cfg.enabled_providers)) {
    const existing = cfg.enabled_providers.filter((id: unknown): id is string => typeof id === "string")
    if (!existing.includes(providerId)) cfg.enabled_providers = [...existing, providerId]
    return
  }
  if (effectiveAllowedProviders && effectiveAllowedProviders.length > 0 && !effectiveAllowedProviders.includes(providerId)) {
    cfg.enabled_providers = [...new Set([...effectiveAllowedProviders, providerId])]
  }
}
