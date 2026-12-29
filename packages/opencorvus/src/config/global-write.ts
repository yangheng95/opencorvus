import { managedRoot } from "@/skill/replacement-publication"
import { configEffects } from "@/application/execution"
import { SkillReadDiagnostics } from "@/skill/read-diagnostics"
import path from "path"
import os from "os"
import { Global } from "../global"
import { ConfigCandidateValidationError } from "./candidate-error"
import { ProjectInstanceContext } from "../project/instance-context"
import { Filesystem } from "@/util/filesystem"
import { Info, type Source } from "./schema"
import { resolveGlobalCandidate, readOnlyProjectSnapshot } from "./read"
import { log, TestHooks, GlobalConfigCommittedReconcileError, type ProjectMergePatch } from "./core"
import { stateSource, resetAllProjectStates } from "./project"
import { legacyBuiltinKinds, conversationAgents } from "./plugins"
import { global, assertGlobalConfigFile } from "./global"
import {
  refreshGlobalObservation,
  settleProjectRuntimeTransition,
  currentProjectState,
  runtimeConfigsEqual,
} from "./peers"
import { withMutationOwner } from "./project-write"
import { configGenerationOwner, ConfigGenerationReentrantMutationError, withConfigGenerationWrite } from "./generation"
import { writeConfigFile } from "./file"
import { parseEffectiveConfig } from "./parse"

type GlobalProjectTransition = {
  directory: string
  before: Info
  after: Info
  rewarm: boolean
}

async function globalProjectDirectories(): Promise<string[]> {
  const [{ Instance }, { Project }] = await Promise.all([import("@/project/instance"), import("@/project/project")])
  const candidates = [...Project.registeredDirectories()]
  await Instance.forEachActive({
    fn() {
      if (!Project.isReplay(Instance.project.id) && Project.findByRegisteredDirectory(Instance.directory)) {
        candidates.push(Instance.directory)
      }
    },
  })
  const uniqueDirectories = [...new Set(candidates.map((directory) => Filesystem.resolve(directory)))]
  const globalConfigRoot = Filesystem.resolve(Global.Path.config)
  const present: string[] = []
  for (const directory of uniqueDirectories) {
    if (Filesystem.contains(globalConfigRoot, directory)) {
      log.warn("skipping global configuration directory mistakenly registered as a project", { directory })
      continue
    }
    if (!(await Filesystem.exists(directory))) {
      log.warn("skipping offline registered project directory during global config validation", { directory })
      continue
    }
    present.push(directory)
  }
  return present
}

async function commitGlobalCandidate(
  merged: Source,
  existing: Source,
  persist: (candidate: Info) => Promise<void>,
  explicitVariant: boolean,
): Promise<{ directories: string[]; transitions: GlobalProjectTransition[] }> {
  const previousGlobal = await resolveGlobalCandidate(existing)
  const effectiveGlobal = await resolveGlobalCandidate(merged)
  const managedSkillRoot = managedRoot()
  for (const configuredPath of effectiveGlobal.skills?.paths ?? []) {
    const expanded = Filesystem.expandHomePrefix(configuredPath, Global.Path.home)
    const resolved = path.isAbsolute(expanded) ? expanded : path.resolve(Global.Path.config, expanded)
    if (Filesystem.contains(managedSkillRoot, resolved) && !(await Filesystem.isDir(resolved))) {
      throw new ConfigCandidateValidationError({
        message: `Managed Skill path does not exist: ${resolved}`,
      })
    }
  }
  const directories = await SkillReadDiagnostics.phase("config.global.projects", globalProjectDirectories)
  log.debug("global mutation project inventory", {
    projects: directories.length,
    loaded: stateSource.inspectAll().length,
  })
  const { Instance } = await import("@/project/instance")
  const transitions = await Instance.withRetainedProjectIdentities({
    directories,
    fn: () =>
      commitGlobalProjectCandidates(
        previousGlobal,
        effectiveGlobal,
        merged,
        () => persist(effectiveGlobal),
        directories,
        explicitVariant,
      ),
  })
  return { directories, transitions }
}

function assertProjectMcpOwnership(directory: string, before: Source, after: Source) {
  for (const name of legacyBuiltinKinds) {
    const assigned = (source: Source, agent: (typeof conversationAgents)[number]) => {
      const refs = source.primary_assistant_capabilities?.[agent]?.mcp_servers
      return refs?.enabled?.includes(name) || refs?.disabled?.includes(name) || false
    }
    if (
      Boolean(before.mcp?.[name]) !== Boolean(after.mcp?.[name]) ||
      conversationAgents.some((agent) => assigned(before, agent) !== assigned(after, agent))
    ) {
      throw new ConfigCandidateValidationError({
        message: `Global MCP change would reassign ${name} in ${directory}. Resolve its project settings first.`,
      })
    }
  }
}

async function commitGlobalProjectCandidates(
  previousGlobal: Info,
  effectiveGlobal: Info,
  merged: Source,
  persist: () => Promise<void>,
  directories: readonly string[],
  explicitVariant: boolean,
) {
  const { validate: validateConfigCandidate } = configEffects.get()
  const { Instance } = await import("@/project/instance")
  const loadedDirectories = new Set(stateSource.inspectAll().map((entry) => Filesystem.resolve(entry.key)))
  const { ProjectDirectoryAdmission } = await import("@/project/directory-admission")
  const outcomes = await ProjectDirectoryAdmission.registrationBatch({
    concurrency: os.availableParallelism(),
    items: directories,
    run: async (directory) =>
      await Instance.provideProjectIdentity({
        directory,
        fn: async (): Promise<GlobalProjectTransition> => {
          const worktree = Instance.worktree
          const previous = await SkillReadDiagnostics.phase("config.global.before", () =>
            readOnlyProjectSnapshot(directory, worktree),
          )
          const candidate = await SkillReadDiagnostics.phase("config.global.after", () =>
            readOnlyProjectSnapshot(directory, worktree, merged),
          )
          const before = previous.config
          const after = candidate.config
          assertProjectMcpOwnership(directory, previous.projectSource, candidate.projectSource)
          await validateConfigCandidate({
            config: after,
            previousConfig: before,
            root: "global config",
            projectDirectory: directory,
            projectOwnedCapabilities: true,
          })
          return {
            directory,
            before,
            after,
            rewarm: loadedDirectories.has(Filesystem.resolve(directory)),
          }
        },
      }),
  })
  const transitions: GlobalProjectTransition[] = []
  for (const outcome of outcomes) {
    if (outcome.status === "rejected") throw outcome.reason
    transitions.push(outcome.value)
  }
  await validateConfigCandidate({
    config: effectiveGlobal,
    previousConfig: previousGlobal,
    explicitVariant,
    root: "global config",
    providerScope: "global",
  })
  await TestHooks.beforeGlobalPersist?.()
  await SkillReadDiagnostics.phase("config.global.persist", persist)
  global.reset()
  await refreshGlobalObservation()
  await SkillReadDiagnostics.phase("config.global.reset", resetAllProjectStates)
  return transitions
}

async function reconcileGlobalProjectTransitions(transitions: readonly GlobalProjectTransition[]) {
  const [{ Instance }, Provider, NativeAgentRegistryLifecycle] = await Promise.all([
    import("@/project/instance"),
    configEffects.get().provider(),
    configEffects.get().agents(),
  ])
  const cacheSettlements = await Promise.allSettled([Provider.resetAll(), NativeAgentRegistryLifecycle.resetAll()])
  await TestHooks.beforeGlobalRuntimeSettlement?.({
    transitions: transitions.map((transition) => ({
      directory: transition.directory,
      before: transition.before,
      after: transition.after,
    })),
  })
  const settled = await Promise.allSettled(
    transitions.map((transition) =>
      (async () => {
        await Instance.provideProjectIdentity({
          directory: transition.directory,
          fn: async () => {
            await settleProjectRuntimeTransition(
              {
                directory: transition.directory,
                before: transition.before,
                after: transition.after,
              },
              { resetDerivedCaches: false },
            )
          },
        })
        if (transition.rewarm) {
          const currentContext = ProjectInstanceContext.tryUse()
          const sameAmbientDirectory =
            currentContext !== undefined &&
            Filesystem.normalizeForCompare(Filesystem.resolve(currentContext.directory)) ===
              Filesystem.normalizeForCompare(Filesystem.resolve(transition.directory))
          if (sameAmbientDirectory) {
            const current = await currentProjectState()
            if (!runtimeConfigsEqual(current.config, transition.after)) {
              await settleProjectRuntimeTransition({
                directory: transition.directory,
                before: transition.after,
                after: current.config,
              })
            }
          } else {
            await Instance.tryProvideActive({
              directory: transition.directory,
              fn: async () => {
                const current = await currentProjectState()
                if (runtimeConfigsEqual(current.config, transition.after)) return
                await settleProjectRuntimeTransition({
                  directory: transition.directory,
                  before: transition.after,
                  after: current.config,
                })
              },
            })
          }
        }
      })(),
    ),
  )
  const failures = [...cacheSettlements, ...settled].filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  )
  if (failures.length > 0) {
    throw new AggregateError(failures.map((failure) => failure.reason))
  }
}

export async function writeGlobalMutation(
  patch: unknown | ((existing: Source) => unknown | Promise<unknown>),
  literalField?: "mcp",
) {
  if (configGenerationOwner.getStore()?.active) throw new ConfigGenerationReentrantMutationError()
  const target = await assertGlobalConfigFile()
  let committed: Info | undefined
  return SkillReadDiagnostics.phase("config.global.write", () =>
    withMutationOwner(async () => {
      const result = await withConfigGenerationWrite(() =>
        writeConfigFile(target, patch, {
          literalField,
          mode: 0o600,
          resolve: resolveGlobalCandidate,
          scope: "global",
          async commit(merged, persist, explicitVariant, existing) {
            const settlement = await commitGlobalCandidate(
              merged,
              existing,
              async (candidate) => {
                await persist()
                committed = candidate
              },
              explicitVariant,
            )
            return { written: merged, ...settlement }
          },
        }),
      )
      const { Instance } = await import("@/project/instance")
      await Instance.withRetainedProjectIdentities({
        directories: result.directories,
        fn: () => SkillReadDiagnostics.phase("config.global.reconcile", () => reconcileGlobalProjectTransitions(result.transitions)),
      })
      return parseEffectiveConfig(result.written, target)
    }),
  ).catch((error: unknown) => {
    if (!committed) throw error
    throw new GlobalConfigCommittedReconcileError(error instanceof AggregateError ? error.errors : [error], committed)
  })
}

export function assertNoProjectOwnedConfig(input: Record<string, unknown>) {
  for (const key of ["skill_mounts", "primary_assistant_capabilities", "local_environment"] as const) {
    if (Object.hasOwn(input, key)) {
      throw new Error(`${key} is project-owned and cannot be written to global configuration.`)
    }
  }
}

export async function writeGlobal(config: Info) {
  assertNoProjectOwnedConfig(config)
  return writeGlobalMutation(config)
}

export async function updateGlobalPatch(patch: ProjectMergePatch) {
  assertNoProjectOwnedConfig(patch)
  return updateGlobalPatchAtomic(() => patch)
}

export async function updateGlobalPatchAtomic(
  resolve: (currentGlobal: Info, currentWritable: Source) => ProjectMergePatch | Promise<ProjectMergePatch>,
) {
  return writeGlobalMutation(async (currentWritable) => {
    const effective = await resolveGlobalCandidate(currentWritable)
    const patch = await resolve(effective, structuredClone(currentWritable))
    assertNoProjectOwnedConfig(patch)
    return patch
  })
}
