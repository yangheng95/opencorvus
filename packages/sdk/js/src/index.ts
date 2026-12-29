export * from "./client.js"
export * from "./server.js"
export type { ProcessFacade } from "@opencorvus-ai/util/process"

import {
  createOpenCorvusClient as createOpenCorvusClientImpl,
  type OpenCorvusClientConfig,
  OpenCorvusClient,
} from "./client.js"
import { mergeHeaders } from "./gen/client/utils.gen.js"
import {
  combineServerStartupFailures,
  createOpenCorvusServer as createOpenCorvusServerImpl,
  type ServerOptions,
} from "./server.js"

export type OpenCorvusOptions = ServerOptions &
  OpenCorvusClientConfig & {
    initGit?: boolean
  }

export type { OpenCorvusClientConfig, ServerOptions }
export { OpenCorvusClient }
export const createOpenCorvusClient = createOpenCorvusClientImpl
export const createOpenCorvusServer = createOpenCorvusServerImpl

export async function createOpenCorvus(options?: OpenCorvusOptions) {
  if (options?.initGit === true && !options.directory) {
    throw new Error("createOpenCorvus initGit=true requires a directory")
  }

  const {
    hostname,
    port,
    signal,
    timeout,
    config,
    directory,
    username,
    password,
    initGit,
    baseUrl: _ignoredBaseUrl,
    ...clientOptions
  } = options ?? {}
  const auth = {
    username: username ?? process.env.OPENCORVUS_SERVER_USERNAME,
    password: password ?? process.env.OPENCORVUS_SERVER_PASSWORD,
  }
  const server = await createOpenCorvusServerImpl({
    ...auth,
    hostname,
    port,
    signal,
    timeout,
    config,
  })

  try {
    // A caller-supplied Authorization header must not replace the identity
    // selected for this owned launch. Leave standalone client behavior intact.
    if (auth.password && clientOptions.headers) {
      const headers = mergeHeaders(clientOptions.headers)
      headers.delete("authorization")
      clientOptions.headers = headers
    }
    const client = createOpenCorvusClientImpl({
      ...clientOptions,
      baseUrl: server.url,
      directory,
      ...auth,
    })

    if (initGit === true) {
      const result = await client.project.current2.initGit({ directory }, { responseStyle: "fields" })
      if (result.error) {
        throw new Error(`createOpenCorvus initGit failed: ${JSON.stringify(result.error)}`)
      }
    }

    return {
      client,
      server,
    }
  } catch (error) {
    try {
      await server.close()
    } catch (cleanup) {
      throw combineServerStartupFailures(error, [cleanup])
    }
    throw error
  }
}
