import { isDeepStrictEqual } from "node:util"
import { PromptProfile } from "@/agent/prompt-profile"
import { ConversationCapability } from "@/conversation/capability"
import { PromptProfileResolver } from "@/expert-squad/prompt-profile-resolver"
import { inspectTerminalConfigRegistry } from "@/system-terminal/default-profiles"
import type { Config } from "./config"
import { ConfigCandidateValidationError } from "./candidate-error"
import { SELECTABLE_DEFAULT_AGENT_IDS, SelectableDefaultAgentID } from "./assistant-schemas"
import { validateConfigModelReferences, validateProjectAuthoredModelReferences } from "./model-reference-validation"
import { assertAutomationsSupportedByConfigTransition } from "./automation-model-dependencies"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import { runInReadOnlyConfigValidation } from "./generation"
import { isWellFormedUnicode, LONE_SURROGATE_MESSAGE } from "@/util/unicode-schema"

export { ConfigCandidateValidationError }

function assertWellFormedConfigValue(value: unknown, path: string): void {
  if (typeof value === "string") {
    if (!isWellFormedUnicode(value)) {
      throw new ConfigCandidateValidationError({
        message: `${path}: ${LONE_SURROGATE_MESSAGE}`,
      })
    }
    return
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertWellFormedConfigValue(value[i], `${path}[${i}]`)
    }
    return
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      if (!isWellFormedUnicode(key)) {
        throw new ConfigCandidateValidationError({
          message: `${path}: config key contains invalid Unicode (${LONE_SURROGATE_MESSAGE})`,
        })
      }
      assertWellFormedConfigValue(entry, `${path}.${key}`)
    }
  }
}

export async function validateConfigCandidate(input: {
  config: Config.Info
  previousConfig?: Config.Info
  authoredProjectSource?: Config.Source
  previousProjectSource?: Config.Source
  allowExternallyRemovedSkills?: boolean
  allowBrokenActiveProfile?: boolean
  root: string
  projectDirectory?: string
  projectOwnedCapabilities?: boolean
  providerScope?: "project" | "global"
  explicitVariant?: boolean
}) {
  return runInReadOnlyConfigValidation(async () => {
  assertWellFormedConfigValue(input.config, input.root)
  if (
    input.config.default_agent !== undefined &&
    !SelectableDefaultAgentID.safeParse(input.config.default_agent).success
  ) {
    throw new ConfigCandidateValidationError({
      message: `${input.root}.default_agent: default agent "${input.config.default_agent}" is hidden or not selectable; use ${SELECTABLE_DEFAULT_AGENT_IDS.join(", ")}.`,
    })
  }
  if (
    input.config.terminal !== undefined &&
    !(input.previousConfig !== undefined && isDeepStrictEqual(input.previousConfig.terminal, input.config.terminal))
  ) {
    const inspected = inspectTerminalConfigRegistry(input.config.terminal)
    if (!inspected.ok) {
      throw new ConfigCandidateValidationError({
        message: `${input.root}.terminal: ${inspected.message}`,
      })
    }
  }
  await SkillReadDiagnostics.phase("config.validate.models", async () => {
    await validateConfigModelReferences(input.config, input.root, input.providerScope, input.explicitVariant === true)
    if (input.authoredProjectSource) {
      await validateProjectAuthoredModelReferences(
        input.config,
        input.authoredProjectSource,
        input.previousProjectSource,
        input.root,
      )
    }
    if (input.previousConfig) {
      await assertAutomationsSupportedByConfigTransition({
        scope: input.providerScope === "global" ? "global" : "project",
        errorScope: input.root === "global config" ? "global" : "project",
        previousConfig: input.previousConfig,
        candidateConfig: input.config,
        projectDirectory: input.projectDirectory,
      })
    }
  })
  try {
    const activeProfileID = PromptProfile.activeID(input.config)
    const unchangedPersistedProfile =
      input.previousConfig !== undefined && PromptProfile.activeID(input.previousConfig) === activeProfileID
    let activeProfileBroken = false
    try {
      await SkillReadDiagnostics.phase("config.validate.profile", () =>
        PromptProfileResolver.assertKnownProfileID({
          ...(input.providerScope === "global"
            ? { scope: "global" as const }
            : { projectDirectory: input.projectDirectory! }),
          profileID: activeProfileID,
          config: input.config,
        }),
      )
    } catch (profileError) {
      if (input.allowBrokenActiveProfile || unchangedPersistedProfile) {
        activeProfileBroken = true
      } else {
        throw profileError
      }
    }
    if (!input.projectOwnedCapabilities) return
    const loadCandidateSkills = async () => {
      const { Skill } = await import("@/skill/skill")
      return Object.values((await Skill.snapshotForConfig(input.config)).skills)
    }
    if (input.config.skill_mounts && !activeProfileBroken) {
      const candidateSkills = await loadCandidateSkills()
      await SkillReadDiagnostics.phase("config.validate.mounts", () =>
        PromptProfileResolver.assertSkillMountConfig({
          projectDirectory: input.projectDirectory!,
          config: input.config,
          defaultSkills: candidateSkills,
        }),
      )
    }
    await SkillReadDiagnostics.phase("config.validate.capabilities", () =>
      ConversationCapability.assertConfig(
        input.config,
        loadCandidateSkills,
        {
          previousConfig: input.previousConfig,
          allowExternallyRemovedSkills: input.allowExternallyRemovedSkills && !input.previousConfig,
        },
      ),
    )
  } catch (error) {
    if (ConversationCapability.InvalidAssignmentError.isInstance(error)) throw error
    throw new ConfigCandidateValidationError({
      message: error instanceof Error ? error.message : String(error),
    })
  }
  })
}
