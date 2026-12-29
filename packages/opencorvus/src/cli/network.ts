import { NamedError } from "@opencorvus-ai/util/error"
import z from "zod"
import { local } from "./interactive/i18n"
import type { Argv, InferredOptionTypes } from "yargs"
import { DEFAULT_MDNS_DOMAIN, DEFAULT_SERVER_HOST, DEFAULT_SERVER_PORT } from "../server/defaults"

export const InvalidNetworkOptionError = NamedError.create(
  "CliInvalidNetworkOptionError",
  z.object({
    option: z.string(),
    value: z.string(),
    message: z.string(),
  }),
)

const options = {
  port: {
    type: "number" as const,
    requiresArg: true,
    describe: local("port to listen on (0 selects a free port)", "监听端口（0 表示由系统分配）"),
    defaultDescription: String(DEFAULT_SERVER_PORT),
  },
  hostname: {
    type: "string" as const,
    requiresArg: true,
    describe: local("hostname to listen on", "监听主机名"),
    defaultDescription: DEFAULT_SERVER_HOST,
  },
  mdns: {
    type: "boolean" as const,
    describe: local(
      "enable mDNS service discovery (defaults hostname to 0.0.0.0)",
      "启用 mDNS 服务发现（默认监听 0.0.0.0）",
    ),
    defaultDescription: "false",
  },
  "mdns-domain": {
    type: "string" as const,
    requiresArg: true,
    describe: local("custom domain name for mDNS service", "自定义 mDNS 服务域名"),
    defaultDescription: DEFAULT_MDNS_DOMAIN,
  },
  cors: {
    type: "string" as const,
    array: true,
    requiresArg: true,
    describe: local("additional domains to allow for CORS", "允许跨域资源共享（CORS）的其他域名"),
    default: [] as string[],
  },
}

export type NetworkOptions = InferredOptionTypes<typeof options>

export function withNetworkOptions<T>(yargs: Argv<T>) {
  return yargs.options(options)
}

export async function resolveNetworkOptions(args: NetworkOptions) {
  if (args.port !== undefined && (!Number.isInteger(args.port) || args.port < 0 || args.port > 65_535)) {
    throw new InvalidNetworkOptionError({
      option: "--port",
      value: String(args.port),
      message: `Invalid --port value: ${String(args.port)} (expected an integer between 0 and 65535)`,
    })
  }
  const { Config } = await import("../config/config")
  const { server } = await Config.global()
  const { mdns, hostname, port } = listener(args, server)
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new InvalidNetworkOptionError({
      option: "--port",
      value: String(port),
      message: `Invalid --port value: ${String(port)} (expected an integer between 0 and 65535)`,
    })
  }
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
