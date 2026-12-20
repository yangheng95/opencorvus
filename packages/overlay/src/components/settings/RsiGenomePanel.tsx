import { createGenomeController } from "./rsi-genome/controller"
import { GenomeView } from "./rsi-genome/GenomeView"

export default function RsiGenomePanel() {
  const model = createGenomeController()
  return <GenomeView model={model} />
}
