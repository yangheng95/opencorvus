import { parentPort } from "node:worker_threads"
import { compare, type ComparisonInput, type InspectionInput } from "@/vision-toolkit/compare"
import { analyzeDecodedImage } from "@/vision-toolkit/measurement"

const port = parentPort!
port.on("message", (input: ComparisonInput | InspectionInput) => {
  if ("pixels" in input) {
    const { width, height, pixels, maxColors } = input
    // The dedicated transfer belongs to this request, including the sort workspace.
    const data = Buffer.from(pixels.buffer)
    port.postMessage(analyzeDecodedImage({ width, height, data }, maxColors, new Uint32Array(pixels.buffer)))
    return
  }
  const result = compare(input)
  port.postMessage(result, [result.diff.buffer])
})
