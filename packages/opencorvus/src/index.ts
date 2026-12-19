import { installEarlyProcessShims } from "./runtime/shims"

installEarlyProcessShims()

const { runCli } = await import("./cli")
await runCli()
