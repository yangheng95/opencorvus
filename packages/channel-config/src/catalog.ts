import { nativeCatalog } from "./native-catalog"
import { plannedCatalog } from "./planned-catalog"

export const ChannelCatalog = Object.freeze([...nativeCatalog, ...plannedCatalog] as const)
