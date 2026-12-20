import { onCleanup } from "solid-js"
import { createScheduledAutomationsController } from "./scheduled-automations/controller"
import type { ScheduledAutomationsPanelProps } from "./scheduled-automations/model"
import { ScheduledAutomationsView } from "./scheduled-automations/views"

export type { ScheduledAutomationsPanelProps } from "./scheduled-automations/model"

export default function ScheduledAutomationsPanel(props: ScheduledAutomationsPanelProps) {
  const controller = createScheduledAutomationsController(props)
  onCleanup(props.registerAuthor(() => controller.showForm() || Boolean(controller.runningAutomationID())))
  return <ScheduledAutomationsView controller={controller} />
}
