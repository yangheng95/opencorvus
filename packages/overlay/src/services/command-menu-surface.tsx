import { t } from "../utils/i18n"
import { LogicalSize, PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi"
import { emitTo, listen } from "@tauri-apps/api/event"
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window"
import { WebviewWindow } from "@tauri-apps/api/webviewWindow"
import { render } from "solid-js/web"
import { CommandMenuSurface } from "../components/CommandMenuSurface"
import { Popover } from "../components/ui/Popover"
import { getHostTransport } from "./host-transport-runtime"
import {
  NATIVE_MENU_SURFACE_ACTION_EVENT,
  NATIVE_MENU_SURFACE_DISMISS_EVENT,
  NATIVE_MENU_SURFACE_FAILED_EVENT,
  nativeMenuWindowLabel,
  NATIVE_MENU_SURFACE_MEASURED_EVENT,
  NATIVE_MENU_SURFACE_MODEL_EVENT,
  NATIVE_MENU_SURFACE_READY_EVENT,
  NATIVE_MENU_SURFACE_READY_TIMEOUT_MS,
  type NativeMenuSurfaceAction,
  type NativeMenuSurfaceDismiss,
  type NativeMenuSurfaceFailure,
  type NativeMenuSurfaceGroup,
  type NativeMenuSurfaceReady,
  type NativeMenuSurfaceMeasured,
  type NativeMenuSurfaceModel,
  type NativeMenuSurfaceVariant,
  waitForNativeMenuSurfaceReady,
  createMenuLifetime,
} from "./native-menu-surface-contract"

interface NativeMenuAnchor {
  left: number
  top: number
  right: number
  bottom: number
}

export interface OpenCommandMenuSurfaceOptions {
  owner: string
  anchor: HTMLElement
  placement?: "bottom-end" | "right-start"
  variant?: NativeMenuSurfaceVariant
  maxHeight?: number
  groups: NativeMenuSurfaceGroup[]
  onAction: (itemID: string) => void | Promise<void>
  onDismiss: () => void
  onError?: (error: unknown) => void
}

interface ActiveCommandMenuSurface {
  requestID: number
  owner: string
  anchorElement: HTMLElement
  anchor: NativeMenuAnchor
  placement: NonNullable<OpenCommandMenuSurfaceOptions["placement"]>
  onAction: OpenCommandMenuSurfaceOptions["onAction"]
  onDismiss: OpenCommandMenuSurfaceOptions["onDismiss"]
  onError?: OpenCommandMenuSurfaceOptions["onError"]
  resolveOpen: () => void
  rejectOpen: (reason: unknown) => void
  openSettled: boolean
  popup?: WebviewWindow
  browserHost?: HTMLDivElement
  disposeBrowser?: () => void
  closeItemID?: string
  closePromise?: Promise<void>
}

const lifetime = createMenuLifetime()
let bridge: ReturnType<typeof createMenuLifetime> | undefined
let surfaceWindow: WebviewWindow | undefined
let surfaceWindowPromise: Promise<WebviewWindow> | undefined
let eventBridgePromise: Promise<void> | undefined
let readyPromise: Promise<void> | undefined
let resolveReady: (() => void) | undefined
let rejectReady: ((reason: unknown) => void) | undefined
let windowListeners: ReturnType<typeof createMenuLifetime> | undefined
let readyWindow: WebviewWindow | undefined
let nextRequestID = 0
let activeSurface: ActiveCommandMenuSurface | undefined
let nextWindowGeneration = 0
let readyGeneration = 0
let surfaceTransitionTail: Promise<void> = Promise.resolve()
const MENU_ANCHOR_GUTTER = 6

async function runSurfaceTransition<T>(operation: () => Promise<T> | T): Promise<T> {
  let release!: () => void
  const turn = new Promise<void>((resolve) => {
    release = resolve
  })
  const predecessor = surfaceTransitionTail
  surfaceTransitionTail = predecessor.then(() => turn, () => turn)
  await predecessor.catch(() => undefined)
  try {
    return await operation()
  } finally {
    release()
  }
}

function dismissFromParentPointer(event: PointerEvent): void {
  const active = activeSurface
  const target = event.target
  if (!active || !(target instanceof Node) || active.anchorElement.contains(target)) return
  void closeOwnedSurface(active).catch((error) => {
    console.error("[native-menu-surface] pointer close failed", error)
  })
}

function currentPresentation(): Pick<NativeMenuSurfaceModel, "theme" | "scale" | "language" | "title"> {
  const scale = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-scale"))
  return {
    theme: document.documentElement.dataset.theme || "light",
    scale: Number.isFinite(scale) ? scale : 1,
    title: t("sidebar.account_menu"),
    language: document.documentElement.lang || navigator.language || "en-US",
  }
}

function completeActiveSurface(requestID: number, itemID?: string): void {
  const active = activeSurface
  if (!active || active.requestID !== requestID) return
  activeSurface = undefined
  if (!active.openSettled) {
    active.openSettled = true
    active.resolveOpen()
  }
  active.onDismiss()
  if (itemID) {
    void Promise.resolve(active.onAction(itemID)).catch((error) => {
      console.error(`[native-menu-surface:${active.owner}] action failed`, error)
    })
  }
}

function failActiveSurface(requestID: number, error: unknown): void {
  const active = activeSurface
  if (!active || active.requestID !== requestID) return
  if (!active.openSettled) {
    active.openSettled = true
    active.rejectOpen(error)
  }
  completeActiveSurface(requestID)
}

function ownsPresentation(requestID: number, popup: WebviewWindow): boolean {
  return activeSurface?.requestID === requestID && surfaceWindow === popup
}

async function hidePopupIfUnowned(popup: WebviewWindow): Promise<void> {
  if (activeSurface && (activeSurface.popup === popup || surfaceWindow === popup)) return
  await popup.hide()
}

async function closeOwnedSurface(active: ActiveCommandMenuSurface): Promise<void> {
  await closeOwnedSurfaceWithAction(active)
}

async function closeOwnedSurfaceWithAction(active: ActiveCommandMenuSurface, itemID?: string): Promise<void> {
  if (activeSurface?.requestID !== active.requestID) return
  if (itemID !== undefined) active.closeItemID = itemID
  if (active.closePromise) return active.closePromise
  const closeAttempt = lifetime.wait(Promise.resolve().then(() => performOwnedSurfaceClose(active)))
  active.closePromise = closeAttempt
  try {
    await closeAttempt
  } finally {
    if (active.closePromise === closeAttempt) active.closePromise = undefined
  }
}

async function performOwnedSurfaceClose(active: ActiveCommandMenuSurface): Promise<void> {
  if (activeSurface?.requestID !== active.requestID) return
  if (active.browserHost) {
    const host = active.browserHost
    const restoreFocus = host.contains(document.activeElement)
    const dispose = active.disposeBrowser
    active.disposeBrowser = undefined
    host.hidePopover()
    dispose?.()
    host.remove()
    active.browserHost = undefined
    if (restoreFocus && active.anchorElement.isConnected) active.anchorElement.focus({ preventScroll: true })
    completeActiveSurface(active.requestID, active.closeItemID)
    return
  }
  const popup = active.popup ?? surfaceWindow
  if (!popup) {
    completeActiveSurface(active.requestID, active.closeItemID)
    return
  }
  try {
    await popup.hide()
  } catch (hideError) {
    if (activeSurface?.requestID !== active.requestID) return
    try {
      if (surfaceWindow === popup) surfaceWindow = undefined
      active.popup = undefined
      await popup.destroy()
      completeActiveSurface(active.requestID, active.closeItemID)
      return
    } catch (destroyError) {
      const error = new AggregateError([hideError, destroyError], "Native menu surface could not be closed")
      if (activeSurface?.requestID !== active.requestID || surfaceWindow !== undefined) {
        console.error("[native-menu-surface] stale close failed", error)
        return
      }
      surfaceWindow = popup
      active.popup = popup
      if (!active.openSettled) {
        active.openSettled = true
        active.rejectOpen(error)
      }
      active.onError?.(error)
      console.error("[native-menu-surface] close failed", error)
      throw error
    }
  }
  completeActiveSurface(active.requestID, active.closeItemID)
}

async function placeMeasuredSurface(measurement: NativeMenuSurfaceMeasured): Promise<void> {
  const active = activeSurface
  const popup = surfaceWindow
  if (!active || !popup || active.requestID !== measurement.requestID) return

  const mainWindow = getCurrentWindow()
  const [mainInnerPosition, scaleFactor, monitor] = await Promise.all([
    mainWindow.innerPosition(),
    mainWindow.scaleFactor(),
    currentMonitor(),
  ])
  if (!ownsPresentation(measurement.requestID, popup)) return

  const logicalSize = new LogicalSize(measurement.width, measurement.height)
  const physicalSize = logicalSize.toPhysical(scaleFactor)
  const popupWidth = Math.ceil(physicalSize.width)
  const popupHeight = Math.ceil(physicalSize.height)
  const gutter = Math.round(MENU_ANCHOR_GUTTER * scaleFactor)
  const anchorLeft = mainInnerPosition.x + Math.round(active.anchor.left * scaleFactor)
  const anchorRight = mainInnerPosition.x + Math.round(active.anchor.right * scaleFactor)
  const anchorTop = mainInnerPosition.y + Math.round(active.anchor.top * scaleFactor)
  const anchorBottom = mainInnerPosition.y + Math.round(active.anchor.bottom * scaleFactor)
  const monitorLeft = monitor?.position.x ?? anchorLeft
  const monitorTop = monitor?.position.y ?? anchorTop
  const monitorRight = monitor ? monitor.position.x + monitor.size.width : anchorRight
  const monitorBottom = monitor ? monitor.position.y + monitor.size.height : anchorBottom + popupHeight
  const desiredLeft =
    active.placement === "right-start"
      ? anchorRight + gutter
      : anchorRight - popupWidth
  const alternateLeft = anchorLeft - gutter - popupWidth
  const placedLeft =
    active.placement === "right-start" && desiredLeft + popupWidth > monitorRight ? alternateLeft : desiredLeft
  const desiredTop = active.placement === "right-start" ? anchorTop : anchorBottom + gutter
  const alternateTop = anchorTop - gutter - popupHeight
  const placedTop =
    active.placement === "bottom-end" && desiredTop + popupHeight > monitorBottom ? alternateTop : desiredTop
  const top = Math.min(Math.max(placedTop, monitorTop), Math.max(monitorTop, monitorBottom - popupHeight))
  const left = Math.min(Math.max(placedLeft, monitorLeft), Math.max(monitorLeft, monitorRight - popupWidth))

  await popup.setSize(new PhysicalSize(popupWidth, popupHeight))
  if (!ownsPresentation(measurement.requestID, popup)) return
  await popup.setPosition(new PhysicalPosition(left, top))
  if (!ownsPresentation(measurement.requestID, popup)) return
  await popup.show()
  if (!ownsPresentation(measurement.requestID, popup)) {
    await hidePopupIfUnowned(popup)
    return
  }
  await popup.setFocus()
  if (!ownsPresentation(measurement.requestID, popup) || active.openSettled) {
    if (!ownsPresentation(measurement.requestID, popup)) await hidePopupIfUnowned(popup)
    return
  }
  active.openSettled = true
  active.resolveOpen()
}

async function ensureEventBridge(): Promise<void> {
  if (eventBridgePromise) return eventBridgePromise
  const attempt = (async () => {
    const owner = createMenuLifetime()
    bridge = owner
    document.addEventListener("pointerdown", dismissFromParentPointer, true)
    owner.retain(() => document.removeEventListener("pointerdown", dismissFromParentPointer, true))
    try {
      await owner.register(listen<NativeMenuSurfaceReady>(NATIVE_MENU_SURFACE_READY_EVENT, ({ payload }) => {
        if (payload.generation !== readyGeneration) return
        resolveReady?.()
        resolveReady = undefined
        rejectReady = undefined
      }))
      await owner.register(listen<NativeMenuSurfaceFailure>(NATIVE_MENU_SURFACE_FAILED_EVENT, ({ payload }) => {
        if (payload.generation !== readyGeneration) return
        rejectReady?.(new Error(payload.message))
        resolveReady = undefined
        rejectReady = undefined
      }))
      await owner.register(listen<NativeMenuSurfaceMeasured>(NATIVE_MENU_SURFACE_MEASURED_EVENT, ({ payload }) => {
        const measuredPopup = surfaceWindow
        void placeMeasuredSurface(payload).catch((error) => {
          console.error("[native-menu-surface] placement failed", error)
          failActiveSurface(payload.requestID, error)
          if (measuredPopup) {
            void hidePopupIfUnowned(measuredPopup).catch((hideError) => {
              console.error("[native-menu-surface] failed stale menu cleanup", hideError)
            })
          }
        })
      }))
      await owner.register(listen<NativeMenuSurfaceAction>(NATIVE_MENU_SURFACE_ACTION_EVENT, ({ payload }) => {
        const active = activeSurface
        if (!active || active.requestID !== payload.requestID) return
        void closeOwnedSurfaceWithAction(active, payload.itemID).catch((error) => {
          console.error("[native-menu-surface] action close failed", error)
        })
      }))
      await owner.register(listen<NativeMenuSurfaceDismiss>(NATIVE_MENU_SURFACE_DISMISS_EVENT, ({ payload }) => {
        const active = activeSurface
        if (!active || active.requestID !== payload.requestID) return
        void closeOwnedSurface(active).catch((error) => {
          console.error("[native-menu-surface] dismiss close failed", error)
        })
      }))
    } catch (error) {
      owner.dispose()
      if (bridge === owner) bridge = undefined
      throw error
    }
  })()
  eventBridgePromise = attempt
  try {
    await attempt
  } catch (error) {
    if (eventBridgePromise === attempt) {
      eventBridgePromise = undefined
    }
    throw error
  }
}

async function ensureSurfaceWindow(): Promise<WebviewWindow> {
  if (surfaceWindow) return surfaceWindow
  if (surfaceWindowPromise) return surfaceWindowPromise
  const attempt = (async () => {
    lifetime.signal.throwIfAborted()
    await ensureEventBridge()
    lifetime.signal.throwIfAborted()
    const generation = ++nextWindowGeneration
    readyGeneration = generation
    readyPromise = new Promise<void>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    void readyPromise.catch(() => undefined)
    const owner = getCurrentWindow().label
    const popup = new WebviewWindow(nativeMenuWindowLabel(owner), {
      url: `native-menu.html?generation=${generation}`,
      parent: owner,
      width: 1,
      height: 1,
      visible: false,
      focus: false,
      focusable: true,
      resizable: false,
      decorations: false,
      transparent: true,
      shadow: false,
      skipTaskbar: true,
      backgroundColor: [0, 0, 0, 0],
    })
    readyWindow = popup
    const listeners = createMenuLifetime()
    const destroyed = listeners.register(popup.once("tauri://destroyed", () => {
      listeners.dispose()
      const ownedReadyWindow = readyWindow === popup
      const ownedSurfaceWindow = surfaceWindow === popup
      if (ownedReadyWindow) rejectReady?.(new Error("Native menu surface was destroyed before it became ready"))
      if (ownedSurfaceWindow) surfaceWindow = undefined
      if (activeSurface?.popup === popup) {
        failActiveSurface(activeSurface.requestID, new Error("Native menu surface was destroyed before it became visible"))
      }
    }))
    try {
      const created = new Promise<void>((resolve, reject) => {
        void destroyed.catch(reject)
        void listeners.register(popup.once("tauri://created", () => resolve())).catch(reject)
        void listeners.register(popup.once("tauri://error", ({ payload }) => reject(payload))).catch(reject)
      })
      await waitForNativeMenuSurfaceReady(
        lifetime.wait(Promise.all([created, readyPromise])),
        NATIVE_MENU_SURFACE_READY_TIMEOUT_MS,
      )
      lifetime.signal.throwIfAborted()
      windowListeners = listeners
      surfaceWindow = popup
      return popup
    } catch (error) {
      listeners.dispose()
      await popup.destroy().catch((destroyError) => {
        console.error("[native-menu-surface] failed window cleanup", destroyError)
      })
      if (surfaceWindow === popup) surfaceWindow = undefined
      throw error
    } finally {
      readyPromise = undefined
      resolveReady = undefined
      rejectReady = undefined
      if (readyGeneration === generation) readyGeneration = 0
      if (readyWindow === popup) readyWindow = undefined
    }
  })()
  surfaceWindowPromise = attempt
  try {
    return await attempt
  } finally {
    if (surfaceWindowPromise === attempt) surfaceWindowPromise = undefined
  }
}

function showBrowserSurface(active: ActiveCommandMenuSurface, model: NativeMenuSurfaceModel): void {
  const host = document.createElement("div")
  const parent = active.anchorElement.parentElement
  if (!parent) throw new Error("Command menu anchor has no presentation parent")
  host.className = "command-menu-host"
  host.popover = "manual"
  active.browserHost = host
  parent.append(host)
  host.showPopover()
  active.disposeBrowser = render(() => (
    <Popover.Root
      open
      modal={false}
      placement={active.placement}
      gutter={MENU_ANCHOR_GUTTER}
      getAnchorRect={() => active.anchorElement.getBoundingClientRect()}
      onOpenChange={(open) => { if (!open) void closeOwnedSurface(active) }}
    >
      <Popover.Portal mount={host}>
        <Popover.Content
          class="command-menu-popup"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            const target = event.detail.originalEvent.target
            if (target instanceof Node && active.anchorElement.contains(target)) event.preventDefault()
          }}
        >
          <CommandMenuSurface
            model={model}
            onAction={(itemID) => closeOwnedSurfaceWithAction(active, itemID)}
            onDismiss={() => closeOwnedSurface(active)}
            onMeasure={() => {
              if (activeSurface?.requestID !== active.requestID || active.openSettled) return
              active.openSettled = true
              active.resolveOpen()
            }}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  ), host)
}

export async function openCommandMenuSurface(options: OpenCommandMenuSurfaceOptions): Promise<void> {
  const bounds = options.anchor.getBoundingClientRect()
  const { requestID, presentation } = await runSurfaceTransition(async () => {
    lifetime.signal.throwIfAborted()
    const previous = activeSurface
    if (previous) await closeOwnedSurface(previous)
    lifetime.signal.throwIfAborted()
    if (activeSurface) throw new Error("Native menu surface predecessor did not close")
    const requestID = ++nextRequestID
    let resolveOpen!: () => void
    let rejectOpen!: (reason: unknown) => void
    const openPromise = new Promise<void>((resolve, reject) => {
      resolveOpen = resolve
      rejectOpen = reject
    })
    activeSurface = {
      requestID,
      owner: options.owner,
      anchorElement: options.anchor,
      anchor: { left: bounds.left, top: bounds.top, right: bounds.right, bottom: bounds.bottom },
      placement: options.placement ?? "bottom-end",
      onAction: options.onAction,
      onDismiss: options.onDismiss,
      onError: options.onError,
      resolveOpen,
      rejectOpen,
      openSettled: false,
    }
    return {
      requestID,
      presentation: waitForNativeMenuSurfaceReady(openPromise, NATIVE_MENU_SURFACE_READY_TIMEOUT_MS),
    }
  })
  void presentation.catch(() => undefined)
  if (lifetime.signal.aborted) return
  const model: NativeMenuSurfaceModel = {
    requestID,
    ...currentPresentation(),
    variant: options.variant ?? "standard",
    ...(options.maxHeight === undefined ? {} : { maxHeight: options.maxHeight }),
    groups: options.groups,
  }
  if (getHostTransport().kind === "browser") {
    const active = activeSurface
    if (!active || active.requestID !== requestID) return
    try {
      showBrowserSurface(active, model)
      await presentation
    } catch (error) {
      active.disposeBrowser?.()
      active.browserHost?.remove()
      failActiveSurface(requestID, error)
      await presentation.catch(() => undefined)
      throw error
    }
    return
  }
  let popup: WebviewWindow
  try {
    popup = await lifetime.wait(ensureSurfaceWindow())
  } catch (error) {
    failActiveSurface(requestID, error)
    await presentation.catch(() => undefined)
    throw error
  }
  if (!activeSurface || activeSurface.requestID !== requestID) {
    await presentation.catch(() => undefined)
    return
  }
  activeSurface.popup = popup
  try {
    await lifetime.wait(popup.hide())
    if (!ownsPresentation(requestID, popup)) {
      await presentation.catch(() => undefined)
      return
    }
    await lifetime.wait(emitTo(popup.label, NATIVE_MENU_SURFACE_MODEL_EVENT, model))
    if (!ownsPresentation(requestID, popup)) {
      await presentation.catch(() => undefined)
      return
    }
    await presentation
  } catch (error) {
    const active = activeSurface
    if (active?.requestID === requestID) {
      activeSurface = undefined
      if (!active.openSettled) {
        active.openSettled = true
        active.rejectOpen(error)
      }
      active.onDismiss()
      await surfaceWindow?.hide().catch((hideError) => {
        console.error("[native-menu-surface] failed menu cleanup", hideError)
      })
    }
    throw error
  }
}

export async function closeCommandMenuSurface(owner: string): Promise<void> {
  const active = activeSurface
  if (!active || active.owner !== owner) return
  await closeOwnedSurface(active).catch((error) => {
    console.error(`[native-menu-surface:${owner}] close failed`, error)
  })
}

export function prewarmCommandMenuSurface(): void {
  if (getHostTransport().kind === "browser" || surfaceWindow || surfaceWindowPromise) return
  void ensureSurfaceWindow().catch(() => undefined)
}

export function disposeCommandMenuSurface(): void {
  if (lifetime.signal.aborted) return
  lifetime.dispose()
  bridge?.dispose()
  bridge = undefined
  windowListeners?.dispose()
  windowListeners = undefined
  readyGeneration = 0
  rejectReady?.(lifetime.signal.reason)
  const popup = surfaceWindow
  surfaceWindow = undefined
  if (popup) void popup.destroy().catch((error) => console.error("[native-menu-surface] cleanup failed", error))
  const active = activeSurface
  if (active) {
    try {
      const dispose = active.disposeBrowser
      active.disposeBrowser = undefined
      dispose?.()
      active.browserHost?.remove()
    } finally {
      completeActiveSurface(active.requestID)
    }
  }
}
