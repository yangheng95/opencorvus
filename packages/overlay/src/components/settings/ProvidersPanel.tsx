import { createProvidersController } from "./providers/controller"
import { ProvidersView } from "./providers/views"

export default function ProvidersPanel() {
  const controller = createProvidersController()
  return <ProvidersView controller={controller} />
}
