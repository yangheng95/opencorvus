import { sanitizeShellEnvironment } from "@/shell/environment"

export function browserWorkerEnvironment() {
  const env = sanitizeShellEnvironment(process.env)
  // Credentials are supplied only to the appropriate browser context.
  for (const name of Object.keys(env)) {
    if (/^(?:https?_proxy|all_proxy|OPENCORVUS_PUBLIC_URL_SECRET)$/i.test(name)) delete env[name]
  }
  return env
}
