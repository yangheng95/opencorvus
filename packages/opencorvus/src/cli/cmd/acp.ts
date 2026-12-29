import "@/application/composition"
import { local } from "../interactive/i18n"
import { commands } from "../command-info"
import path from "node:path"
import { cmd } from "./cmd"
import type { Server } from "@/server/server"
import { coerceSingleString } from "./attach-options"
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

/** One reader owns standard input from construction through EOF or transport cancellation. */
export function acpInput(source: AsyncIterable<Uint8Array>) {
  const iterator = source[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const chunk = await iterator.next()
      if (chunk.done) controller.close()
      else controller.enqueue(chunk.value)
    },
    async cancel() {
      await iterator.return?.()
    },
  })
}

export const AcpCommand = cmd({
  ...commands.acp,
  builder: (yargs) => {
    return withNetworkOptions(yargs).option("cwd", {
      describe: local("working directory", "工作目录"),
      type: "string",
      requiresArg: true,
      coerce: coerceSingleString("--cwd"),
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
        persistRegistration: false,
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
          const output = acpInput(process.stdin)
          const { wrapStrictAcpStream } = await import("@/acp/mcp-servers")
          const agent = await ACP.init({ sdk })
          let active: InstanceType<typeof ACP.Agent> | undefined
          const connection = new AgentSideConnection(
            (conn) => {
              active = agent.create(conn, { sdk })
              return active
            },
            wrapStrictAcpStream(ndJsonStream(input, output)),
          )
          log.info("setup connection")
          try {
            await connection.closed
          } finally {
            await active?.close()
          }
        },
      })
    } finally {
      await server.stop(true)
    }
  },
})
