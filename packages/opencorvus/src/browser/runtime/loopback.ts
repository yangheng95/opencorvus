import net from "node:net"

function probeSingleLoopbackHost(host: "127.0.0.1" | "::1", port: number, timeoutMs: number): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return Promise.resolve(false)
  return new Promise((resolve) => {
    let settled = false
    const socket = net.createConnection({ host, port })
    const finish = (open: boolean) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(open)
    }
    socket.once("connect", () => finish(true))
    socket.once("error", () => finish(false))
    socket.setTimeout(timeoutMs, () => finish(false))
  })
}

export async function probeLoopbackHost(port: number, timeoutMs = 250): Promise<"127.0.0.1" | "[::1]" | undefined> {
  const [ipv4, ipv6] = await Promise.all([
    probeSingleLoopbackHost("127.0.0.1", port, timeoutMs),
    probeSingleLoopbackHost("::1", port, timeoutMs),
  ])
  if (ipv4) return "127.0.0.1"
  if (ipv6) return "[::1]"
  return undefined
}

export async function probeLoopbackTcpPort(port: number, timeoutMs = 250): Promise<boolean> {
  return (await probeLoopbackHost(port, timeoutMs)) !== undefined
}
