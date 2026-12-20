import { createSquadCatalog } from "./expert-squad/catalog"
import { createSquadActions } from "./expert-squad/actions"
import { CatalogView } from "./expert-squad/CatalogView"

export default function ExpertSquadPanel() {
  const catalog = createSquadCatalog()
  const model = createSquadActions(catalog)
  return <CatalogView model={model} />
}
