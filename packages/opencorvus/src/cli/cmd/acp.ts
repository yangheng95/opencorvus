import "@/application/composition"
import { commands } from "../command-info"
import path from "node:path"
import { cmd } from "./cmd"
import type { Server } from "@/server/server"
import { withNetworkOptions, resolveNetworkOptions } from "../network"

export async function listenForAcp(options: Server.ListenOptions) {
  const { listenWithRecoveredServerRuntime, requireRecoveredServerRuntime } = await import("../server-runtime")
  const { assertStartedTaskProjectRecoverySucceeded, recoverStartedTaskExecutions } = await import(
    "@/engine/host-recovery"
  )
  const { Instance } = await import("@/project/instance")
  const prepared = await requireRecoveredServerRuntime(
    await listenWithRecoveredServerRuntime({
      options,
      recover: async () => {
        const result = await recoverStartedTaskExecutions()
        assertStartedTaskProjectRecoverySucceeded(result)
      },
      disposeInstances: () => Instance.disposeAll(),
    }),
  )
  return prepared.server
}

export const AcpCommand = cmd({
  ...commands.acp,
  builder: (yargs) => {
    return withNetworkOptions(yargs).option("cwd", {
      describe: "working directory",
      type: "string",
      default: process.cwd(),
    })
  },
  handler: async (args) => {
    const { Log } = await import("@/util/log")
    const { AgentSideConnection, ndJsonStream } = await import("@agentclientprotocol/sdk")
    const { ACP } = await import("@/acp/agent")
    const { serverClientOptions } = await import("./server-client")
    const { createOpenCorvusClient } = await import("@opencorvus-ai/sdk")
    const { Instance } = await import("@/project/instance")
    const { InstanceBootstrap } = await import("@/project/bootstrap")
    process.env.OPENCORVUS_CLIENT = "acp"
    const log = Log.create({ service: "acp-command" })
    const cwd = path.resolve(args.cwd as string)
    const opts = await resolveNetworkOptions(args)
    const server = await listenForAcp(opts)
    try {
      await Instance.provide({
        directory: cwd,
        init: InstanceBootstrap,
        fn: async () => {
          const sdk = createOpenCorvusClient(serverClientOptions(server.url.origin))

          const input = new WritableStream<Uint8Array>({
            write(chunk) {
              return new Promise<void>((resolve, reject) => {
                process.stdout.write(chunk, (err) => {
                  if (err) {
                    reject(err)
                  } else {
                    resolve()
                  }
                })
              })
            },
          })
          const output = new ReadableStream<Uint8Array>({
            start(controller) {
              process.stdin.on("data", (chunk: Buffer) => {
                controller.enqueue(new Uint8Array(chunk))
              })
              process.stdin.on("end", () => controller.close())
              process.stdin.on("error", (err) => controller.error(err))
            },
          })

          const stream = ndJsonStream(input, output)
          const agent = await ACP.init({ sdk })

          new AgentSideConnection((conn) => {
            return agent.create(conn, { sdk })
          }, stream)

          log.info("setup connection")
          process.stdin.resume()
          await new Promise((resolve, reject) => {
            process.stdin.on("end", resolve)
            process.stdin.on("error", reject)
          })
        },
      })
    } finally {
      await server.stop(true)
    }
  },
})
