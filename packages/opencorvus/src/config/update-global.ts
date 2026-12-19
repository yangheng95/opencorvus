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
  try {
    const next = await mutate()
    await Config.publishGlobalConfigSettlement()
    return next
  } catch (error) {
    if (error instanceof Config.GlobalConfigCommittedReconcileError) await Config.publishGlobalConfigSettlement()
    throw error
  }
}
