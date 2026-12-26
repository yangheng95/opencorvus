import { Config } from "./config"

export async function updateGlobalConfigPatch(patch: Config.ProjectMergePatch) {
  return commitGlobalConfigMutation(() => Config.updateGlobalPatch(patch))
}

export async function updateGlobalConfigPatchAtomic(
  resolve: (
    currentGlobal: Config.Info,
    currentWritable: Config.Source,
  ) => Config.ProjectMergePatch | Promise<Config.ProjectMergePatch>,
) {
  return commitGlobalConfigMutation(() => Config.updateGlobalPatchAtomic(resolve))
}

async function commitGlobalConfigMutation(mutate: () => Promise<Config.Info>): Promise<Config.Info> {
  let next: Config.Info
  let failure: Config.GlobalConfigCommittedReconcileError | undefined
  try {
    next = await mutate()
  } catch (error) {
    if (!(error instanceof Config.GlobalConfigCommittedReconcileError)) throw error
    failure = error
    next = error.config
  }
  try {
    await Config.publishGlobalConfigSettlement()
  } catch (error) {
    throw new Config.GlobalConfigCommittedReconcileError([...(failure?.errors ?? []), error], next)
  }
  if (failure) throw failure
  return next
}
