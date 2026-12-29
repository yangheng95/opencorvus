import { EOL } from "node:os"
import { isCompiledBinaryRuntime } from "../../../runtime/compiled-binary"
import { CliInputError } from "../../error"
import { cmd } from "../cmd"
import { WORK_ARTIFACT_PROFILE_IDS, type WorkArtifactProfileID } from "../../../work-artifact/profile-registry"

export const WorkArtifactLifecycleCommand = cmd({
  command: "work-artifact-lifecycle",
  describe: false,
  builder: (yargs) =>
    yargs.option("artifact-profile", { type: "string", choices: WORK_ARTIFACT_PROFILE_IDS, default: "office.presentation@1" }),
  async handler(args) {
    if (process.env.OPENCORVUS_INTERNAL_WORK_ARTIFACT_ACCEPTANCE !== "1" || !isCompiledBinaryRuntime()) {
      throw new CliInputError({
        message: "Packaged Work Artifact acceptance is available only to the isolated release checker",
      })
    }
    const { bootstrap } = await import("../../bootstrap")
    const { runPackagedWorkArtifactAcceptance } = await import("../../../work-artifact/packaged-acceptance")
    const result = await bootstrap(process.env.OPENCORVUS_ORIGINAL_CWD ?? process.cwd(), () =>
      runPackagedWorkArtifactAcceptance({ profile: args["artifact-profile"] as WorkArtifactProfileID }),
    )
    process.stdout.write(`OPENCORVUS_WORK_ARTIFACT_ACCEPTANCE=${JSON.stringify(result)}${EOL}`)
  },
})

export const WorkArtifactAcceptanceDebugCommand = cmd({
  command: "debug",
  describe: false,
  builder: (yargs) => yargs.command(WorkArtifactLifecycleCommand).demandCommand(),
  async handler() {},
})
