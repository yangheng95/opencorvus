import { ProviderError } from "@/provider/error"

// Include prefixed environment names such as SERVICE_AUTH_TOKEN. Match the
// credential component at the end so token budgets keep their numeric values.
function credentialField(key: string) {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
  return /(?:^|[-_ ])(?:key|token|secret|password|passwd|credentials?|bearer|authorization|cookie)$/i.test(words)
}

export function configForDisplay(config: unknown) {
  return JSON.parse(
    JSON.stringify(ProviderError.redactSensitiveProviderValue(config), (key, value) =>
      credentialField(key) ? "<redacted>" : value,
    ),
  )
}
