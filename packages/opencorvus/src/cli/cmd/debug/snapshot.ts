import { local } from "../../interactive/i18n"
import { cmd } from "../cmd"

export const SnapshotCommand = cmd({
  command: "snapshot",
  describe: local("snapshot debugging utilities", "快照调试工具"),
  builder: (yargs) => yargs.command(TrackCommand).command(PatchCommand).command(DiffCommand).demandCommand(),
  async handler() {},
})

const TrackCommand = cmd({
  command: "track",
  describe: local("track current snapshot state", "跟踪当前快照状态"),
  async handler() {
    const { Snapshot } = await import("../../../snapshot")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        console.log(JSON.stringify(await Snapshot.trackResult(), null, 2))
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

const PatchCommand = cmd({
  command: "patch <hash>",
  describe: local("show patch for a snapshot hash", "显示指定快照哈希的补丁"),
  builder: (yargs) =>
    yargs.positional("hash", {
      type: "string",
      description: local("snapshot hash", "快照哈希"),
      demandOption: true,
    }),
  async handler(args) {
    const { Snapshot } = await import("../../../snapshot")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        console.log(await Snapshot.patch(args.hash))
      },
      "identity",
      { persistRegistration: false },
    )
  },
})

const DiffCommand = cmd({
  command: "diff <hash>",
  describe: local("show diff for a snapshot hash", "显示指定快照哈希的差异"),
  builder: (yargs) =>
    yargs.positional("hash", {
      type: "string",
      description: local("snapshot hash", "快照哈希"),
      demandOption: true,
    }),
  async handler(args) {
    const { Snapshot } = await import("../../../snapshot")
    const { bootstrap } = await import("../../bootstrap")
    await bootstrap(
      process.cwd(),
      async () => {
        console.log(await Snapshot.diff(args.hash))
      },
      "identity",
      { persistRegistration: false },
    )
  },
})
