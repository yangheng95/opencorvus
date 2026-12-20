import { installEarlyProcessShims } from "./runtime/shims"

installEarlyProcessShims()

const { Global } = await import("./global")
await Global.bootstrap()

const { runCli } = await import("./cli")
await runCli()
