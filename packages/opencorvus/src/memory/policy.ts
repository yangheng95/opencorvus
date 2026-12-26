import { GlobalMemoryTokenLimit } from "@/config/schema"
import type { Config } from "@/config/config"

type Settings = NonNullable<Config.Info["experimental"]>["memory"]

export function memoryPolicy(...settings: Settings[]) {
  const enabled = settings.every(memory => memory?.enabled !== false)
  return {
    enabled,
    injection: enabled && settings.every(memory => memory?.auto_inject !== false),
    extraction: enabled && settings.every(memory => memory?.rollout_extraction !== false),
    globalEnabled: enabled && settings.every(memory => memory?.global_enabled !== false),
  }
}

export function globalMemoryPolicy(memory: Settings) {
  return {
    enabled: memoryPolicy(memory).globalEnabled,
    tokenLimit: GlobalMemoryTokenLimit.parse(memory?.global_token_limit),
  }
}
