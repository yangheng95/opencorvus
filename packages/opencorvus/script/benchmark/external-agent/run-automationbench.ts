import { runTrial } from "./trial-lifetime"
import { redactor } from "./trial-provider"

process.env.PYTHONDONTWRITEBYTECODE = "1"
try {
  await runTrial()
} catch (error) {
  process.stderr.write(redactor.diagnostic(String(error)) + "\n")
  process.exitCode = 1
}
