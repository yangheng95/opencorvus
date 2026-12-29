import { Skill } from "@/skill/skill"
import { defaultSkillNameFromRef } from "@/skill/default-skill-ref"
import { assertSkillProjectionExecutable } from "@/skill/eligibility"
import { canonicalStringSet, compareCanonicalStrings } from "../projection-hash"
import { ExpertSquadRegistry } from "../registry"
import { type MaterializedExpertSquadCapabilities } from "../capability-grants"
import {
  type CapabilityResolutionContext,
  type ProductionSkillGrant,
  type ConfigLike,
  type ResolvedSchedulerCapability,
  type ResolvedWorkerCapability,
} from "./contract"
import { defaultToolNameFromRef } from "./digest"
import { SkillMountReferenceError } from "./package"

export function selectorSkillName(id: string): string {
  return `${id}-expert-squad`
}

export function cloneProductionSkill(skill: Skill.Info): Skill.Info {
  const taskSignals = skill.auto_detect?.task_signals
  return {
    ...skill,
    platforms: [...skill.platforms],
    auto_detect: skill.auto_detect
      ? {
          files: skill.auto_detect.files ? [...skill.auto_detect.files] : undefined,
          deps: skill.auto_detect.deps ? [...skill.auto_detect.deps] : undefined,
          task_signals: taskSignals
            ? {
                has_attachment_image: taskSignals.has_attachment_image,
                request_contains_url: taskSignals.request_contains_url,
                package_has_script: taskSignals.package_has_script ? [...taskSignals.package_has_script] : undefined,
                request_text_any: taskSignals.request_text_any ? [...taskSignals.request_text_any] : undefined,
              }
            : undefined,
        }
      : undefined,
    required_tools: [...skill.required_tools],
    bundle: skill.bundle
      ? {
          key: skill.bundle.key,
          skill: skill.bundle.skill,
          files: Object.fromEntries(
            Object.entries(skill.bundle.files).map(([file, content]) => [
              file,
              typeof content === "string" ? content : { ...content },
            ]),
          ),
        }
      : undefined,
  }
}

function packageSkillFromRef(pkg: ExpertSquadRegistry.LoadedPackage, ref: string): Skill.Info {
  const prepared = pkg.packageSkills.get(ref)
  if (!prepared) throw new Error(`Active expert squad ${pkg.id} has no prepared package skill ${ref}.`)
  const locationPath = prepared.snapshot.ref
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/")
  const location = `opencorvus-expert-squad-skill://${encodeURIComponent(pkg.namespace)}/${locationPath}?sha256=${prepared.snapshot.sha256}`
  const info = prepared.definition
  const taskSignals = info.auto_detect?.task_signals
  return {
    name: info.name,
    description: info.description,
    aliases: [...info.aliases],
    platforms: [...info.platforms],
    builtin: false,
    location,
    content: prepared.content,
    bundle: {
      key: prepared.snapshot.sha256,
      skill: prepared.bundle.skill,
      files: Object.fromEntries(
        Object.entries(prepared.bundle.files).map(([file, content]) => [
          file,
          typeof content === "string" ? content : { ...content },
        ]),
      ),
    },
    auto_detect: info.auto_detect
      ? {
          files: info.auto_detect.files ? [...info.auto_detect.files] : undefined,
          deps: info.auto_detect.deps ? [...info.auto_detect.deps] : undefined,
          task_signals: taskSignals
            ? {
                has_attachment_image: taskSignals.has_attachment_image,
                request_contains_url: taskSignals.request_contains_url,
                package_has_script: taskSignals.package_has_script ? [...taskSignals.package_has_script] : undefined,
                request_text_any: taskSignals.request_text_any ? [...taskSignals.request_text_any] : undefined,
              }
            : undefined,
        }
      : undefined,
    priority: info.priority,
    required_tools: [...info.required_tools],
    expires_at: info.expires_at,
  }
}

function manifestProductionSkillGrants(
  context: CapabilityResolutionContext,
  capabilities: MaterializedExpertSquadCapabilities,
  agentID: string,
): ProductionSkillGrant[] {
  const grants: ProductionSkillGrant[] = []
  const names = new Map<string, string>()
  const projectedToolIDs = new Set([
    ...capabilities.builtInToolIDs,
    ...capabilities.defaultToolRefs.map(defaultToolNameFromRef),
  ])
  const add = (grant: ProductionSkillGrant) => {
    assertSkillProjectionExecutable({
      capabilityRef: grant.ref,
      requiredTools: grant.skill.required_tools,
      projectedToolIDs,
      context: `Expert squad ${context.active.profileID} agent ${agentID}`,
    })
    const prior = names.get(grant.skill.name)
    if (prior) {
      throw new Error(
        `Active expert squad ${context.active.profileID} agent ${agentID} projects skill name ${JSON.stringify(grant.skill.name)} from both ${prior} and ${grant.ref}.`,
      )
    }
    names.set(grant.skill.name, grant.ref)
    grants.push(grant)
  }
  for (const ref of capabilities.defaultSkillRefs) {
    const name = defaultSkillNameFromRef(ref)
    const skill = context.defaultSkillsByName.get(name)
    if (!skill) {
      throw new Error(`Active expert squad ${context.active.profileID} projects missing default skill ${ref}.`)
    }
    add({
      kind: "production",
      authority: "manifest",
      source: "default",
      ref,
      agentIDs: [agentID],
      skill: cloneProductionSkill(skill),
    })
  }
  for (const ref of capabilities.packageSkillRefs) {
    const prepared = context.active.pkg.packageSkills.get(ref)
    if (!prepared) {
      throw new Error(`Active expert squad ${context.active.profileID} has no prepared package skill ${ref}.`)
    }
    add({
      kind: "production",
      authority: "manifest",
      source: "package",
      ref,
      agentIDs: [agentID],
      skill: packageSkillFromRef(context.active.pkg, ref),
      snapshot: prepared.snapshot,
    })
  }
  return grants
}

export function effectiveProductionSkillGrants(
  context: CapabilityResolutionContext,
  capabilities: MaterializedExpertSquadCapabilities,
  agentID: string,
  config: ConfigLike,
): ProductionSkillGrant[] {
  const manifest = manifestProductionSkillGrants(context, capabilities, agentID)
  const byDefaultRef = new Map(
    manifest.filter((grant) => grant.source === "default").map((grant) => [grant.ref, grant]),
  )
  const refByName = new Map(manifest.map((grant) => [grant.skill.name, grant.ref]))
  const overrides = config.skill_mounts?.[context.active.profileID]?.[agentID] ?? {}
  const operator: ProductionSkillGrant[] = []
  for (const [ref, enabled] of Object.entries(overrides).sort(([left], [right]) =>
    compareCanonicalStrings(left, right),
  )) {
    if (!enabled || byDefaultRef.has(ref)) continue
    const name = defaultSkillNameFromRef(ref)
    const skill = context.defaultSkillsByName.get(name)
    if (!skill) {
      throw new SkillMountReferenceError({
        expertSquadID: context.active.profileID,
        agentID,
        defaultSkillRef: ref,
        reason: "missing_default_skill",
        message: `Active expert squad ${context.active.profileID} agent ${agentID} skill_mounts references missing default skill ${ref}.`,
      })
    }
    const priorRef = refByName.get(name)
    if (priorRef) {
      throw new SkillMountReferenceError({
        expertSquadID: context.active.profileID,
        agentID,
        defaultSkillRef: ref,
        reason: "builtin_collision",
        message: `Active expert squad ${context.active.profileID} agent ${agentID} projects skill name ${JSON.stringify(name)} from both ${priorRef} and ${ref}.`,
      })
    }
    refByName.set(name, ref)
    operator.push({
      kind: "production",
      authority: "operator",
      source: "default",
      ref,
      agentIDs: [agentID],
      skill: cloneProductionSkill(skill),
    })
  }
  return [...manifest, ...operator]
}

export function mergeProductionSkillGrants(
  expertSquadID: string,
  capabilities: readonly (ResolvedSchedulerCapability | ResolvedWorkerCapability)[],
): ProductionSkillGrant[] {
  const byRef = new Map<string, ProductionSkillGrant>()
  const refByName = new Map<string, string>()
  for (const capability of capabilities) {
    for (const grant of capability.productionSkills) {
      const resourceKey = `${grant.source}:${grant.ref}`
      const key = `${grant.authority}:${resourceKey}`
      const priorRef = refByName.get(grant.skill.name)
      if (priorRef && priorRef !== resourceKey) {
        throw new Error(
          `Active expert squad ${expertSquadID} projects skill name ${JSON.stringify(grant.skill.name)} from both ${priorRef} and ${resourceKey}.`,
        )
      }
      refByName.set(grant.skill.name, resourceKey)
      const existing = byRef.get(key)
      if (!existing) {
        byRef.set(key, { ...grant, agentIDs: [...grant.agentIDs] })
        continue
      }
      existing.agentIDs = canonicalStringSet(
        [...existing.agentIDs, ...grant.agentIDs],
        `production skill ${grant.ref}.agentIDs`,
      )
    }
  }
  return [...byRef.values()].sort(
    (left, right) => compareCanonicalStrings(left.source, right.source) || compareCanonicalStrings(left.ref, right.ref),
  )
}
