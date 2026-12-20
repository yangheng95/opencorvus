import { localeTag } from "../../utils/i18n"
import { SettingsPanel } from "./layout"
import { createGlobalMemoryDocument, GlobalPreferencesSection } from "./memory-context/GlobalPreferencesSection"
import { HabitGuardSection } from "./memory-context/HabitGuardSection"
import { ProjectMemorySection } from "./memory-context/ProjectMemorySection"

export function MemoryContextPanel() {
  const memory = createGlobalMemoryDocument()
  const number = (value: number) => new Intl.NumberFormat(localeTag()).format(value)
  return (
    <SettingsPanel class="memory-context-panel">
      <GlobalPreferencesSection memory={memory} number={number} />
      <HabitGuardSection globalValue={memory.globalValue} />
      <ProjectMemorySection number={number} refreshGlobal={memory.refreshGlobal} />
    </SettingsPanel>
  )
}
