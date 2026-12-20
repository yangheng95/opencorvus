import { activeModelReferences } from "@/config/model-references"
import path from "path"
import { acquireProcessLock } from "@/util/process-lock"
import fs from "fs/promises"
import z from "zod"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { updateGlobalConfigPatchAtomic } from "@/config/update-global"
import { Global } from "@/global"
import { Filesystem } from "@/util/filesystem"
import { withKeyedLock } from "@/util/lock"

const removalLocks = new Map<string, Promise<unknown>>()
const ownerPath = path.join(Global.Path.data, "provider-removal-owner")

export const ProviderRemovalReceipt = z
  .object({
    providerID: z.string(),
    scope: z.enum(["project", "global"]),
    status: z.enum(["committed", "committed_with_residue"]),
    config: z.literal("committed"),
    removedReferences: z.array(z.array(z.string())),
    credential: z.enum(["removed", "absent", "residue"]),
    residue: z
      .array(
        z.object({
          owner: z.literal("credential"),
          message: z.string(),
        }),
      )
      .default([]),
  })
  .meta({ ref: "ProviderRemovalReceipt" })

export type ProviderRemovalReceipt = z.infer<typeof ProviderRemovalReceipt>

export function removalPatch(current: Config.Source, providerID: string) {
  const patch: Config.ProjectMergePatch = {
    provider: { [providerID]: null },
  }
  const disabled = (current.disabled_providers ?? []).filter((id) => id !== providerID)
  patch.disabled_providers = disabled.length > 0 ? disabled : null
  if (current.enabled_providers) patch.enabled_providers = current.enabled_providers.filter((id) => id !== providerID)
  const dependencies = activeModelReferences(current).filter((ref) => ref.providerID === providerID)
  for (const { path } of dependencies) {
    let node = patch
    for (const key of path.slice(0, -1)) {
      if (!Object.hasOwn(node, key)) node[key] = Object.create(null)
      node = node[key] as Config.ProjectMergePatch
    }
    node.model = null
  }
  return { patch, dependencies: dependencies.map((ref) => ref.path) }
}

export async function removeProvider(input: {
  providerID: string
  scope: "project" | "global"
}): Promise<ProviderRemovalReceipt> {
  await fs.mkdir(path.dirname(ownerPath), { recursive: true })
  await Filesystem.writeAtomicIfAbsent(ownerPath, "provider removal owner\n", 0o600)
  return withKeyedLock(removalLocks, ownerPath, async () => {
    const release = await acquireProcessLock(ownerPath, { realpath: false })
    try {
      let removedReferences: string[][] = []
      const resolve = (current: Config.Source) => {
        const { patch, dependencies } = removalPatch(current, input.providerID)
        removedReferences = dependencies
        return patch
      }
      if (input.scope === "global") await updateGlobalConfigPatchAtomic(resolve)
      else await Config.updateProjectPatchAtomic(resolve)

      try {
        const credential = await Auth.get(input.providerID)
        await Auth.remove(input.providerID)
        return ProviderRemovalReceipt.parse({
          providerID: input.providerID,
          scope: input.scope,
          status: "committed",
          config: "committed",
          removedReferences,
          credential: credential ? "removed" : "absent",
          residue: [],
        })
      } catch (error) {
        return ProviderRemovalReceipt.parse({
          providerID: input.providerID,
          scope: input.scope,
          status: "committed_with_residue",
          config: "committed",
          removedReferences,
          credential: "residue",
          residue: [
            {
              owner: "credential",
              message: error instanceof Error ? error.message : String(error),
            },
          ],
        })
      }
    } finally {
      await release()
    }
  })
}
