import type { Argv, InferredOptionTypes } from "yargs"
import { DEFAULT_MDNS_DOMAIN, DEFAULT_SERVER_HOST, DEFAULT_SERVER_PORT } from "../server/defaults"

const options = {
  port: {
    type: "number" as const,
    describe: "port to listen on",
    defaultDescription: String(DEFAULT_SERVER_PORT),
  },
  hostname: {
    type: "string" as const,
    describe: "hostname to listen on",
    defaultDescription: DEFAULT_SERVER_HOST,
  },
  mdns: {
    type: "boolean" as const,
    describe: "enable mDNS service discovery (defaults hostname to 0.0.0.0)",
    defaultDescription: "false",
  },
  "mdns-domain": {
    type: "string" as const,
    describe: "custom domain name for mDNS service",
    defaultDescription: DEFAULT_MDNS_DOMAIN,
  },
  cors: {
    type: "string" as const,
    array: true,
    describe: "additional domains to allow for CORS",
    default: [] as string[],
  },
}

export type NetworkOptions = InferredOptionTypes<typeof options>

export function withNetworkOptions<T>(yargs: Argv<T>) {
  return yargs.options(options)
}

export async function resolveNetworkOptions(args: NetworkOptions) {
  const { Config } = await import("../config/config")
  const { server } = await Config.global()
  const { mdns, hostname, port } = listener(args, server)
  const mdnsDomain = args["mdns-domain"] ?? server?.mdnsDomain ?? DEFAULT_MDNS_DOMAIN
  const configCors = server?.cors ?? []
  const argsCors = Array.isArray(args.cors) ? args.cors : args.cors ? [args.cors] : []
  const cors = [...configCors, ...argsCors]

  return { hostname, port, mdns, mdnsDomain, cors }
}

type Address = { hostname?: string; port?: number; mdns?: boolean }
function listener(args: Address, server?: Address) {
  const mdns = args.mdns ?? server?.mdns ?? false
  return {
    mdns,
    port: args.port ?? server?.port ?? DEFAULT_SERVER_PORT,
    hostname: args.hostname ?? server?.hostname ?? (mdns ? "0.0.0.0" : DEFAULT_SERVER_HOST),
  }
}
export function listenerURL(server?: Address) {
  const { hostname, port } = listener({}, server)
  const host =
    hostname === "0.0.0.0"
      ? "127.0.0.1"
      : hostname === "::"
        ? "[::1]"
        : hostname.includes(":") && !hostname.startsWith("[")
          ? "[" + hostname + "]"
          : hostname
  return "http://" + host + ":" + port
}
export async function configuredListener() {
  const { Config } = await import("../config/config")
  return listenerURL((await Config.global()).server)
}
