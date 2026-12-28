import { SandboxModeSchema as SandboxMode } from "@/sandbox/mode"
import { PermissionMode } from "@/permission/mode"
import { Sandbox } from "../sandbox"
import { ProjectInstanceContext } from "../project/instance-context"
import { Overlay, Info, isRecord } from "./schema"
import {
  managedSecurity, resolveSecurityPreset, applySecurityPresetOverlay, type ProjectMergePatch,
  recordConfigLayer, copyConfigMetadata,
} from "./core"
import { mergeWithNullDelete } from "./parse"

export class SecurityConflict extends Error {}

export function hasSecurityOverlay(patch: Overlay) {
  return patch.security_preset !== undefined || patch.permission_mode !== undefined || patch.sandbox !== undefined
}

function assertSecurityLimits(base: Info, result: Info, patch: Overlay) {
  const managed = managedSecurity.get(base)
  const limit = managed?.security_preset && resolveSecurityPreset(managed.security_preset)
  const permission = managed?.permission_mode ?? limit?.permission_mode
  const mode = managed?.sandbox?.mode ?? limit?.sandbox.mode
  const network = managed?.sandbox?.allow_network ?? limit?.sandbox.allow_network
  const root = ProjectInstanceContext.tryUse()?.directory ?? process.cwd()
  const options = { config: result.sandbox, securityPreset: result.security_preset }
  const policy = Sandbox.resolvePolicy(root, options)
  if (patch.security_preset || patch.sandbox?.mode) {
    const requested = Sandbox.resolvePolicy(root, { ...options, env: {} })
    if (policy.mode !== requested.mode || policy.allowNetwork !== requested.allowNetwork) {
      throw new SecurityConflict("Session sandbox conflicts with the server sandbox environment")
    }
  }
  if (
    (permission &&
      PermissionMode.options.indexOf(result.permission_mode) < PermissionMode.options.indexOf(permission)) ||
    (mode && SandboxMode.options.indexOf(policy.mode) > SandboxMode.options.indexOf(mode)) ||
    (managed?.sandbox?.require_kernel_isolation && !policy.requireKernelIsolation) ||
    (policy.allowNetwork && (network === false || (managed?.sandbox?.allowed_domains?.length && network !== true)))
  ) {
    throw new SecurityConflict("Session security would exceed managed policy")
  }
}

// THE single API for applying a sparse session overlay onto a base config.
// A session overlay is exactly an RFC 7396 merge-patch (sparse delta, null
// deletes a key), so this reuses the existing mergeWithNullDelete primitive
// rather than reimplementing deep/null-delete merge (single source — the
// overlay schema forbids array keys, so the file-load concat-array layering
// in mergeConfigConcatArrays is a different operation, not a parallel impl).
// `base` (the Instance-cached project config) MUST stay immutable: callers
// hold the resolved config and may mutate nested objects. mergeWithNullDelete
// only shallow-clones each touched level, so unpatched nested subtrees would
// alias `base` and a later mutation would silently pollute the shared cache
// (the exact §8.3 pollution this design exists to prevent). structuredClone
// fully de-aliases the result from `base`.
export function mergeOverlay(base: Info, patch: Overlay): Info {
  const merged = mergeWithNullDelete(base, patch)
  const result = structuredClone(applySecurityPresetOverlay(merged, patch)) as Info
  if (hasSecurityOverlay(patch)) assertSecurityLimits(base, result, patch)
  copyConfigMetadata(base, result)
  if (Object.keys(patch).length) recordConfigLayer(result, base, patch, "session")
  return result
}

/** Null belongs to an incoming merge patch. It cannot be a stored object member. */
export function parseStoredOverlay(raw: unknown = {}): Overlay {
  function check(value: unknown, path: string): void {
    if (value === null) throw new Error(`Stored session overlay contains a null at ${path}`)
    if (isRecord(value)) {
      for (const [key, child] of Object.entries(value)) check(child, `${path}.${key}`)
    }
  }
  const overlay = Overlay.parse(raw)
  check(overlay, "configOverlay")
  return overlay
}

export function applyOverlayPatch(current: Overlay, patch: Overlay): Overlay {
  return parseStoredOverlay(structuredClone(mergeWithNullDelete(current, patch)))
}

export function previewOverlayUpdate(base: Info, current: Overlay, patch: Overlay) {
  const nextOverlay = applyOverlayPatch(current, patch)
  const merged = mergeOverlay(base, nextOverlay)
  const effective = copyConfigMetadata(merged, Info.parse(merged))
  return { nextOverlay, effective }
}

export function mergePatch(base: Info, patch: ProjectMergePatch): Record<string, unknown> {
  return structuredClone(mergeWithNullDelete(base, patch)) as Record<string, unknown>
}
