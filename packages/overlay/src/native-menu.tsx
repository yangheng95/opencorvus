import "@fontsource-variable/geist/index.css"
import "@fontsource-variable/noto-sans-sc/index.css"
import { emitTo, listen } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { createSignal, onCleanup, onMount } from "solid-js"
import { render } from "solid-js/web"
import { CommandMenuSurface } from "./components/CommandMenuSurface"
import {
  createMenuLifetime, nativeMenuOwner, NATIVE_MENU_SURFACE_ACTION_EVENT, NATIVE_MENU_SURFACE_DISMISS_EVENT,
  NATIVE_MENU_SURFACE_FAILED_EVENT,
  NATIVE_MENU_SURFACE_MEASURED_EVENT, NATIVE_MENU_SURFACE_MODEL_EVENT,
  NATIVE_MENU_SURFACE_READY_EVENT, type NativeMenuSurfaceModel,
} from "./services/native-menu-surface-contract"

const owner = nativeMenuOwner(getCurrentWindow().label)
const surfaceGeneration = Number(new URLSearchParams(location.search).get("generation"))
if (!Number.isInteger(surfaceGeneration) || surfaceGeneration < 1) {
  throw new Error("Native menu surface requires a valid window generation")
}

function NativeMenuSurfaceHost() {
  const [model, setModel] = createSignal<NativeMenuSurfaceModel>()

  async function dismiss(): Promise<void> {
    const requestID = model()?.requestID
    if (requestID !== undefined) await emitTo(owner, NATIVE_MENU_SURFACE_DISMISS_EVENT, { requestID })
  }

  async function choose(itemID: string): Promise<void> {
    const requestID = model()?.requestID
    if (requestID !== undefined) await emitTo(owner, NATIVE_MENU_SURFACE_ACTION_EVENT, { requestID, itemID })
  }

  onMount(() => {
    const lifetime = createMenuLifetime()
    onCleanup(lifetime.dispose)
    void (async () => {
      await lifetime.register(listen<NativeMenuSurfaceModel>(NATIVE_MENU_SURFACE_MODEL_EVENT, ({ payload }) => {
        if (lifetime.signal.aborted) return
        document.title = payload.title
        document.documentElement.dataset.theme = payload.theme
        document.documentElement.lang = payload.language
        document.documentElement.style.setProperty("--ui-scale", String(payload.scale))
        setModel(payload)
      }))
      await lifetime.register(getCurrentWindow().onFocusChanged(({ payload: focused }) => {
        if (!lifetime.signal.aborted && !focused && model()) void dismiss().catch((error) => console.error("[native-menu-surface] failed to dismiss", error))
      }))
      lifetime.signal.throwIfAborted()
      await emitTo(owner, NATIVE_MENU_SURFACE_READY_EVENT, { generation: surfaceGeneration })
    })().catch((error) => {
      if (lifetime.signal.aborted) return
      lifetime.dispose()
      const message = error instanceof Error ? error.message : String(error)
      console.error("[native-menu-surface] initialization failed", error)
      void emitTo(owner, NATIVE_MENU_SURFACE_FAILED_EVENT, { generation: surfaceGeneration, message }).catch((emitError) => {
        console.error("[native-menu-surface] failed to report initialization error", emitError)
      })
    })
  })

  return <CommandMenuSurface model={model()} onAction={choose} onDismiss={dismiss} onMeasure={(measurement) => {
    void emitTo(owner, NATIVE_MENU_SURFACE_MEASURED_EVENT, measurement).catch((error) => {
      console.error("[native-menu-surface] failed to report measurement", error)
    })
  }} />
}

const host = document.getElementById("nativeMenuHost")
if (!host) throw new Error("Native menu surface host is missing from native-menu.html")
const dispose = render(() => <NativeMenuSurfaceHost />, host)
function onHide(event: PageTransitionEvent) {
  if (!event.persisted) teardown()
}
function teardown() {
  window.removeEventListener("pagehide", onHide)
  dispose()
}
window.addEventListener("pagehide", onHide)
import.meta.hot?.dispose(teardown)
