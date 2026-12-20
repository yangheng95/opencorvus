import { nativeCatalog } from "./native-catalog"
import { plannedCatalog } from "./planned-catalog"

export const ChannelCatalog = [...nativeCatalog, ...plannedCatalog] as const
