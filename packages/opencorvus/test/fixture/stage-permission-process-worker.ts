import "../../src/application/composition"
import fs from "node:fs/promises"

const phase = process.argv[2]
const projectDirectory = process.env.OPENCORVUS_STAGE_PROCESS_PROJECT
const stateFile = process.env.OPENCORVUS_STAGE_PROCESS_STATE
if (!phase || !projectDirectory || !stateFile) throw new Error("stage process worker requires phase/project/state")

const state = JSON.parse(await fs.readFile(stateFile, "utf8")) as { requestID: string; providerID: string; modelID: string }
if (phase === "approve") {
  const { Instance } = await import("../../src/project/instance")
  const { PermissionAuthority } = await import("../../src/permission/authority")
  const { Provider } = await import("../../src/provider/provider")
  let deferred = false
  await Instance.provide({
    directory: projectDirectory,
    fn: async () => {
      try {
        await PermissionAuthority.reply({ requestID: state.requestID, decision: "allow_once", actorID: "process-b" })
      } catch (error) {
        if (!Provider.ModelNotFoundError.isInstance(error) ||
            error.data.providerID !== state.providerID || error.data.modelID !== state.modelID) throw error
        deferred = true
      }
    },
  })
  if (!deferred) throw new Error("process B did not persist approval before its explicit recovery failure")
  await Instance.disposeAll()
} else if (phase === "recover") {
  const { Instance } = await import("../../src/project/instance")
  await Instance.provide({ directory: projectDirectory, init: async () => {}, fn: async () => {} })
  await Instance.disposeAll()
} else {
  throw new Error(`unknown stage process phase ${phase}`)
}
