import { readFile } from "node:fs/promises"
import { lazy } from "@opencorvus-ai/util/lazy"

// The executable embeds this asset. Share only compiled instructions, never
// an instance, memory, script input or tool declarations between calls.
export const compiledScriptModule = lazy(async () => {
  const { default: asset } = await import("@jitl/quickjs-wasmfile-release-sync/wasm" as string, {
    with: { type: "file" },
  })
  return WebAssembly.compile(await readFile(asset))
})
