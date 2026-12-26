import { t } from "./i18n"

const PERMISSION_EFFECT_LABEL_KEY: Readonly<Record<string, string>> = {
  read_local: "permission.effect.read_local",
  write_local: "permission.effect.write_local",
  process: "permission.effect.process",
  network_read: "permission.effect.network_read",
  external_effect: "permission.effect.external_effect",
  credential_release: "permission.effect.credential_release",
  destructive: "permission.effect.destructive",
}

/**
 * Canonical localized label for a Permission effect class shared across
 * live approval prompts and the persisted operation history ledger.
 */
export function permissionEffectLabel(effect: string | null | undefined): string {
  return effect && PERMISSION_EFFECT_LABEL_KEY[effect] ? t(PERMISSION_EFFECT_LABEL_KEY[effect]) : (effect ?? "")
}
