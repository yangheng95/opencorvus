import { defaultClientConditions, defineConfig, type Plugin } from "vite"
import solidPlugin from "vite-plugin-solid"
import { createRequire } from "node:module"
import path from "path"
import fs from "fs"
import { INITIAL_STARTUP_LOCALE, startupCopyFromCatalog } from "./src/services/startup-copy"

const overlayPackage = JSON.parse(fs.readFileSync(path.resolve(__dirname, "package.json"), "utf8")) as {
  version: string
}
const overlayVersion = overlayPackage.version
const codeMirrorDedupePackages = [
  "@codemirror/autocomplete",
  "@codemirror/commands",
  "@codemirror/language",
  "@codemirror/lint",
  "@codemirror/search",
  "@codemirror/state",
  "@codemirror/view",
]

function copyStaticAssets(entries: string[]): Plugin {
  const modelViewerPackage = createRequire(import.meta.url).resolve("@google/model-viewer/package.json")
  // Three exports its entry point in build/ but does not export package.json.
  const threeRoot = path.resolve(path.dirname(createRequire(modelViewerPackage).resolve("three")), "..")
  const decoderFiles = new Map(
    [
      "draco/gltf/draco_decoder.js",
      "draco/gltf/draco_decoder.wasm",
      "draco/gltf/draco_wasm_wrapper.js",
      "basis/basis_transcoder.js",
      "basis/basis_transcoder.wasm",
    ].map((file) => [`/model-viewer-decoders/${file}`, path.join(threeRoot, "examples/jsm/libs", file)]),
  )

  function copyRecursive(src: string, dest: string) {
    if (fs.statSync(src).isDirectory()) {
      fs.mkdirSync(dest, { recursive: true })
      for (const child of fs.readdirSync(src)) {
        copyRecursive(path.join(src, child), path.join(dest, child))
      }
    } else {
      fs.copyFileSync(src, dest)
    }
  }

  return {
    name: "copy-static-assets",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== "GET" && req.method !== "HEAD") return next()
        const file = decoderFiles.get(req.url?.split("?", 1)[0] ?? "")
        if (!file) return next()
        res.setHeader("Content-Type", file.endsWith(".wasm") ? "application/wasm" : "application/javascript")
        fs.createReadStream(file).on("error", next).pipe(res)
      })
    },
    writeBundle(options) {
      const outDir = options.dir ?? path.resolve(__dirname, "dist-vite")
      for (const entry of entries) {
        const src = path.resolve(__dirname, "src", entry)
        const dest = path.resolve(outDir, entry)
        if (fs.existsSync(src)) {
          copyRecursive(src, dest)
        }
      }
      for (const [url, file] of decoderFiles) {
        fs.cpSync(file, path.join(outDir, url))
      }
      fs.cpSync(path.join(threeRoot, "LICENSE"), path.join(outDir, "licenses/three/LICENSE"))
      const notices = path.resolve(outDir, "licenses", "silurus-ooxml")
      fs.mkdirSync(notices, { recursive: true })
      for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
        fs.copyFileSync(path.resolve(__dirname, "node_modules/@silurus/ooxml", file), path.join(notices, file))
      }
    },
  }
}

function injectOverlayDocumentData(): Plugin {
  const catalogDirectory = path.resolve(__dirname, "src", "i18n")
  const startupCopies = Object.fromEntries(fs.readdirSync(catalogDirectory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => [path.basename(name, ".json"), startupCopyFromCatalog(
      JSON.parse(fs.readFileSync(path.join(catalogDirectory, name), "utf8")),
    )]))
  const initialCopy = startupCopies[INITIAL_STARTUP_LOCALE]
  if (!initialCopy) throw new Error(`Startup catalog is missing: ${INITIAL_STARTUP_LOCALE}`)
  const escapeText = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;")
  return {
    name: "inject-overlay-document-data",
    transformIndexHtml: {
      order: "pre",
      handler(html) {
        let document = html.replaceAll("%OPENCORVUS_OVERLAY_VERSION%", overlayVersion)
          .replaceAll("%OPENCORVUS_STARTUP_LOCALE%", INITIAL_STARTUP_LOCALE)
          .replaceAll("%OPENCORVUS_STARTUP_COPY%", JSON.stringify(startupCopies).replaceAll("<", "\\u003c"))
        for (const [field, value] of Object.entries(initialCopy)) {
          document = document.replaceAll(`%OPENCORVUS_STARTUP_${field}%`, escapeText(value))
        }
        return document
      },
    },
  }
}

export default defineConfig({
  base: "./",
  plugins: [solidPlugin(), injectOverlayDocumentData(), copyStaticAssets(["i18n", "licenses"])],
  define: {
    __OPENCORVUS_OVERLAY_VERSION__: JSON.stringify(overlayVersion),
    __OPENCORVUS_BUILD_PLATFORM__: JSON.stringify(process.platform),
  },
  esbuild: {
    jsx: "automatic",
    jsxImportSource: "solid-js",
  },
  root: "src",
  server: {
    port: 5173,
    strictPort: true,
    fs: {
      allow: [path.resolve(__dirname, "..", "..")],
    },
  },
  optimizeDeps: {
    // Vite 6 prebundling rewrites the parsers' module-relative WebAssembly URLs.
    exclude: ["@silurus/ooxml"],
    esbuildOptions: {
      target: "esnext",
    },
  },
  build: {
    outDir: "../dist-vite",
    emptyOutDir: true,
    target: "esnext",
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "src", "index.html"),
        "native-menu": path.resolve(__dirname, "src", "native-menu.html"),
      },
    },
  },
  resolve: {
    conditions: ["source", ...defaultClientConditions],
    alias: [{ find: "@", replacement: path.resolve(__dirname, "src") }],
    dedupe: codeMirrorDedupePackages,
  },
})
