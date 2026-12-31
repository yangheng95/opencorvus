import { type OverlayPersistedSettings, isOverlayPersistedSettings } from "./settings"
import { z } from "zod"
import { decodePreviewSelection, decodePreviewPage } from "./preview"
import { ManagedServerOutcomeSchema } from "./server"
import { parseDesktopUpdateInfo } from "./update"
import { type NativeCommandKind, type NativeCommand } from "./command"

function decodeSettings(value: unknown): OverlayPersistedSettings {
  if (!isOverlayPersistedSettings(value)) throw new TypeError("persisted overlay settings payload is invalid")
  return value
}

const booleanResult = z.boolean().parse

const optionalTextResult = z.string().nullable().parse

const permissionResult = z.enum(["granted", "denied", "default", "unsupported"]).parse

// One exhaustive registry owns wire validation and the result type of every host command.
const nativeResultDecoders = {
  "expertSquadInstallHandoff.current": optionalTextResult,
  "expertSquadInstallHandoff.acknowledge": booleanResult,
  "open-url": booleanResult,
  "open-path": booleanResult,
  "file.save": booleanResult,
  "browserPreview.sync": booleanResult,
  "browserPreview.navigate": booleanResult,
  "browserPreview.navigateUrl": booleanResult,
  "browserPreview.close": booleanResult,
  "browserPreview.destroy": booleanResult,
  "browserPreview.selection.setEnabled": booleanResult,
  "browserPreview.selection.take": decodePreviewSelection,
  "browserPreview.currentPage": decodePreviewPage,
  "browserPreview.setZoom": booleanResult,
  "clipboard.readText": z.string().parse,
  "clipboard.writeText": z.nullish(z.never()).transform(() => undefined).parse,
  "settings.load": (value: unknown) => (value === null ? null : decodeSettings(value)),
  "settings.save": decodeSettings,
  "menu.refresh": booleanResult,
  "server.info": ManagedServerOutcomeSchema.parse,
  "server.restart": ManagedServerOutcomeSchema.parse,
  "devtools.toggle": booleanResult,
  "desktopUpdate.check": parseDesktopUpdateInfo,
  "desktopUpdate.download": parseDesktopUpdateInfo,
  "desktopUpdate.install": booleanResult,
  "window.new": booleanResult,
  "window.quit": booleanResult,
  "workspace.pickDir": optionalTextResult,
  "workspace.openProjectEditor": booleanResult,
  "notification.permission": permissionResult,
  "notification.requestPermission": permissionResult,
  "notification.send": booleanResult,
} satisfies Record<NativeCommandKind, (value: unknown) => unknown>

export type NativeResultMap = {
  [K in NativeCommandKind]: ReturnType<(typeof nativeResultDecoders)[K]>
}

export type NativeResult<C extends NativeCommand> = NativeResultMap[C["kind"]]

export function decodeNativeResult<K extends NativeCommandKind>(kind: K, value: unknown): NativeResultMap[K] {
  const decoders: { [P in NativeCommandKind]: (input: unknown) => NativeResultMap[P] } = nativeResultDecoders
  return decoders[kind](value)
}
