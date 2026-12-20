import { createInstanceState } from "../project/instance-state"

const FORBIDDEN_ENV_KEYS = new Set(["__proto__", "constructor", "prototype"])

export namespace Env {
  const state = createInstanceState(() => {
    // Create a null-prototype shallow copy to isolate environment per instance
    // and prevent Object.prototype keys from resolving as environment values.
    return Object.assign(Object.create(null) as Record<string, string | undefined>, process.env)
  }, undefined, "environment")

  export function get(key: string) {
    const env = state()
    return Object.hasOwn(env, key) ? env[key] : undefined
  }

  export function all() {
    return state()
  }

  function validateKey(key: string) {
    if (!key || FORBIDDEN_ENV_KEYS.has(key)) {
      throw new Error(`Invalid environment variable key: ${JSON.stringify(key)}`)
    }
  }

  /** This binding belongs to a single organization manifest evaluation. */
  export function configurationBinding(key: string, value: string): ReadonlyMap<string, string> {
    validateKey(key)
    return new Map([[key, value]])
  }

  export function set(key: string, value: string) {
    validateKey(key)
    state()[key] = value
  }

  export function remove(key: string) {
    const env = state()
    if (!Object.hasOwn(env, key)) return
    delete env[key]
  }
}
